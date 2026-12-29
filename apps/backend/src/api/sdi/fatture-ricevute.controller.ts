/**
 * Fatture ricevute (4.5p): elenco, dettaglio leggibile, scarichi e caricamento. Modulo `sdi`,
 * azienda SELEZIONATA (mai dal corpo), nessuna rotta di cancellazione. Le rotte statiche stanno
 * prima di `:id`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { Response } from 'express'
import { ArchiviaFattureRicevuteService } from '../../application/sdi/ricevute/archivia-fatture-ricevute.service'
import {
  LetturaFattureRicevuteService,
  allegatoNonTrovato,
  type FileDaScaricare,
} from '../../application/sdi/ricevute/lettura-fatture-ricevute.service'
import { RisolviArrivoScartatoService } from '../../application/sdi/ricevute/risolvi-arrivo-scartato.service'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { contentDisposition } from '../common/content-disposition'
import { RUOLI_AMMINISTRATORI, RUOLI_LETTURA, RUOLI_SCRITTURA } from '../legami-movimento/ruoli'
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { nomeUtf8, type FileMulter } from '../pese/allegato-upload'
import {
  ArriviScartatiDto,
  CaricamentoFattureDto,
  ElencoFattureRicevuteDto,
  RisolviArrivoDto,
} from './dto/fatture-ricevute.dto'
import { CaricamentoFattureInterceptor, caricaFile } from './fatture-ricevute-upload'

/** Un id che non è un UUID risponde come una fattura che non c'è. */
const ID = new ParseUUIDPipe({
  exceptionFactory: () =>
    new NotFoundException({
      message: 'Fattura ricevuta non trovata',
      error: 'FATTURA_RICEVUTA_NON_TROVATA',
    }),
})

/** Dati fiscali: niente copie nelle cache del browser o dei proxy. */
const SENZA_CACHE = 'private, no-store'

/** Il nome arriva da fonti non fidate: l'intestazione la compone sempre `contentDisposition`. */
function scarico(res: Response, file: FileDaScaricare): StreamableFile {
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Disposition', contentDisposition('attachment', file.nomeFile))
  res.setHeader('Content-Length', String(file.contenuto.length))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', SENZA_CACHE)
  return new StreamableFile(file.contenuto)
}

@ApiTags('sdi')
@ApiBearerAuth()
@Controller('fatture-ricevute')
@RichiedeModulo('sdi')
@UseGuards(JwtAuthGuard, RolesGuard)
export class FattureRicevuteController {
  constructor(
    private readonly lettura: LetturaFattureRicevuteService,
    private readonly archivio: ArchiviaFattureRicevuteService,
    private readonly arriviScartati: RisolviArrivoScartatoService,
    private readonly membership: RuoloEffettivoService
  ) {}

  @Get()
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Elenco delle fatture ricevute' })
  elenco(@Req() req: any, @Query() q: ElencoFattureRicevuteDto) {
    return this.lettura.elenco(requireRequestTenantId(req), { ...q })
  }

  @Get('scartate')
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({ summary: 'Arrivi dal provider scartati' })
  scartate(@Req() req: any, @Query() q: ArriviScartatiDto) {
    return this.lettura.scartate(requireRequestTenantId(req), { ...q })
  }

  @Post('scartate/:id/risolto')
  @HttpCode(204)
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({ summary: 'Segna come risolto un arrivo scartato' })
  @ApiResponse({ status: 404, description: 'ARRIVO_NON_TROVATO' })
  @ApiResponse({ status: 409, description: 'ARRIVO_GIA_RISOLTO' })
  async risolvi(@Req() req: any, @Param('id', ID) id: string, @Body() dto: RisolviArrivoDto) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, RUOLI_AMMINISTRATIVI)
    await this.arriviScartati.risolvi(tenantId, req.user.id, id, dto.motivo)
  }

  @Post('caricamento')
  @HttpCode(200)
  @Roles(...RUOLI_SCRITTURA)
  @UseInterceptors(CaricamentoFattureInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Carica un file XML, P7M o uno zip di fatture ricevute' })
  @ApiResponse({ status: 413, description: 'File oltre il limite' })
  @ApiResponse({ status: 503, description: 'CARICAMENTO_OCCUPATO' })
  async carica(
    @Req() req: any,
    @UploadedFile() file: FileMulter | undefined,
    @Query() q: CaricamentoFattureDto
  ) {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId)
    if (!file) throw new BadRequestException('Richiesta non valida: serve il file "file".')
    return caricaFile(
      this.archivio,
      tenantId,
      { nomeFile: nomeUtf8(file.originalname), contenuto: file.buffer },
      {
        tipo: 'CARICAMENTO',
        utenteId: req.user.id,
        ...(q.confermaProva ? { confermaProva: true } : {}),
      }
    )
  }

  @Get(':id')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Dettaglio di una fattura ricevuta' })
  @ApiResponse({ status: 404, description: 'FATTURA_RICEVUTA_NON_TROVATA' })
  dettaglio(@Req() req: any, @Param('id', ID) id: string) {
    return this.lettura.dettaglio(requireRequestTenantId(req), id)
  }

  @Get(':id/html')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Documento leggibile della fattura' })
  async html(
    @Req() req: any,
    @Param('id', ID) id: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<string> {
    const html = await this.lettura.html(requireRequestTenantId(req), id)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', SENZA_CACHE)
    return html
  }

  @Get(':id/file')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Scarica il file originale' })
  async file(
    @Req() req: any,
    @Param('id', ID) id: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<StreamableFile> {
    return scarico(res, await this.lettura.originale(requireRequestTenantId(req), id))
  }

  @Get(':id/allegati/:indice')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Scarica un allegato della fattura' })
  @ApiResponse({ status: 404, description: 'ALLEGATO_NON_TROVATO' })
  async allegato(
    @Req() req: any,
    @Param('id', ID) id: string,
    @Param('indice') indice: string,
    @Res({ passthrough: true }) res: Response
  ): Promise<StreamableFile> {
    const tenantId = requireRequestTenantId(req)
    if (!/^\d{1,4}$/.test(indice)) throw allegatoNonTrovato()
    return scarico(res, await this.lettura.allegato(tenantId, id, Number(indice)))
  }
}
