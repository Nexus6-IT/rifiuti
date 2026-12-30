import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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
import { RUOLI_AMMINISTRATIVI, richiediRuoloEffettivo } from '../me/richiedi-ruolo-effettivo'
import { LoggerService } from '../../core/logger/logger.service'
import { RichiedeModulo } from '../../core/decorators/richiede-modulo.decorator'
import { DomainException } from '../../domain/shared/domain-exception'
import {
  FirBloccatoAllInvioError,
  descriviBloccoInvio,
} from '../../domain/fir/guardia-invio-rentri'
import { TrasmettiFirPericolosoUseCase } from '../../application/rentri/trasmetti-fir-pericoloso.use-case'
import { AnnullaTrasmissioneFirUseCase } from '../../application/rentri/annulla-trasmissione-fir.use-case'
import { LeggiTrasmissioniFirUseCase } from '../../application/rentri/leggi-trasmissioni-fir.use-case'
import {
  ElencaFirPericolosiDaTrasmettereUseCase,
  FirPericolosiDaTrasmettere,
} from '../../application/rentri/elenca-fir-pericolosi-da-trasmettere.use-case'
import { TrasmissioneRentri } from '../../application/rentri/trasmissioni-rentri.port'
import { traduciErroreEnte } from './traduci-errore-ente'
import {
  ElencoTrasmissioniQueryDto,
  TrasmettiFirPericolosoDto,
} from './dto/trasmissioni-fir-rentri.dto'
import { BloccatoInContinuita } from '../../application/rentri/continuita/bloccato-in-continuita.decorator'

/**
 * `rule` delle trasmissioni che l'interfaccia deve poter distinguere come CONFLITTO (409): il messaggio e' gia'
 * scritto per l'utente; il `rule` viaggia nel corpo (`codice`).
 */
const RULE_CONFLITTO = new Set([
  'MODULO_NON_ATTIVO',
  'FIR_NON_LEGATO_RENTRI',
  'UNITA_LOCALE_MANCANTE',
  'TRASMISSIONE_NON_PERICOLOSO',
  'TRASMISSIONE_STATO_NON_AMMESSO',
  'TRASMISSIONE_SOLO_SOGGETTI_DEL_FIR',
  'TRASMISSIONE_PER_CONTO_NON_AMMESSA',
  'TRASMISSIONE_PRODUTTORE_NON_VALIDO',
  'TRASMISSIONE_GIA_PRESENTE',
  'TRASMISSIONE_IN_CORSO',
  'TRASMISSIONE_SEDE_DA_CONFERMARE',
  'TRASMISSIONE_ESTRAZIONE_RIFIUTATA',
  'TRASMISSIONE_RIFIUTATA_DALL_ENTE',
  'TRASMISSIONE_NON_CONSENTITA',
  'TRASMISSIONE_ELABORAZIONE_NON_CONCLUSA',
  'TRASMISSIONE_ESITO_ILLEGGIBILE',
  'TRASMISSIONE_NON_ANNULLABILE',
  'TRASMISSIONE_NON_TROVATA_PRESSO_ENTE',
  'XFIR_NON_DISPONIBILE',
  'XFIR_NON_TROVATO',
  'XFIR_NON_CONSENTITO',
  'XFIR_NON_VALIDO',
  'XFIR_TROPPO_GRANDE',
])

/** Vista di una trasmissione per l'interfaccia: mai l'hash dell'xFIR ne' gli id interni dell'utente. */
export interface TrasmissioneVista {
  id: string
  firId: string
  numeroFir: string
  numIscrSito: string
  numIscrSitoProduttore: string | null
  identificativoEnte: string | null
  stato: TrasmissioneRentri['stato']
  codiceEer: string | null
  sostituitaDaId: string | null
  errore: string | null
  trasmessaIl: Date | null
  annullataIl: Date | null
  creataIl: Date
  /** `true` per un tentativo `ESTRATTA` rimasto orfano da oltre 24 ore: da ritrasmettere, non «in corso». */
  interrotta: boolean
}

function vista(t: TrasmissioneRentri & { interrotta?: boolean }): TrasmissioneVista {
  return {
    id: t.id,
    firId: t.firId,
    numeroFir: t.numeroFir,
    numIscrSito: t.numIscrSito,
    numIscrSitoProduttore: t.numIscrSitoProduttore,
    identificativoEnte: t.identificativoEnte,
    stato: t.stato,
    codiceEer: t.codiceEer,
    sostituitaDaId: t.sostituitaDaId,
    errore: t.errore,
    trasmessaIl: t.trasmessaIl,
    annullataIl: t.annullataIl,
    creataIl: t.creataIl,
    interrotta: t.interrotta === true,
  }
}

export interface TrasmissioniFirVista {
  trasmissioni: TrasmissioneVista[]
  pericoloso: boolean
  puoTrasmettere: boolean
  puoTrasmetterePerConto: boolean
  inVigore: TrasmissioneVista | null
}

export interface ElencoTrasmissioniVista {
  righe: TrasmissioneVista[]
  totale: number
  pagina: number
  perPagina: number
}

/**
 * Trasmissione dei dati dei FIR con rifiuti pericolosi all'ente (FIR in viaggio, P12). Sempre un gesto dell'utente:
 * nessun job la lancia. Le rotte che chiamano l'ente richiedono il ruolo effettivo nell'azienda selezionata; le
 * letture (locali) sono ammesse anche al VIEWER.
 */
@ApiTags('RENTRI FIR Lifecycle')
@ApiBearerAuth()
@Controller('rentri')
@RichiedeModulo('rentri')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR')
export class RentriTrasmissioniController {
  constructor(
    private readonly trasmetti: TrasmettiFirPericolosoUseCase,
    private readonly annulla: AnnullaTrasmissioneFirUseCase,
    private readonly leggi: LeggiTrasmissioniFirUseCase,
    private readonly daTrasmettere: ElencaFirPericolosiDaTrasmettereUseCase,
    private readonly logger: LoggerService,
    private readonly ruoloEffettivo: RuoloEffettivoService
  ) {
    this.logger.setContext('RentriTrasmissioniController')
  }

  /** Le trasmissioni del FIR e che cosa puo' farne l'azienda. Solo dati locali: nessuna chiamata all'ente. */
  @Get('fir/:id/trasmissioni')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Trasmissioni dei dati del FIR pericoloso e azioni possibili' })
  @ApiResponse({ status: 200, description: 'Trasmissioni, puoTrasmettere, inVigore' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  async delFir(
    @Param('id', ParseUUIDPipe) firId: string,
    @TenantId() tenantId: string
  ): Promise<TrasmissioniFirVista> {
    try {
      const r = await this.leggi.perFir(firId, tenantId)
      return {
        ...r,
        trasmissioni: r.trasmissioni.map(vista),
        inVigore: r.inVigore ? vista(r.inVigore) : null,
      }
    } catch (error) {
      throw this.mappaErrore(error)
    }
  }

  /** Elenco «Trasmissioni pericolosi» dell'azienda, con filtri. Solo dati locali. */
  @Get('trasmissioni')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'Elenco delle trasmissioni dei FIR pericolosi, con filtri' })
  @ApiResponse({ status: 200, description: 'Pagina di trasmissioni, anche vuota' })
  async elenco(
    @TenantId() tenantId: string,
    @Query() query: ElencoTrasmissioniQueryDto
  ): Promise<ElencoTrasmissioniVista> {
    const pagina = await this.leggi.elenca(tenantId, {
      firId: query.firId,
      numeroFir: query.numeroFir,
      stato: query.stato,
      da: query.da ? new Date(query.da) : undefined,
      a: query.a ? new Date(query.a) : undefined,
      pagina: query.pagina,
      perPagina: query.perPagina,
    })
    return { ...pagina, righe: pagina.righe.map(vista) }
  }

  /** I FIR pericolosi accettati senza trasmissione in vigore: da qui l'utente sceglie che cosa trasmettere. */
  @Get('trasmissioni/da-trasmettere')
  @Roles('SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER')
  @ApiOperation({ summary: 'FIR pericolosi accettati di cui non sono stati trasmessi i dati' })
  @ApiResponse({ status: 200, description: 'Elenco dal piu vecchio, anche vuoto' })
  async elencoDaTrasmettere(@TenantId() tenantId: string): Promise<FirPericolosiDaTrasmettere> {
    return this.daTrasmettere.execute(tenantId)
  }

  /** «Trasmetti i dati»: estrae i dati dall'ultimo xFIR e li invia all'ente. */
  @Post('fir/:id/trasmissione')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: "Trasmette all'ente i dati del FIR con rifiuti pericolosi",
    description:
      "Estrae i dati dall'ultimo xFIR archiviato e li trasmette. Ritrasmettere (sostituisci) annulla e sostituisce la trasmissione precedente. Con numIscrSitoProduttore il primo trasportatore trasmette per conto del produttore.",
  })
  @ApiResponse({ status: 201, description: 'Dati trasmessi (sostituita se ne ha annullata una)' })
  @ApiResponse({ status: 404, description: 'FIR non trovato' })
  @ApiResponse({
    status: 409,
    description:
      'TRASMISSIONE_NON_PERICOLOSO, TRASMISSIONE_GIA_PRESENTE, TRASMISSIONE_RIFIUTATA_DALL_ENTE, ...',
  })
  async trasmettiDati(
    @Param('id', ParseUUIDPipe) firId: string,
    @TenantId() tenantId: string,
    @UserId() userId: string,
    @Req() req: any,
    @Body() dto: TrasmettiFirPericolosoDto
  ): Promise<{ trasmissione: TrasmissioneVista; sostituita: TrasmissioneVista | null }> {
    await richiediRuoloEffettivo(this.ruoloEffettivo, req.user, tenantId)
    this.logger.debug('Trasmissione dati FIR pericoloso richiesta', { firId, tenantId, userId })
    try {
      const esito = await this.trasmetti.execute({
        firId,
        tenantId,
        utenteId: userId,
        numIscrSitoProduttore: dto?.numIscrSitoProduttore,
        sostituisci: dto?.sostituisci,
        confermaSede: dto?.sedeConfermata,
      })
      return {
        trasmissione: vista(esito.trasmissione),
        sostituita: esito.sostituita ? vista(esito.sostituita) : null,
      }
    } catch (error) {
      this.logger.error('Trasmissione dati FIR pericoloso non riuscita', error as Error, {
        firId,
        tenantId,
      })
      throw this.mappaErrore(error)
    }
  }

  /** Annulla una trasmissione presso l'ente. NON e' reversibile. */
  @Delete('trasmissioni/:id')
  @BloccatoInContinuita()
  @ApiOperation({
    summary: 'Annulla una trasmissione dei dati presso l’ente (non reversibile)',
  })
  @ApiResponse({ status: 200, description: 'Trasmissione annullata' })
  @ApiResponse({ status: 403, description: 'Solo un amministratore dell’azienda annulla' })
  @ApiResponse({ status: 404, description: 'Trasmissione non trovata' })
  @ApiResponse({ status: 409, description: 'TRASMISSIONE_NON_ANNULLABILE, ...' })
  async annullaTrasmissione(
    @Param('id', ParseUUIDPipe) id: string,
    @TenantId() tenantId: string,
    @Req() req: any
  ): Promise<{ trasmissione: TrasmissioneVista; giaAnnullataPressoEnte: boolean }> {
    // Non reversibile presso l'ente: solo un amministratore (come la sostituzione delle esportazioni eREGI E6).
    const ruolo = await richiediRuoloEffettivo(
      this.ruoloEffettivo,
      req.user,
      tenantId,
      RUOLI_AMMINISTRATIVI
    )
    try {
      const esito = await this.annulla.execute({ trasmissioneId: id, tenantId, ruolo })
      return {
        trasmissione: vista(esito.trasmissione),
        giaAnnullataPressoEnte: esito.giaAnnullataPressoEnte,
      }
    } catch (error) {
      this.logger.error('Annullamento trasmissione FIR pericoloso non riuscito', error as Error, {
        trasmissioneId: id,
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
      if (rule === 'TRASMISSIONE_ANNULLAMENTO_SOLO_ADMIN') {
        return new ForbiddenException(error.metadata?.details ?? error.message)
      }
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
