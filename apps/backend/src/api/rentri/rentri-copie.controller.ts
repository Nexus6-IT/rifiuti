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
import {
  FirBloccatoAllInvioError,
  descriviBloccoInvio,
} from '../../domain/fir/guardia-invio-rentri'
import { CaricaQuartaCopiaUseCase } from '../../application/rentri/carica-quarta-copia.use-case'
import {
  AggiornaCopieRentriUseCase,
  CopiaSenzaFirLocale,
} from '../../application/rentri/aggiorna-copie-rentri.use-case'
import { traduciErroreEnte } from './traduci-errore-ente'
import { ConfermaCopiaRicevutaUseCase } from '../../application/rentri/conferma-copia-ricevuta.use-case'
import { LeggiCopieFirUseCase } from '../../application/rentri/leggi-copie-fir.use-case'
import { CopiaRentri, ICopieRentriRepository } from '../../application/rentri/copie-rentri.port'
import { ConfermaCopiaFirRentriDto, RestituisciCopiaFirRentriDto } from './dto/copie-fir-rentri.dto'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` delle copie che l'interfaccia deve poter distinguere come CONFLITTO (409): il messaggio e' gia' scritto per
 * l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'FIR_NON_LEGATO_RENTRI',
  'UNITA_LOCALE_MANCANTE',
  'COPIA_STATO_NON_AMMESSO',
  'COPIA_SOLO_DESTINATARIO',
  'COPIA_RIFIUTATA_DALL_ENTE',
  'COPIA_NON_CONSENTITA',
  'COPIA_ELABORAZIONE_NON_CONCLUSA',
  'COPIA_ESITO_ILLEGGIBILE',
  'COPIA_NON_DISPONIBILE',
  'COPIA_SEDE_DA_CONFERMARE',
  'COPIA_INVIO_IN_ATTESA',
  'COPIA_INVIO_PRECEDENTE_DA_CONFERMARE',
  'COPIA_ELENCO_NON_LEGGIBILE',
  'XFIR_NON_DISPONIBILE',
  'XFIR_NON_TROVATO',
  'XFIR_NON_CONSENTITO',
  'XFIR_NON_VALIDO',
  'XFIR_TROPPO_GRANDE',
])

/** Vista di una copia per l'interfaccia: mai gli id interni del tenant ne' l'hash. */
export interface CopiaVista {
  id: string
  numeroFir: string
  ruolo: CopiaRentri['ruolo']
  stato: CopiaRentri['stato']
  caricataIl: Date | null
  confermataIl: Date | null
  rilevataIl: Date
}

export interface CopieFirVista {
  copie: CopiaVista[]
  puoRestituire: boolean
  ruoliDaConfermare: CopiaRentri['ruolo'][]
}

function vista(c: CopiaRentri): CopiaVista {
  return {
    id: c.id,
    numeroFir: c.numeroFir,
    ruolo: c.ruolo,
    stato: c.stato,
    caricataIl: c.caricataIl,
    confermataIl: c.confermataIl,
    rilevataIl: c.rilevataIl,
  }
}

/** Una copia da confermare, con il FIR a cui appartiene (per l'elenco dell'azienda). */
export interface CopiaDaConfermareVista extends CopiaVista {
  firId: string
}

/**
 * Quarta copia digitale del FIR (FIR in viaggio, P10): il destinatario la restituisce all'ente; produttore,
 * trasportatori e intermediari confermano la presa visione, uno per ogni ruolo in cui l'azienda compare. Nessuna
 * conferma e' automatica.
 *
 * Autorizzazione: stessa politica del ciclo di vita (nessun VIEWER) e, per le rotte che chiamano l'ente, il ruolo
 * effettivo nell'azienda selezionata.
 */
@ApiTags('RENTRI FIR Lifecycle')
@ApiBearerAuth()
@Controller('rentri')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class RentriCopieController {
  constructor(
    private readonly caricaCopia: CaricaQuartaCopiaUseCase,
    private readonly aggiornaCopie: AggiornaCopieRentriUseCase,
    private readonly confermaCopia: ConfermaCopiaRicevutaUseCase,
    private readonly leggiCopie: LeggiCopieFirUseCase,
    private readonly copie: ICopieRentriRepository,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {
    this.logger.setContext('RentriCopieController')
  }

  /** Le copie del FIR e che cosa puo' farne l'azienda. Solo dati locali: nessuna chiamata all'ente. */
  @Get('fir/:id/copie')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Copie digitali del FIR e azioni possibili' })
  @ApiResponse({ status: 200, description: 'Copie per ruolo, puoRestituire, ruoli da confermare' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async copieDelFir(
    @Param('id') firId: string,
    @TenantId() tenantId: string
  ): Promise<CopieFirVista> {
    try {
      const r = await this.leggiCopie.execute(firId, tenantId)
      return { ...r, copie: r.copie.map(vista) }
    } catch (error) {
      throw this.mappaErrore(error)
    }
  }

  /** Le copie ancora da confermare dell'azienda, su tutti i FIR (dai dati locali). */
  @Get('copie/da-confermare')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Copie digitali ancora da confermare, su tutti i FIR' })
  @ApiResponse({ status: 200, description: 'Elenco, anche vuoto' })
  async daConfermare(@TenantId() tenantId: string): Promise<CopiaDaConfermareVista[]> {
    return (await this.copie.elencaDaConfermare(tenantId)).map(c => ({
      ...vista(c),
      firId: c.firId,
    }))
  }

  /**
   * Le copie digitali che l'ente mostra all'azienda e di cui non c'e' un FIR in WasteFlow, come risultavano
   * all'ultimo giro completo. Solo dato locale: nessuna chiamata all'ente.
   */
  @Get('copie/senza-fir-locale')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Copie digitali senza FIR locale (ultimo giro)' })
  @ApiResponse({ status: 200, description: 'Elenco, anche vuoto' })
  async senzaFirLocale(@TenantId() tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    return await this.aggiornaCopie.senzaFirLocale(tenantId)
  }

  /** Rilegge dall'ente le copie rese disponibili all'azienda per questo FIR e aggiorna il registro locale. */
  @Post('fir/:id/copie/aggiorna')
  @BloccatoInContinuita()
  @ApiOperation({ summary: "Rilegge dall'ente le copie ricevute per il FIR" })
  @ApiResponse({ status: 201, description: 'Copie aggiornate' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async aggiorna(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @Req() req: any
  ): Promise<CopieFirVista> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    try {
      await this.leggiCopie.execute(firId, tenantId) // 404 per un FIR di altri
      await this.aggiornaCopie.execute(tenantId, { firId })
      const r = await this.leggiCopie.execute(firId, tenantId)
      return { ...r, copie: r.copie.map(vista) }
    } catch (error) {
      this.logger.error('Aggiornamento copie RENTRI non riuscito', error as Error, {
        firId,
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** «Restituisci la copia»: il destinatario carica l'ultimo xFIR presso l'ente. */
  @Post('fir/:id/copia-digitale')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: "Restituisce la copia digitale del FIR all'ente (destinatario)",
    description:
      "Carica l'ultimo xFIR archiviato come copia digitale del formulario. Se la copia c'è già presso l'ente la registra senza errore.",
  })
  @ApiResponse({ status: 201, description: 'Copia registrata (giaPresente indica se c’era già)' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description: 'COPIA_STATO_NON_AMMESSO, COPIA_SOLO_DESTINATARIO, COPIA_RIFIUTATA_DALL_ENTE, ...',
  })
  async restituisci(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any,
    @Body() dto: RestituisciCopiaFirRentriDto
  ): Promise<{ copia: CopiaVista; giaPresente: boolean }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Restituzione copia digitale RENTRI richiesta', { firId, tenantId, userId })
    try {
      const esito = await this.caricaCopia.execute({
        firId,
        tenantId,
        note: dto?.note,
        userId,
        confermaSede: dto?.sedeConfermata,
        tentativoConfermato: dto?.tentativoConfermato,
      })
      return { copia: vista(esito.copia), giaPresente: esito.giaPresente }
    } catch (error) {
      this.logger.error('Restituzione copia digitale RENTRI non riuscita', error as Error, {
        firId,
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** «Conferma la copia ricevuta»: la presa visione, per UN ruolo. Sempre un gesto dell'utente. */
  @Post('fir/:id/copia-digitale/conferma')
  @BloccatoInContinuita()
  @ApiOperation({ summary: 'Conferma la presa visione della copia ricevuta (un ruolo)' })
  @ApiResponse({ status: 201, description: 'Copia confermata (giaConfermata se lo era già)' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({ status: 409, description: 'COPIA_NON_DISPONIBILE, COPIA_NON_CONSENTITA, ...' })
  async conferma(
    @Param('id') firId: string,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any,
    @Body() dto: ConfermaCopiaFirRentriDto
  ): Promise<{ copia: CopiaVista; giaConfermata: boolean }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Conferma copia digitale RENTRI richiesta', {
      firId,
      tenantId,
      userId,
      ruolo: dto.ruolo,
    })
    try {
      const esito = await this.confermaCopia.execute({ firId, tenantId, ruolo: dto.ruolo })
      return { copia: vista(esito.copia), giaConfermata: esito.giaConfermata }
    } catch (error) {
      this.logger.error('Conferma copia digitale RENTRI non riuscita', error as Error, {
        firId,
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  private mappaErrore(error: unknown): Error {
    if (error instanceof FirBloccatoAllInvioError) {
      const { codice, messaggio } = descriviBloccoInvio(error)
      return new ConflictException({ statusCode: 409, codice, error: codice, message: messaggio })
    }
    if (!(error instanceof DomainException)) {
      return traduciErroreEnte(error)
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
          // Il filtro globale espone `error` e `details`: sono cio' che legge l'interfaccia.
          error: rule,
          message: error.metadata?.details ?? error.message,
          ...(error.metadata?.conferma ? { details: { conferma: error.metadata.conferma } } : {}),
        })
      }
    }
    return new BadRequestException(error.message)
  }
}
