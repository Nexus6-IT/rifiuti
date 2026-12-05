/**
 * Archivio degli anni precedenti al taglio (I11 T5): consultazione e scarico, SOLA LETTURA.
 * Solo rotte GET (lo prova la spec): nessun modo di creare, modificare o cancellare dall'API. L'azienda e'
 * quella SELEZIONATA (`requireRequestTenantId`), ruoli ADMIN e OPERATOR (e il super admin con
 * un'azienda selezionata); modulo `registro`. I dati non sono mai nel registro vivo.
 *
 * Prefix globale `api/v1` applicato dall'app (NON ripetuto qui).
 */
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import {
  AnnoArchivio,
  ArchivioImportatoService,
  DettaglioRiga,
  DocumentoVista,
  PaginaRighe,
} from '../../application/migrazione/archivio/archivio-importato.service'
import { Roles } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { contentDisposition } from '../common/content-disposition'
import { RicercaArchivioDto } from './dto/ricerca-archivio.dto'

type RispostaConIntestazioni = { setHeader(nome: string, valore: string): void }

/** Un download non si mette in cache e non si reinterpreta: byte come sono. */
function intestazioniDownload(res: RispostaConIntestazioni): void {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}

@ApiTags('archivio-importato')
@ApiBearerAuth()
@Controller('archivio-importato')
@RichiedeModulo('registro')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class ArchivioImportatoController {
  constructor(private readonly archivio: ArchivioImportatoService) {}

  @Get('anni')
  @ApiOperation({ summary: 'Anni archiviati dell azienda, con i conteggi per tabella' })
  anni(@Req() req: any): Promise<AnnoArchivio[]> {
    return this.archivio.elencaAnni(requireRequestTenantId(req))
  }

  @Get(':archivioId/righe')
  @ApiOperation({ summary: 'Ricerca paginata nelle righe di una tabella dell anno archiviato' })
  @ApiResponse({ status: 404, description: 'Archivio inesistente per l azienda' })
  righe(
    @Req() req: any,
    @Param('archivioId', ParseUUIDPipe) archivioId: string,
    @Query() q: RicercaArchivioDto
  ): Promise<PaginaRighe> {
    return this.archivio.cerca(requireRequestTenantId(req), archivioId, q)
  }

  @Get('righe/:rigaId')
  @ApiOperation({ summary: 'Una riga archiviata con tutti i campi decodificati' })
  @ApiResponse({ status: 404, description: 'Riga inesistente per l azienda' })
  riga(@Req() req: any, @Param('rigaId', ParseUUIDPipe) rigaId: string): Promise<DettaglioRiga> {
    return this.archivio.dettaglio(requireRequestTenantId(req), rigaId)
  }

  @Get(':archivioId/documenti')
  @ApiOperation({
    summary: 'Documenti forniti dal cliente (MUD telematici, ricevute), senza i byte',
  })
  documenti(
    @Req() req: any,
    @Param('archivioId', ParseUUIDPipe) archivioId: string
  ): Promise<DocumentoVista[]> {
    return this.archivio.documenti(requireRequestTenantId(req), archivioId)
  }

  @Get('documenti/:documentoId/contenuto')
  @ApiOperation({ summary: 'Scarica un documento esattamente come lo ha consegnato il cliente' })
  async documento(
    @Req() req: any,
    @Param('documentoId', ParseUUIDPipe) documentoId: string,
    @Res({ passthrough: true }) res: RispostaConIntestazioni
  ): Promise<StreamableFile> {
    const f = await this.archivio.scaricaDocumento(requireRequestTenantId(req), documentoId)
    intestazioniDownload(res)
    return new StreamableFile(f.contenuto, {
      type: f.mime,
      disposition: contentDisposition('attachment', f.nomeFile),
      length: f.contenuto.length,
    })
  }

  @Get(':archivioId/pacchetto')
  @ApiOperation({
    summary:
      'Pacchetto d archivio (ZIP): CSV per tabella, PDF del registro, documenti e manifest con le impronte',
  })
  async pacchetto(
    @Req() req: any,
    @Param('archivioId', ParseUUIDPipe) archivioId: string,
    @Res({ passthrough: true }) res: RispostaConIntestazioni
  ): Promise<StreamableFile> {
    const f = await this.archivio.esportaPacchetto(requireRequestTenantId(req), archivioId)
    intestazioniDownload(res)
    return new StreamableFile(f.contenuto, {
      type: f.mime,
      disposition: contentDisposition('attachment', f.nomeFile),
      length: f.contenuto.length,
    })
  }
}
