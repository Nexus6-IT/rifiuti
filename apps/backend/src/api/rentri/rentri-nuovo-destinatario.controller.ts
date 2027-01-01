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
  EsitoNuovoDestinatario,
  EsitoVerificaNuovoDestinatario,
  NuovoDestinatarioRentriUseCase,
} from '../../application/rentri/nuovo-destinatario-rentri.use-case'
import { DestinatarioSuccessivo } from '../../application/rentri/destinatari-successivi.port'
import { NuovoDestinatarioFirRentriDto } from './dto/nuovo-destinatario-fir-rentri.dto'
import { FirmaPartenzaFirRentriDto } from './dto/firma-partenza-fir-rentri.dto'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` degli errori di VALIDAZIONE del nuovo destinatario (FIR in viaggio, P8): 400 con `codice` stabile e il
 * messaggio gia' scritto per l'utente (senza il prefisso tecnico di `DomainException`).
 */
const RULE_VALIDAZIONE = new Set([
  'NUOVO_DESTINATARIO_NON_VALIDO',
  'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO',
])

/**
 * `rule` che l'interfaccia deve poter distinguere come CONFLITTO di stato (409): l'operazione non e' disponibile ora
 * (lo dice l'ente), c'e' un invio o una firma in corso, o l'esito e' ignoto e va verificato. Il messaggio e' gia'
 * scritto per l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'FIR_NON_LEGATO_RENTRI',
  'CF_TENANT_MANCANTE',
  'OPERAZIONE_NON_DISPONIBILE',
  'SESSIONE_FIRMA_IN_CORSO',
  'SESSIONE_FIRMA_NON_ATTIVA',
  'NUOVO_DESTINATARIO_SOGGETTO_NON_NEL_FIR',
  'NUOVO_DESTINATARIO_DA_FIRMARE',
  'NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO',
  'NUOVO_DESTINATARIO_IN_VERIFICA',
  'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE',
  'NUOVO_DESTINATARIO_GIA_REGISTRATO',
  // Esito ignoto: uno stato da verificare, mai un 500 generico.
  'NUOVO_DESTINATARIO_ESITO_INCERTO',
  'FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE',
])

/** Vista di un destinatario successivo per l'interfaccia: mai il corpo inviato ne' ids interni dell'anagrafica. */
export interface DestinatarioSuccessivoVista {
  ordine: number
  denominazione: string
  codiceFiscale: string | null
  numIscrSito: string | null
  indirizzo: string | null
  /** Tolto dall'ente prima della firma: resta come traccia. */
  annullato: boolean
  creatoIl: Date
}

/**
 * Nuovo destinatario di un FIR digitale respinto o accettato parzialmente (FIR in viaggio, P8). Controller
 * DEDICATO, sullo stesso prefisso `rentri/fir` del ciclo di vita.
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
export class RentriNuovoDestinatarioController {
  constructor(
    private readonly nuovoDestinatarioUseCase: NuovoDestinatarioRentriUseCase,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {
    this.logger.setContext('RentriNuovoDestinatarioController')
  }

  /**
   * Indica il nuovo destinatario dopo un respingimento. La disponibilita' la decide `/azioni`. Lo snapshot del
   * destinatario nasce solo dopo l'esito positivo dell'ente; il destinatario di partenza non cambia.
   */
  @Post(':id/destinatario-successivo')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Indica il nuovo destinatario di un rifiuto respinto o accettato parzialmente',
    description:
      "Verifica che l'azienda sia il produttore o un trasportatore del FIR e che /azioni proponga l'operazione, invia " +
      'il destinatario scelto dal registro e, solo se l’ente accetta, lo aggiunge al formulario (il destinatario di ' +
      'partenza resta). La firma si chiede con la rotta dedicata.',
  })
  @ApiResponse({ status: 201, description: "Nuovo destinatario accettato dall'ente" })
  @ApiResponse({ status: 400, description: "Dati non validi o rifiutato dall'ente" })
  @ApiResponse({ status: 404, description: 'FIR o destinatario non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'OPERAZIONE_NON_DISPONIBILE, NUOVO_DESTINATARIO_SOGGETTO_NON_NEL_FIR, NUOVO_DESTINATARIO_DA_FIRMARE, NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO, NUOVO_DESTINATARIO_IN_VERIFICA, NUOVO_DESTINATARIO_ESITO_INCERTO, NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE (con details.conferma, da rimandare in reinvioConfermato), NUOVO_DESTINATARIO_GIA_REGISTRATO o SESSIONE_FIRMA_IN_CORSO',
  })
  async indicaNuovoDestinatario(
    @Param('id') firId: string,
    @Body() dto: NuovoDestinatarioFirRentriDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoNuovoDestinatario> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Nuovo destinatario RENTRI richiesto', { firId, tenantId, userId })

    try {
      return await this.nuovoDestinatarioUseCase.invia({
        firId,
        tenantId,
        destinatarioId: dto.destinatarioId,
        sedeId: dto.sedeId,
        reinvioConfermato: dto.reinvioConfermato,
        utenteId: userId,
        correlationId: dto.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Nuovo destinatario RENTRI non riuscito', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * Firma dei dati del nuovo destinatario: si chiede solo se `/azioni`, per il CF dell'azienda, propone
   * `AcquisizioneFirmaDestinatarioSuccessivo`. Una sola richiesta sul telefono.
   */
  @Post(':id/firma-destinatario-successivo')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Firma su RENTRI i dati del nuovo destinatario',
    description:
      'Verifica /azioni (AcquisizioneFirmaDestinatarioSuccessivo) e chiede la firma remota. Esiti: COMPLETATA, IN_ATTESA, SCADUTA, RIFIUTATA.',
  })
  @ApiResponse({ status: 201, description: 'Esito della firma' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description: 'FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE o SESSIONE_FIRMA_IN_CORSO',
  })
  async firmaNuovoDestinatario(
    @Param('id') firId: string,
    @Body() dto: FirmaPartenzaFirRentriDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoCompletamentoFirma> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Firma nuovo destinatario RENTRI richiesta', { firId, tenantId, userId })

    try {
      return await this.nuovoDestinatarioUseCase.firma({
        firId,
        tenantId,
        utenteId: userId,
        nuovaSessione: dto?.nuovaSessione,
        correlationId: dto?.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Firma nuovo destinatario RENTRI non riuscita', error, { firId, tenantId })
      throw this.mappaErroreDominio(error)
    }
  }

  /**
   * «Verifica con l'ente»: chiude un invio rimasto senza esito. Fa solo la riconciliazione (lettura presso l'ente,
   * snapshot locale se il destinatario c'e'): nessun nuovo invio, nessuna firma.
   */
  @Post(':id/destinatario-successivo/verifica')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Verifica con l’ente un nuovo destinatario rimasto senza esito',
    description:
      "Legge il formulario presso l'ente e chiude l'invio rimasto senza esito: se il destinatario c'e' lo aggiunge al formulario (una volta sola), se non c'e' piu' dopo la finestra di attesa lo segna non riuscito. Non invia nulla e non chiede firme.",
  })
  @ApiResponse({
    status: 201,
    description: 'PRESENTE, ASSENTE, ALTRO_DESTINATARIO o NIENTE_DA_VERIFICARE',
  })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description: 'NUOVO_DESTINATARIO_IN_VERIFICA o SESSIONE_FIRMA_IN_CORSO',
  })
  async verificaNuovoDestinatario(
    @Param('id') firId: string,
    @Body() dto: FirmaPartenzaFirRentriDto,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any
  ): Promise<EsitoVerificaNuovoDestinatario> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Verifica nuovo destinatario RENTRI richiesta', { firId, tenantId, userId })

    try {
      return await this.nuovoDestinatarioUseCase.verifica({
        firId,
        tenantId,
        utenteId: userId,
        correlationId: dto?.correlationId,
      })
    } catch (error: any) {
      this.logger.error('Verifica nuovo destinatario RENTRI non riuscita', error, {
        firId,
        tenantId,
      })
      throw this.mappaErroreDominio(error)
    }
  }

  /** Destinatari successivi del FIR, dal primo: sola lettura, nessuna chiamata all'ente. */
  @Get(':id/destinatari-successivi')
  @ApiOperation({
    summary: 'Destinatari successivi di un FIR respinto',
    description:
      'Il destinatario di partenza non e qui: il FIR ne conserva piu di uno, in ordine. Gli annullati restano come traccia.',
  })
  @ApiResponse({ status: 200, description: 'Elenco dei destinatari successivi' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async elencaDestinatariSuccessivi(
    @Param('id') firId: string,
    @TenantId() tenantId: string
  ): Promise<{ destinatari: DestinatarioSuccessivoVista[] }> {
    try {
      const righe = await this.nuovoDestinatarioUseCase.elenca(firId, tenantId)
      return { destinatari: righe.map(aVista) }
    } catch (error: any) {
      throw this.mappaErroreDominio(error)
    }
  }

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

function aVista(d: DestinatarioSuccessivo): DestinatarioSuccessivoVista {
  return {
    ordine: d.ordine,
    denominazione: d.denominazione,
    codiceFiscale: d.codiceFiscale,
    numIscrSito: d.numIscrSito,
    indirizzo: d.indirizzo,
    annullato: d.annullato,
    creatoIl: d.createdAt,
  }
}
