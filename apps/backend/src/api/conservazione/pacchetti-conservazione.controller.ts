/**
 * Pacchetti di conservazione a norma: lettura, download di indice e rapporto, riepilogo, «Riprova» e «Annulla»
 * (C7, §4.8). Azienda SELEZIONATA (`requireRequestTenantId`), mai dal corpo. `@Roles` esplicito su ogni rotta e
 * controllo del ruolo EFFETTIVO nell'azienda scelta: le letture a tutti i ruoli di lettura, «Riprova» e «Annulla»
 * solo ADMIN e SUPER_ADMIN. Nessuna risposta contiene byte di documenti; i due download controllano l'impronta.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { Response } from 'express'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { RUOLI_AMMINISTRATORI, RUOLI_LETTURA } from '../legami-movimento/ruoli'
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { RuoloEffettivoService, type RuoloApplicativo } from '../me/ruolo-effettivo.service'
import {
  AnnullaPacchettoDto,
  ListaPacchettiQueryDto,
  PacchettoParamDto,
} from './dto/pacchetti-conservazione.dto'

@ApiTags('conservazione')
@ApiBearerAuth()
@Controller('conservazione')
@RichiedeModulo('conservazione')
@UseGuards(JwtAuthGuard, RolesGuard)
export class PacchettiConservazioneController {
  constructor(
    private readonly lettura: LetturaConservazioneService,
    private readonly riprova: RiprovaPacchettoService,
    private readonly membership: RuoloEffettivoService
  ) {}

  private async con(req: any, ammessi: readonly RuoloApplicativo[]): Promise<string> {
    const tenantId = requireRequestTenantId(req)
    await richiediRuoloEffettivo(this.membership, req.user, tenantId, ammessi)
    return tenantId
  }

  private intestazioniDownload(res: Response, f: { nomeFile: string; tipoMime: string }): void {
    res.setHeader('Content-Type', f.tipoMime)
    res.setHeader('Content-Disposition', `attachment; filename="${f.nomeFile}"`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
  }

  @Get('pacchetti')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Elenco dei pacchetti (senza byte), con filtri e paginazione' })
  async lista(@Req() req: any, @Query() q: ListaPacchettiQueryDto) {
    return this.lettura.lista(await this.con(req, RUOLI_LETTURA), q)
  }

  @Get('pacchetti/:id')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Dettaglio di un pacchetto: documenti ed eventi (senza byte)' })
  @ApiResponse({ status: 404, description: 'PACCHETTO_NON_TROVATO' })
  async dettaglio(@Req() req: any, @Param() p: PacchettoParamDto) {
    return this.lettura.dettaglio(await this.con(req, RUOLI_LETTURA), p.id)
  }

  @Get('pacchetti/:id/indice')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: "Scarica l'indice XML del pacchetto" })
  @ApiResponse({ status: 404, description: 'PACCHETTO_NON_TROVATO' })
  async indice(
    @Req() req: any,
    @Param() p: PacchettoParamDto,
    @Res({ passthrough: true }) res: Response
  ): Promise<StreamableFile> {
    const f = await this.lettura.indice(await this.con(req, RUOLI_LETTURA), p.id)
    this.intestazioniDownload(res, f)
    return new StreamableFile(f.contenuto, { length: f.contenuto.length })
  }

  @Get('pacchetti/:id/rapporto')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({ summary: 'Scarica il rapporto di versamento del conservatore' })
  @ApiResponse({ status: 404, description: 'PACCHETTO_NON_TROVATO o RAPPORTO_ASSENTE' })
  async rapporto(
    @Req() req: any,
    @Param() p: PacchettoParamDto,
    @Res({ passthrough: true }) res: Response
  ): Promise<StreamableFile> {
    const f = await this.lettura.rapporto(await this.con(req, RUOLI_LETTURA), p.id)
    this.intestazioniDownload(res, f)
    return new StreamableFile(f.contenuto, { length: f.contenuto.length })
  }

  @Post('pacchetti/:id/riprova')
  @HttpCode(HttpStatus.CREATED)
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary: 'Crea la versione successiva di un pacchetto RIFIUTATO o in ERRORE_VERSAMENTO',
  })
  @ApiResponse({
    status: 409,
    description:
      'NON_RIPROVABILE, SORGENTE_ALTERATA, CONFIGURAZIONE_ASSENTE, TIPO_NON_ATTIVO, CLASSE_NON_CONFIGURATA o OPERAZIONE_CONCORRENTE',
  })
  async riprovaPacchetto(@Req() req: any, @Param() p: PacchettoParamDto) {
    const tenantId = await this.con(req, RUOLI_AMMINISTRATIVI)
    return this.riprova.riprova(tenantId, req.user.id, p.id)
  }

  @Post('pacchetti/:id/annulla')
  @HttpCode(HttpStatus.OK)
  @Roles(...RUOLI_AMMINISTRATORI)
  @ApiOperation({
    summary:
      'Annulla a mano un pacchetto DA_VERSARE (motivo MANUALE) o RIFIUTATO/ERRORE_VERSAMENTO con sorgente alterata (motivo SORGENTE_ALTERATA)',
  })
  @ApiResponse({
    status: 409,
    description: 'NON_ANNULLABILE, MOTIVO_NON_AMMESSO, SORGENTE_INTEGRA o OPERAZIONE_CONCORRENTE',
  })
  async annulla(@Req() req: any, @Param() p: PacchettoParamDto, @Body() dto: AnnullaPacchettoDto) {
    const tenantId = await this.con(req, RUOLI_AMMINISTRATIVI)
    return this.riprova.annulla(tenantId, req.user.id, p.id, dto)
  }

  @Get('riepilogo')
  @Roles(...RUOLI_LETTURA)
  @ApiOperation({
    summary: 'Conteggi per stato e tipo e prossima scadenza del registro',
  })
  async riepilogo(@Req() req: any) {
    return this.lettura.riepilogo(await this.con(req, RUOLI_LETTURA))
  }
}
