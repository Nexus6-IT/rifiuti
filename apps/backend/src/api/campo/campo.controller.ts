import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common'
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { requireRequestTenantId } from '../../core/context/resolve-request-tenant'
import { ConsentitoAutista } from '../../core/decorators/consentito-autista.decorator'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { AllegatiCampoService } from '../../application/campo/allegati-campo.service'
import { EventiCampoService } from '../../application/campo/eventi-campo.service'
import { RicevuteRitiroService } from '../../application/campo/ricevute-ritiro.service'
import { GiroService } from '../../application/campo/giro.service'
import { CredenzialiFirmaPersonaService } from '../../application/rentri/credenziali-firma-persona.service'
import { EventoCampoDto, FotoCampoDto, GiroQueryDto, RicevutaCampoDto } from './dto/campo.dto'
import { FotoCampoInterceptor, type FotoMulter } from './foto-campo-upload'
import { comeHttpCampo } from './errori-http'

/** L'app di oggi manda sempre `X-Tenant-ID` con cio' che invia dalla coda. */
const invioDa = (req: any) => ({ appDaAggiornare: !req.headers?.['x-tenant-id'] })

/**
 * App campo (P1): rotte `/campo/*` dell'autista. Sono le uniche, con logout e profilo, che un
 * utente `AUTISTA` puo' usare (`@ConsentitoAutista`); a un utente d'ufficio rispondono 403, perche'
 * il giro e' sempre quello dell'autista collegato all'utente che chiede.
 */
@ApiTags('campo')
@Controller('campo')
@RichiedeModulo('campo')
@ConsentitoAutista('rotte dell’app campo')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class CampoController {
  constructor(
    private readonly giroService: GiroService,
    private readonly eventi: EventiCampoService,
    private readonly ricevute: RicevuteRitiroService,
    private readonly foto: AllegatiCampoService,
    private readonly credenziali: CredenzialiFirmaPersonaService
  ) {}

  @Get('giro')
  @ApiOperation({ summary: 'Ritiri programmati del giorno dell’autista collegato all’utente' })
  giro(@Req() req: any, @Query() q: GiroQueryDto) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Il giro è riservato agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    const tenantId = requireRequestTenantId(req)
    return comeHttpCampo(() => this.giroService.giro(tenantId, req.user.id, q.data))
  }

  /**
   * Invio di un esito dal telefono. Idempotente sull'`id` (uuid del telefono): un reinvio risponde
   * 200 con lo stesso corpo. Sempre 200 anche alla prima volta, cosi' la risposta e' identica.
   */
  @Post('eventi')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registra un esito dal campo (idempotente sull’id dell’evento)' })
  @ApiResponse({ status: 403, description: 'AUTISTA_NON_COLLEGATO / GIRO_RISERVATO_AGLI_AUTISTI' })
  @ApiResponse({ status: 409, description: 'EVENTO_DI_ALTRO_UTENTE' })
  registraEvento(@Req() req: any, @Body() dto: EventoCampoDto) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Gli esiti dal campo sono riservati agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    const tenantId = requireRequestTenantId(req)
    return comeHttpCampo(() => this.eventi.registra(tenantId, req.user.id, dto), invioDa(req))
  }

  /** L'app chiede se mostrare l'invio al cliente (spento per default). */
  @Get('ricevute/configurazione')
  @ApiOperation({ summary: 'Impostazioni delle ricevute di ritiro (invio al cliente acceso o no)' })
  configurazioneRicevute(@Req() req: any) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Le ricevute dal campo sono riservate agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    return this.ricevute.configurazione()
  }

  /**
   * Ricevuta di ritiro con la firma del cliente sullo schermo. Idempotente sull'`id` (uuid del
   * telefono). Il PDF lo genera il server: la ricevuta e' una firma elettronica SEMPLICE e non
   * sostituisce il FIR.
   */
  /**
   * Con quale credenziale CA-RENTRI firmero' (C1), in SOLA LETTURA: la mia, quella dell'azienda o nessuna.
   * Sempre e solo per se stesso. Non restituisce mai il codice della credenziale, nemmeno mascherato:
   * la scheda dell'app mostra solo l'origine e la data dell'ultima verifica.
   */
  @Get('credenziale-firma')
  @ApiOperation({ summary: 'Con quale credenziale firmo (la mia, dell’azienda o nessuna)' })
  @ApiResponse({ status: 403, description: 'GIRO_RISERVATO_AGLI_AUTISTI' })
  async credenzialeFirma(@Req() req: any) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Questa scheda è riservata agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    const tenantId = requireRequestTenantId(req)
    const { origine, verificataIl } = await comeHttpCampo(() =>
      this.credenziali.mia(tenantId, req.user.id)
    )
    return { origine, verificataIl }
  }

  @Post('ricevute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registra una ricevuta di ritiro firmata (idempotente sull’id)' })
  @ApiResponse({ status: 403, description: 'AUTISTA_NON_COLLEGATO / GIRO_RISERVATO_AGLI_AUTISTI' })
  @ApiResponse({
    status: 409,
    description: 'RICEVUTA_DI_ALTRO_UTENTE / RICEVUTA_NON_CONSENTITA / RICEVUTA_LIMITE_RITIRO',
  })
  registraRicevuta(@Req() req: any, @Body() dto: RicevutaCampoDto) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Le ricevute dal campo sono riservate agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    const tenantId = requireRequestTenantId(req)
    return comeHttpCampo(() => this.ricevute.registra(tenantId, req.user.id, dto), invioDa(req))
  }

  /**
   * Foto di un esito GIA' registrato dallo stesso autista (multipart: `foto`, `id`, `sha256`).
   * Idempotente sull'`id` della foto. Il server ricalcola lo SHA-256 e rifiuta se non coincide.
   * Tetti: 1 MB per foto, 3 foto per esito. Un'app che non manda foto non e' toccata (rotta nuova).
   */
  @Post('eventi/:eventoId/foto')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FotoCampoInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Allega una foto a un esito dal campo (idempotente sull’id della foto)',
  })
  @ApiResponse({ status: 404, description: 'Evento non trovato' })
  @ApiResponse({ status: 409, description: 'EVENTO_DI_ALTRO_UTENTE / FOTO_GIA_USATA' })
  @ApiResponse({ status: 413, description: 'FOTO_TROPPO_GRANDE' })
  @ApiResponse({ status: 415, description: 'FOTO_TIPO_NON_AMMESSO' })
  @ApiResponse({ status: 422, description: 'FOTO_HASH_NON_CORRISPONDENTE / FOTO_LIMITE_EVENTO' })
  registraFoto(
    @Req() req: any,
    @Param('eventoId', ParseUUIDPipe) eventoId: string,
    @Body() dto: FotoCampoDto,
    @UploadedFile() file?: FotoMulter
  ) {
    if (req.user?.role !== 'AUTISTA') {
      throw new ForbiddenException({
        message: 'Le foto dal campo sono riservate agli autisti.',
        error: 'GIRO_RISERVATO_AGLI_AUTISTI',
      })
    }
    const tenantId = requireRequestTenantId(req)
    return comeHttpCampo(
      () =>
        this.foto.registra(tenantId, req.user.id, eventoId.toLowerCase(), {
          id: dto.id,
          sha256: dto.sha256,
          contenuto: file?.buffer,
        }),
      invioDa(req)
    )
  }
}
