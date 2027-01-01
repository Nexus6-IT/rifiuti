import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { TenantId } from '../../core/decorators/tenant.decorator'
import { UserId } from '../../core/decorators/user.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'
import { Roles } from '../../auth/decorators/roles.decorator'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { LoggerService } from '../../core/logger/logger.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { DomainException } from '../../domain/shared/domain-exception'
import { EsitoCompletamentoFirma } from '../../application/rentri/completa-operazione-con-firma.use-case'
import {
  EsitoTrasbordoParziale,
  TrasbordoParzialeRentriUseCase,
} from '../../application/rentri/trasbordo-parziale-rentri.use-case'
import { TrasbordoParzialeFirRentriDto } from './dto/trasbordo-parziale-fir-rentri.dto'
import { FirmaPartenzaFirRentriDto } from './dto/firma-partenza-fir-rentri.dto'
import { RiprendiTrasbordoParzialeDto } from './dto/riprendi-trasbordo-parziale.dto'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` degli errori di VALIDAZIONE del trasbordo parziale (FIR in viaggio, P7): 400 con `codice` stabile e il
 * messaggio gia' scritto per l'utente (senza il prefisso tecnico di `DomainException`).
 */
const RULE_VALIDAZIONE = new Set([
  'TRASBORDO_PARZIALE_NON_VALIDO',
  'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO',
  'TRASBORDO_PARZIALE_FIGLIO_NON_CREATO',
])

/**
 * `rule` che l'interfaccia deve poter distinguere come CONFLITTO di stato (409): l'operazione non e' disponibile ora
 * (lo dice l'ente), c'e' un invio o una firma in corso, o il figlio e' rimasto a meta' e va portato avanti con
 * «Riprova». Il messaggio e' gia' scritto per l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'FIR_NON_LEGATO_RENTRI',
  'CF_TENANT_MANCANTE',
  'OPERAZIONE_NON_DISPONIBILE',
  'SESSIONE_FIRMA_IN_CORSO',
  'SESSIONE_FIRMA_NON_ATTIVA',
  'TRASBORDO_PARZIALE_SOGGETTO_NON_NEL_FIR',
  'TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO',
  'TRASBORDO_PARZIALE_DA_FIRMARE',
  'TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO',
  'TRASBORDO_PARZIALE_IN_VERIFICA',
  'TRASBORDO_PARZIALE_GIA_REGISTRATO',
  'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
  'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO',
  'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO',
  'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO',
  'TRASBORDO_PARZIALE_FIGLIO_ANNULLATO',
  // Esito ignoto: uno stato da verificare, mai un 500 generico.
  'TRASBORDO_PARZIALE_ESITO_INCERTO',
  'FIRMA_TRASBORDO_PARZIALE_NON_DISPONIBILE',
])

/**
 * Trasbordo parziale di un FIR digitale in viaggio (FIR in viaggio, P7). Controller DEDICATO, sullo stesso prefisso
 * `rentri/fir` del ciclo di vita: l'operazione crea un secondo formulario (il figlio) e ha un suo percorso di
 * ripresa, quindi non si mescola alle operazioni a un solo formulario.
 *
 * Autorizzazione: stessa politica del ciclo di vita (nessun VIEWER), e il ruolo effettivo nell'azienda selezionata
 * (un consulente VIEWER nell'azienda non scrive verso l'ente).
 */
@ApiTags('RENTRI FIR Lifecycle')
@ApiBearerAuth()
@Controller('rentri/fir')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class RentriTrasbordoParzialeController {
  constructor(
    private readonly trasbordoParzialeUseCase: TrasbordoParzialeRentriUseCase,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {
    this.logger.setContext('RentriTrasbordoParzialeController')
  }

  /**
   * Dichiara un trasbordo parziale: crea il formulario figlio (numero vidimato dalla scorta), lo trasmette e SOLO
   * POI lo dichiara sull'origine. La disponibilita' la decide `/azioni`. Se l'origine non si tocca (figlio non
   * nato) o il figlio resta a meta', l'errore lo dice con un codice stabile.
   */
  @Post(':id/trasbordo-parziale')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Dichiara il trasbordo parziale di una parte del carico a un altro trasportatore',
    description:
      "Verifica che l'azienda sia un trasportatore del FIR e che /azioni proponga il trasbordo; crea il formulario figlio " +
      "(con un numero vidimato dalla scorta), lo trasmette con l'origine e solo dopo lo dichiara sull'origine; poi chiede la firma del trasbordo.",
  })
  @ApiResponse({ status: 201, description: "Trasbordo accettato dall'ente" })
  @ApiResponse({ status: 400, description: "Dati non validi o trasbordo rifiutato dall'ente" })
  @ApiResponse({ status: 404, description: 'FIR o trasportatore non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'OPERAZIONE_NON_DISPONIBILE, TRASBORDO_PARZIALE_SOGGETTO_NON_NEL_FIR, TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO, TRASBORDO_PARZIALE_DA_FIRMARE, TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO, TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO, TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO, TRASBORDO_PARZIALE_IN_VERIFICA, TRASBORDO_PARZIALE_ESITO_INCERTO o SESSIONE_FIRMA_IN_CORSO; per un figlio annullato con dichiarazione senza esito, TRASBORDO_PARZIALE_GIA_REGISTRATO o TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE (con details.conferma, da rimandare in reinvioConfermato)',
  })
  async dichiaraTrasbordoParziale(
    @Param('id') firId: string,
    @Body() dto: TrasbordoParzialeFirRentriDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoTrasbordoParziale> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Trasbordo parziale RENTRI richiesto', { firId, tenantId, userId })

    try {
      return await this.trasbordoParzialeUseCase.invia({
        firId,
        tenantId,
        trasportatoreId: dto.trasportatoreId,
        quantitaTrasbordata: dto.quantitaTrasbordata,
        causale: dto.causale,
        reinvioConfermato: dto.reinvioConfermato,
        numeroColli: dto.numeroColli,
        datiViaggio: {
          rinfusa: dto.rinfusa,
          verificatoInPartenza: dto.verificatoInPartenza,
          targaAutomezzo: dto.targaAutomezzo,
          conducenteNome: dto.conducenteNome,
          conducenteCognome: dto.conducenteCognome,
          targaRimorchio: dto.targaRimorchio,
          percorso: dto.percorso,
        },
        utenteId: userId,
        firmatario: req.user?.email ?? userId,
        correlationId: dto.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Trasbordo parziale RENTRI non riuscito', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * «Riprova» su un figlio rimasto a meta' (emissione, trasmissione o dichiarazione non riuscite): porta avanti
   * lo STESSO figlio, mai un secondo.
   */
  @Post(':id/trasbordo-parziale/:figlioId/riprendi')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Porta a termine un trasbordo parziale rimasto a metà',
    description:
      "Riprende dal formulario figlio gia creato: lo emette se e' ancora in bozza, lo trasmette se non lo e', e lo dichiara sull'origine se l'ente non lo mostra ancora. Non crea mai un secondo figlio.",
  })
  @ApiResponse({ status: 201, description: "Trasbordo accettato dall'ente" })
  @ApiResponse({ status: 404, description: 'FIR o figlio non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'Come la dichiarazione, più TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE (con details.conferma, da rimandare in reinvioConfermato)',
  })
  async riprendiTrasbordoParziale(
    @Param('id') firId: string,
    @Param('figlioId') figlioId: string,
    @Body() dto: RiprendiTrasbordoParzialeDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoTrasbordoParziale> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Ripresa del trasbordo parziale RENTRI richiesta', {
      firId,
      figlioId,
      tenantId,
      userId,
    })

    try {
      return await this.trasbordoParzialeUseCase.riprendi({
        firId,
        tenantId,
        figlioFirId: figlioId,
        reinvioConfermato: dto?.reinvioConfermato,
        utenteId: userId,
        firmatario: req.user?.email ?? userId,
        correlationId: dto?.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Ripresa del trasbordo parziale RENTRI non riuscita', error, {
        firId,
        figlioId,
        tenantId,
      })
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * Firma del trasbordo parziale (FIR in viaggio, P7): del trasportatore che lo ha dichiarato, e solo se l'ente
   * mostra un trasbordo non firmato che e' proprio il suo. Una sola richiesta sul telefono.
   */
  @Post(':id/firma-trasbordo-parziale')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Firma il trasbordo parziale su RENTRI',
    description:
      "Verifica /azioni (AcquisizioneFirmaTrasbordoParziale) e che l'ente mostri un solo trasbordo non firmato, quello dichiarato dall'azienda, poi chiede la firma remota. Esiti: COMPLETATA, IN_ATTESA, SCADUTA, RIFIUTATA.",
  })
  @ApiResponse({ status: 201, description: 'Esito della firma' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'FIRMA_TRASBORDO_PARZIALE_NON_DISPONIBILE, TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO o SESSIONE_FIRMA_IN_CORSO',
  })
  async firmaTrasbordoParziale(
    @Param('id') firId: string,
    @Body() dto: FirmaPartenzaFirRentriDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoCompletamentoFirma> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Firma trasbordo parziale RENTRI richiesta', { firId, tenantId, userId })

    try {
      return await this.trasbordoParzialeUseCase.firma({
        firId,
        tenantId,
        utenteId: userId,
        nuovaSessione: dto?.nuovaSessione,
        correlationId: dto?.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Firma trasbordo parziale RENTRI non riuscita', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * Il legame del FIR con i trasbordi parziali: l'origine (se e' un figlio) e i figli (se e' un'origine), con
   * quali sono gia' dichiarati. Sola lettura, nessuna chiamata a RENTRI.
   */
  @Get(':id/trasbordi-parziali')
  @ApiOperation({
    summary: 'Legami del FIR con i trasbordi parziali',
    description:
      'Origine (se il FIR e un figlio) e figli (se e un origine), con lo stato della dichiarazione.',
  })
  @ApiResponse({ status: 200, description: 'Legami del FIR' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async legami(@Param('id') firId: string, @TenantId() tenantId: string) {
    try {
      return await this.trasbordoParzialeUseCase.legami(firId, tenantId)
    } catch (error: any) {
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * Mappa una `DomainException` sull'eccezione HTTP corrispondente. Il messaggio dei codici del trasbordo e' gia'
   * scritto per l'utente (`metadata.details`), senza il prefisso tecnico «Business rule violated».
   */
  private mappaErroreDominio(error: unknown): Error {
    if (!(error instanceof DomainException)) {
      return error as Error
    }
    if (error.code === 'NOT_FOUND') {
      return new NotFoundException(error.message)
    }
    if (error.code === 'UNAUTHORIZED') {
      return new UnauthorizedException(error.message)
    }
    if (error.code === 'BUSINESS_RULE_VIOLATION') {
      const rule = error.metadata?.rule as string | undefined
      if (rule && RULE_CONFLITTO.has(rule)) {
        return new ConflictException({
          statusCode: 409,
          codice: rule,
          error: rule,
          message: error.metadata?.details ?? error.message,
          ...(error.metadata?.conferma ? { details: { conferma: error.metadata.conferma } } : {}),
        })
      }
      if (rule && RULE_VALIDAZIONE.has(rule)) {
        return new BadRequestException({
          statusCode: 400,
          codice: rule,
          error: rule,
          message: error.metadata?.details ?? error.message,
        })
      }
      return new BadRequestException(error.message)
    }
    return new BadRequestException(error.message)
  }
}
