import { Injectable } from '@nestjs/common'
import {
  verificaFirNonBloccato,
  verificaFirNonCartaceoContinuita,
} from '../../domain/fir/guardia-invio-rentri'
import { FIR, StatoFormulario } from '../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { DomainException } from '../../domain/shared/domain-exception'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { LoggerService } from '../../core/logger/logger.service'
import {
  EsitoFormulario,
  RENTRIApiClient,
  TrasmissioneRentriIncertaError,
} from '../../infrastructure/rentri/rentri-api.client'
import {
  ConfermaReinvio,
  conTraccia,
  eRifiutoCerto,
  esaminaTransazione,
  esigiConferma,
  invioAperto,
  quandoSiPotraDecidere,
  IdentitaInvio,
  tentativiDaRiconciliare,
  motivoRifiutoCerto,
  oraDiRiprova,
  rigaDiRiconciliazione,
} from './reinvio-da-confermare'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { GetAzioniDisponibiliUseCase } from './get-azioni-disponibili.use-case'
import {
  CompletaOperazioneConFirmaUseCase,
  DURATA_AVVIO_SESSIONE_MS,
  DURATA_MASSIMA_FASE_ENTE_MS,
  EsitoCompletamentoFirma,
} from './completa-operazione-con-firma.use-case'
import {
  DestinatarioSuccessivo,
  IDestinatariSuccessiviRepository,
} from './destinatari-successivi.port'
import {
  EventoFirRentri,
  IEventiFirRentriRepository,
  NuovoEventoFirRentri,
} from './eventi-fir-rentri.port'
import { registraEventoFirRentri, scrittoreDiRiconciliazione } from './registra-evento-fir-rentri'
import {
  ISessioniFirmaRentriRepository,
  STATI_SESSIONE_APERTA,
  SessioneFirmaGiaApertaError,
  SessioneFirmaRentri,
} from './sessioni-firma-rentri.port'
import { esitoEventoDaErroreFirma, eventoDaEsitoFirma } from './evento-da-esito-firma'
import { DatoMancantePerRentriError } from './mappatura/mappa-parti'
import {
  DestinatarioSuccessivoRisolto,
  IRisolviDestinatarioSuccessivo,
} from './mappatura/risolvi-destinatario-successivo'

/** `tipoOperazione` della sessione di firma: ciclo comune, riprendibile, un solo `authorize`. */
const TIPO_OPERAZIONE_FIRMA = 'DESTINATARIO_SUCCESSIVO'

export function tipoOperazioneNuovoDestinatario(): string {
  return TIPO_OPERAZIONE_FIRMA
}

/**
 * `tipoOperazione` della prenotazione che serializza gli INVII (come per annotazione, sosta e trasbordi): nasce
 * prima di `/azioni` e del POST e si rilascia prima di tornare.
 */
const TIPO_PRENOTAZIONE_INVIO = 'NUOVO_DESTINATARIO_INVIO'

export function tipoPrenotazioneInvioNuovoDestinatario(): string {
  return TIPO_PRENOTAZIONE_INVIO
}

/**
 * Finestra entro cui un invio senza esito puo' essere ancora in elaborazione presso l'ente: finche' non e'
 * passata, un destinatario che l'ente non mostra ancora NON si considera assente.
 */
export const FINESTRA_RICONCILIAZIONE_NUOVO_DESTINATARIO_MS = DURATA_MASSIMA_FASE_ENTE_MS

const OPERAZIONE_INVIO = 'NuovoDestinatario'
const OPERAZIONE_FIRMA = 'AcquisizioneFirmaDestinatarioSuccessivo'

export interface ComandoNuovoDestinatario {
  firId: string
  tenantId: string
  /** Il NUOVO destinatario, dal registro dell'azienda. */
  destinatarioId: string
  /** Sede del destinatario, se diversa dalla predefinita. */
  sedeId?: string
  /** La risposta alla domanda `NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE`: il `details.conferma`, com'e'. */
  reinvioConfermato?: ConfermaReinvio
  utenteId?: string
  correlationId?: string
}

export interface ComandoRiprendiInvioNuovoDestinatario {
  firId: string
  tenantId: string
  /** La prenotazione `NUOVO_DESTINATARIO_INVIO` da cui l'utente riparte. */
  sessioneId: string
  utenteId?: string
  correlationId?: string
}

export interface ComandoVerificaNuovoDestinatario {
  firId: string
  tenantId: string
  utenteId?: string
  correlationId?: string
}

export interface ComandoFirmaNuovoDestinatario {
  firId: string
  tenantId: string
  utenteId?: string
  /** Dopo una richiesta scaduta o rifiutata: nuova richiesta sul telefono, decisa dalla persona. */
  nuovaSessione?: boolean
  correlationId?: string
  attesaMassimaMs?: number
  intervalloPollingMs?: number
}

/** Esito della riconciliazione di un invio senza esito. */
export type EsitoRiconciliazioneDestinatario =
  | 'PRESENTE'
  | 'ASSENTE'
  | 'ALTRO_DESTINATARIO'
  | 'NIENTE_DA_VERIFICARE'

interface RisultatoRiconciliazione {
  esito: EsitoRiconciliazioneDestinatario
  /** Solo con `PRESENTE`: `false` se lo snapshot locale non si e' potuto salvare. */
  destinatarioLocaleCreato?: boolean
  /** Solo con `PRESENTE`: il destinatario rimasto senza esito che l'ente mostra e che si adotta. */
  adottato?: string
  /** L'invio che l'ente non mostra oltre la finestra: resta aperto, si ripete solo con conferma. */
  daConfermare?: EventoFirRentri
  /** La sua transazione e' ancora aperta presso l'ente dopo 24 ore. */
  ancoraInElaborazione?: boolean
  /** I destinatari successivi del dettaglio letto. */
  pressoEnte?: IdentitaDestinatario[]
  illeggibili?: number
}

export interface EsitoVerificaNuovoDestinatario {
  operazione: string
  esito: EsitoRiconciliazioneDestinatario
  destinatarioLocaleCreato?: boolean
  /** `true`: l'invio resta aperto e un nuovo invio chiedera' conferma. */
  richiedeConferma: boolean
}

/** Dopo l'invio la firma si chiede da {@link NuovoDestinatarioRentriUseCase.firma}: qui nessuna richiesta parte. */
export interface EsitoNuovoDestinatario {
  operazione: typeof OPERAZIONE_INVIO
  /** Stato riletto dall'ente dopo l'invio (`FirmaDestinatarioSuccessivo`); `null` se la rilettura non e' riuscita. */
  statoFormulario: StatoFormulario | null
  /**
   * `false` se l'ente ha accettato ma lo snapshot locale non si e' potuto salvare: l'operazione e' riuscita e
   * l'evento ACCETTATA lo segnala. Mai `true` prima dell'esito dell'ente.
   */
  destinatarioLocaleCreato: boolean
  /** Il destinatario che l'ente ha registrato (da firmare). */
  destinatario: { denominazione: string; codiceFiscale: string }
}

/** Il destinatario indicato, nella forma in cui lo confronta la riconciliazione. */
interface IdentitaDestinatario {
  /** Codice fiscale normalizzato, o `null` se il destinatario e' indicato col solo sito iscritto. */
  codiceFiscale: string | null
  numIscrSito: string | null
}

/**
 * Nuovo destinatario di un FIR digitale respinto o accettato parzialmente (FIR in viaggio, P8): produttore o
 * trasportatore che ha in carico il rifiuto indicano un nuovo destinatario, scelto dal registro. Ammesso solo da
 * `RespintoAccettatoParzialmente`: lo decide SEMPRE `/azioni`, mai una deduzione locale.
 *
 * **Regola chiave: nessuno snapshot locale prima dell'esito positivo dell'ente.** Il destinatario successivo NON
 * sostituisce quello di partenza (firmato all'emissione): il FIR ne conserva piu' di uno, in ordine
 * (`fir_destinatari_successivi`). Se l'ente rifiuta, o l'esito e' incerto, lo snapshot non nasce: l'incertezza
 * si chiude solo con {@link riconciliaInvioSenzaEsito}, che lo crea (una volta sola) se l'ente mostra il
 * destinatario.
 *
 * **Regole**
 * - Il CF del tenant deve essere del produttore o di un trasportatore del FIR; quale abbia in carico il rifiuto
 *   (e quindi possa indicare il nuovo destinatario) lo decide l'ente (403 / `/azioni`).
 * - Il corpo e' `DatiDestinatarioFormularioModel` costruito dal registro: dato mancante = 400, mai un valore
 *   inventato. La forma «sito iscritto» del contratto non e' usata (il registro non ha il numero di iscrizione
 *   dell'unita' locale del destinatario).
 * - La firma (`AcquisizioneFirmaDestinatarioSuccessivo`) la chiede {@link firma} SOLO se `/azioni`, interrogato per
 *   il CF dell'azienda, la propone: chi puo' firmare lo decide l'ente.
 * - Con l'ente in `FirmaDestinatarioSuccessivo` il FIR torna IN_TRANSITO (`FIR.applyRentriStato`), finche' un
 *   esito finale non lo richiude. L'accettazione del nuovo destinatario e' quella esistente
 *   (`AccettaORespingiFIRUseCase`): `/azioni` la propone da `InserimentoAccettazione`, la firma e'
 *   `FirmaAccettazioneSuccessiva`.
 *
 * **Sequenza fail-closed di {@link invia}**: precondizioni locali (destinatario dal registro) -> prenotazione
 * dell'invio -> riconciliazione di un invio precedente senza esito -> `/azioni` -> riga INVIATA -> POST (mai
 * ritentato) -> stato riletto -> snapshot locale -> storico ACCETTATA. Lo snapshot si scrive PRIMA della riga
 * ACCETTATA: se il processo muore in mezzo resta una riga INVIATA, che la riconciliazione risolve senza duplicare
 * lo snapshot (chiave = id della riga INVIATA).
 */
@Injectable()
export class NuovoDestinatarioRentriUseCase {
  constructor(
    private readonly firRepository: IFIRRepository,
    private readonly getAzioniDisponibiliUseCase: GetAzioniDisponibiliUseCase,
    private readonly rentriApiClient: RENTRIApiClient,
    private readonly completaOperazioneConFirma: CompletaOperazioneConFirmaUseCase,
    private readonly eventi: IEventiFirRentriRepository,
    private readonly logger: LoggerService,
    private readonly sessioni: ISessioniFirmaRentriRepository,
    private readonly moduli: ModuliAttiviService,
    private readonly prisma: PrismaService,
    private readonly risolvi: IRisolviDestinatarioSuccessivo,
    private readonly destinatari: IDestinatariSuccessiviRepository
  ) {
    this.logger.setContext('NuovoDestinatarioRentriUseCase')
  }

  async invia(comando: ComandoNuovoDestinatario): Promise<EsitoNuovoDestinatario> {
    const { firId, tenantId, utenteId, correlationId } = comando

    // --- 1. Precondizioni locali, PRIMA di qualunque rete ---
    const fir = await this.leggiFirLegato(firId, tenantId)
    await this.verificaModulo(tenantId)
    const cfTenant = await this.identificativiTenant(tenantId)
    this.verificaTenantNelFir(fir, cfTenant)
    const scelto = await this.risolviDestinatario(comando)
    this.verificaNuovoDestinatario(scelto)

    // --- 2. Prenotazione locale: PRIMA di /azioni e del POST (v. SostaTecnicaRentriUseCase) ---
    const prenotazione = await this.prenotaInvio(tenantId, firId, utenteId)
    let esito: { statoDopo: StatoFormulario | null; destinatarioLocaleCreato: boolean }
    try {
      const riconciliazione = await this.riconciliaInvioSenzaEsito(
        fir,
        tenantId,
        correlationId,
        scelto.corpo
      )
      esito = await this.scrivi(fir, scelto, comando, riconciliazione)
    } finally {
      await this.rilascia(prenotazione)
    }

    return {
      operazione: OPERAZIONE_INVIO,
      statoFormulario: esito.statoDopo,
      destinatarioLocaleCreato: esito.destinatarioLocaleCreato,
      destinatario: { denominazione: scelto.denominazione, codiceFiscale: scelto.codiceFiscale },
    }
  }

  /** Passi `/azioni`, riga INVIATA, POST, stato riletto, snapshot locale, storico: tutti sotto prenotazione. */
  private async scrivi(
    fir: FIR,
    scelto: DestinatarioSuccessivoRisolto,
    comando: ComandoNuovoDestinatario,
    riconciliazione: RisultatoRiconciliazione
  ): Promise<{ statoDopo: StatoFormulario | null; destinatarioLocaleCreato: boolean }> {
    const { firId, tenantId, utenteId, correlationId } = comando
    const numeroFir = fir.rentriNumeroFir as string
    const corpo = scelto.corpo as unknown as Record<string, unknown>
    // Riletto dopo la riconciliazione e prima di /azioni: se da qui al POST qualcun altro invia, il
    // compare-and-set di `registraInvio` ferma questa richiesta.
    const storico = await this.eventi.elenca(tenantId, firId)
    const ultimo = storico.find(e => e.operazione === OPERAZIONE_INVIO)

    const { azioni } = await this.getAzioniDisponibiliUseCase.execute(
      firId,
      tenantId,
      correlationId
    )
    const proposte = new Set(azioni.map(a => a.operazione))
    if (proposte.has(OPERAZIONE_FIRMA)) {
      if (await this.destinatarioInSospeso(tenantId, firId)) {
        throw DomainException.businessRuleViolation(
          'NUOVO_DESTINATARIO_DA_FIRMARE',
          'Su questo formulario c’è già un nuovo destinatario indicato dalla tua azienda, in attesa di firma: ' +
            'non se ne può indicare un altro. Annullalo prima, se è sbagliato.'
        )
      }
      throw DomainException.businessRuleViolation(
        'NUOVO_DESTINATARIO_DI_ALTRO_SOGGETTO',
        'Su questo formulario c’è un nuovo destinatario in attesa di firma che non risulta indicato dalla tua ' +
          'azienda: non si può indicarne un altro da qui.'
      )
    }
    if (riconciliazione.adottato !== undefined) {
      throw DomainException.businessRuleViolation(
        'NUOVO_DESTINATARIO_GIA_REGISTRATO',
        `Risulta già registrato presso l'ente il nuovo destinatario «${riconciliazione.adottato}» inviato in ` +
          'precedenza: non è stato inviato di nuovo. Controlla lo storico del formulario.'
      )
    }
    if (!proposte.has(OPERAZIONE_INVIO)) {
      throw DomainException.businessRuleViolation(
        'OPERAZIONE_NON_DISPONIBILE',
        "L'ente non consente ora di indicare un nuovo destinatario su questo formulario: nessuna operazione è stata inviata."
      )
    }

    // Riga INVIATA PRIMA del POST, e NON best effort: se non si puo' scrivere, il POST non parte. Il suo id e' la
    // chiave di idempotenza dello snapshot.
    const confermato = this.verificaConferma(comando, scelto.corpo, storico, riconciliazione)
    const inviata = await this.eventi.registraInvio(
      {
        tenantId,
        firId,
        operazione: OPERAZIONE_INVIO,
        payload: corpo,
        transazioneId: null,
        esito: 'INVIATA',
        dettaglioEnte: conTraccia(confermato, "in invio all'ente"),
        statoFormularioDopo: null,
        utenteId: utenteId ?? null,
      },
      ultimo?.id ?? null
    )
    if (!inviata) {
      throw DomainException.businessRuleViolation(
        'SESSIONE_FIRMA_IN_CORSO',
        'Un altro invio del nuovo destinatario è partito nel frattempo: nessuna operazione è stata inviata, attendi qualche secondo e controlla lo storico.'
      )
    }
    let esito: EsitoFormulario
    try {
      esito = await this.rentriApiClient.inviaNuovoDestinatario(tenantId, numeroFir, corpo)
    } catch (errore) {
      if (eRifiutoCerto(errore)) {
        const { nonPartita, motivo, registrato } = motivoRifiutoCerto(errore)
        await this.registraEvento({
          tenantId,
          firId,
          operazione: OPERAZIONE_INVIO,
          payload: corpo,
          transazioneId: null,
          esito: 'RIFIUTATA',
          dettaglioEnte: conTraccia(confermato, registrato),
          statoFormularioDopo: null,
          utenteId: utenteId ?? null,
        })
        if (!nonPartita) throw this.rifiutato(numeroFir, motivo)
        if (errore instanceof DomainException) throw errore
        throw DomainException.businessRuleViolation(
          'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO',
          `Il nuovo destinatario del formulario ${numeroFir}: ${motivo}`
        )
      }
      // Rete, timeout o resilienza esaurita: non si sa se l'ente abbia registrato. Nessuno snapshot; se la
      // transazione e' nota la si conserva (la riconciliazione ne interroga lo stato).
      await this.registraEvento({
        tenantId,
        firId,
        operazione: OPERAZIONE_INVIO,
        payload: corpo,
        transazioneId:
          errore instanceof TrasmissioneRentriIncertaError ? (errore.transazioneId ?? null) : null,
        esito: 'INCERTA',
        dettaglioEnte: conTraccia(
          confermato,
          errore instanceof Error ? errore.message : String(errore)
        ),
        statoFormularioDopo: null,
        utenteId: utenteId ?? null,
      })
      this.logger.warn('Esito del nuovo destinatario RENTRI incerto: nessuno snapshot locale', {
        firId,
        tenantId,
        numeroFir,
        causa: errore instanceof Error ? errore.message : String(errore),
        correlationId,
      })
      throw DomainException.businessRuleViolation(
        'NUOVO_DESTINATARIO_ESITO_INCERTO',
        'Non sappiamo se l’ente ha registrato il nuovo destinatario (nessuna risposta o esito non arrivato). ' +
          'WasteFlow non lo ha aggiunto al formulario e non lo reinvia da solo: attendi qualche minuto, poi ' +
          'usa «Verifica con l’ente» nel dettaglio del formulario.'
      )
    }

    if (esito.errore) {
      await this.registraEvento({
        tenantId,
        firId,
        operazione: OPERAZIONE_INVIO,
        payload: corpo,
        transazioneId: esito.transazioneId ?? null,
        esito: 'RIFIUTATA',
        dettaglioEnte: conTraccia(confermato, JSON.stringify(esito.validazione)),
        statoFormularioDopo: null,
        utenteId: utenteId ?? null,
      })
      throw this.rifiutato(
        numeroFir,
        `Dettaglio della validazione RENTRI: ${JSON.stringify(esito.validazione)}`
      )
    }

    // --- Esito positivo dell'ente: SOLO ORA la copia locale ---
    const { creato, dettaglio } = await this.salvaSnapshot(
      fir,
      tenantId,
      scelto,
      inviata.id,
      correlationId
    )
    // Lo stato si rilegge e si applica DOPO lo snapshot: con l'ente in `FirmaDestinatarioSuccessivo` il FIR
    // torna IN_TRANSITO (il respingimento non e' piu' un esito finale).
    const statoDopo = await this.rileggiStatoEApplica(fir, tenantId, numeroFir, correlationId)
    await this.registraEvento({
      tenantId,
      firId,
      operazione: OPERAZIONE_INVIO,
      payload: corpo,
      transazioneId: esito.transazioneId ?? null,
      esito: 'ACCETTATA',
      dettaglioEnte: dettaglio,
      statoFormularioDopo: statoDopo,
      utenteId: utenteId ?? null,
    })
    this.logger.info('Nuovo destinatario inviato a RENTRI', {
      firId,
      tenantId,
      numeroFir,
      utenteId,
      statoFormularioDopo: statoDopo,
      destinatarioLocaleCreato: creato,
      correlationId,
    })
    return { statoDopo, destinatarioLocaleCreato: creato }
  }

  /** Destinatari successivi del FIR (sola lettura, nessuna chiamata all'ente), dal primo. */
  async elenca(firId: string, tenantId: string): Promise<DestinatarioSuccessivo[]> {
    const fir = await this.firRepository.findById(firId)
    if (!fir) {
      throw DomainException.notFound('FIR', firId)
    }
    if (fir.tenantId !== tenantId) {
      throw new DomainException('Unauthorized access to FIR', 'UNAUTHORIZED')
    }
    return this.destinatari.elenca(tenantId, firId)
  }

  /**
   * «Verifica con l'ente»: azione esplicita dell'utente per chiudere un invio rimasto senza esito (`INVIATA` o
   * `INCERTA`). Esegue SOLO la riconciliazione, sotto prenotazione: nessun `/azioni`, nessun POST, nessuna
   * authorize. Esiti: `PRESENTE` (l'ente ha il destinatario: ACCETTATA riconciliata e snapshot locale),
   * `ASSENTE` (finestra passata e nulla presso l'ente: l'invio resta aperto, si ripete solo con conferma;
   * `RIFIUTATA` solo se la transazione e' conclusa con errore), `NIENTE_DA_VERIFICARE`; ancora in
   * elaborazione = 409 `NUOVO_DESTINATARIO_IN_VERIFICA`.
   */
  async verifica(
    comando: ComandoVerificaNuovoDestinatario
  ): Promise<EsitoVerificaNuovoDestinatario> {
    const { firId, tenantId, utenteId, correlationId } = comando
    const fir = await this.leggiFirLegato(firId, tenantId)
    await this.verificaModulo(tenantId)
    const { esito, destinatarioLocaleCreato, daConfermare } =
      await this.riconciliaSottoPrenotazione(fir, tenantId, utenteId, correlationId)
    return {
      operazione: OPERAZIONE_INVIO,
      esito,
      ...(destinatarioLocaleCreato !== undefined && { destinatarioLocaleCreato }),
      richiedeConferma: daConfermare !== undefined,
    }
  }

  /**
   * Firma del nuovo destinatario: si chiede (ciclo comune: una sola richiesta sul telefono, sessione
   * riprendibile) solo se `/azioni`, interrogato per il CF dell'azienda, propone
   * `AcquisizioneFirmaDestinatarioSuccessivo`: chi puo' firmare i dati lo decide l'ente (il trasportatore che ha
   * in carico il rifiuto), non una deduzione locale. Senza, 409 `FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE` e
   * nessuna authorize.
   */
  async firma(comando: ComandoFirmaNuovoDestinatario): Promise<EsitoCompletamentoFirma> {
    const { firId, tenantId, utenteId, correlationId } = comando

    const fir = await this.leggiFirLegato(firId, tenantId)
    await this.verificaModulo(tenantId)

    // Un invio in corso in un altro processo (prenotazione viva) ha la precedenza.
    const aperta = await this.sessioni.trovaAperta(tenantId, firId)
    if (
      aperta?.tipoOperazione === TIPO_PRENOTAZIONE_INVIO &&
      aperta.scadenza.getTime() > Date.now()
    ) {
      throw DomainException.businessRuleViolation(
        'SESSIONE_FIRMA_IN_CORSO',
        'Un nuovo destinatario è in invio all’ente su questo formulario: attendi qualche secondo e riprova la firma.'
      )
    }

    await this.riconciliaSottoPrenotazione(fir, tenantId, utenteId, correlationId)

    const { azioni } = await this.getAzioniDisponibiliUseCase.execute(
      firId,
      tenantId,
      correlationId
    )
    if (!azioni.some(a => a.operazione === OPERAZIONE_FIRMA)) {
      throw DomainException.businessRuleViolation(
        'FIRMA_DESTINATARIO_SUCCESSIVO_NON_DISPONIBILE',
        "L'ente non chiede ora a questa azienda la firma di un nuovo destinatario su questo formulario: non c'è nulla da firmare. Nessuna firma è stata richiesta."
      )
    }

    let firma: EsitoCompletamentoFirma
    try {
      firma = await this.completaOperazioneConFirma.execute({
        firId,
        tenantId,
        tipoOperazione: TIPO_OPERAZIONE_FIRMA,
        utenteId,
        nuovaSessione: comando.nuovaSessione,
        correlationId,
        attesaMassimaMs: comando.attesaMassimaMs,
        intervalloPollingMs: comando.intervalloPollingMs,
      })
    } catch (errore) {
      const esito = esitoEventoDaErroreFirma(errore)
      if (esito) {
        await this.registraEvento({
          tenantId,
          firId,
          operazione: OPERAZIONE_FIRMA,
          payload: null,
          transazioneId: null,
          esito,
          dettaglioEnte: errore instanceof Error ? errore.message : String(errore),
          statoFormularioDopo: null,
          utenteId: utenteId ?? null,
        })
      }
      throw errore
    }

    await this.registraEvento({
      tenantId,
      firId,
      operazione: OPERAZIONE_FIRMA,
      payload: null,
      transazioneId: null,
      ...eventoDaEsitoFirma(firma),
      utenteId: utenteId ?? null,
    })
    this.logger.info('Firma del nuovo destinatario RENTRI', {
      firId,
      tenantId,
      esito: firma.esito,
      utenteId,
      correlationId,
    })
    return firma
  }

  /**
   * Ripresa di una prenotazione `NUOVO_DESTINATARIO_INVIO`: MAI una firma da riprendere con il ciclo comune.
   * Viva = invio in corso (409); appesa (processo morto) si chiude e si passa da {@link firma}, che riconcilia
   * l'invio con l'ente prima di qualunque authorize.
   */
  async riprendiInvio(
    comando: ComandoRiprendiInvioNuovoDestinatario
  ): Promise<EsitoCompletamentoFirma> {
    const { firId, tenantId, sessioneId, utenteId, correlationId } = comando
    await this.leggiFirLegato(firId, tenantId)

    const prenotazione = await this.sessioni.trovaPerId(tenantId, sessioneId)
    if (
      !prenotazione ||
      prenotazione.firId !== firId ||
      prenotazione.tipoOperazione !== TIPO_PRENOTAZIONE_INVIO
    ) {
      throw DomainException.notFound('Prenotazione dell’invio del nuovo destinatario', sessioneId)
    }
    if (STATI_SESSIONE_APERTA.includes(prenotazione.stato)) {
      if (prenotazione.scadenza.getTime() > Date.now()) {
        throw DomainException.businessRuleViolation(
          'SESSIONE_FIRMA_IN_CORSO',
          'Il nuovo destinatario è ancora in invio all’ente: attendi qualche secondo e controlla lo storico.'
        )
      }
      await this.sessioni.chiudi(
        tenantId,
        prenotazione.id,
        'ANNULLATA',
        'Invio del nuovo destinatario interrotto: ripreso con riconciliazione'
      )
    }
    return this.firma({ firId, tenantId, utenteId, correlationId })
  }

  /**
   * Riconciliazione fuori da {@link invia}: se c'e' un invio senza esito la si esegue SOTTO prenotazione, come
   * l'invio, cosi' non si sovrappone a un invio, a un'altra firma o a un'altra verifica dello stesso FIR. Senza
   * invii in sospeso non si prenota nulla (una sessione di firma da riprendere non deve essere bloccata).
   */
  private async riconciliaSottoPrenotazione(
    fir: FIR,
    tenantId: string,
    utenteId: string | undefined,
    correlationId?: string
  ): Promise<RisultatoRiconciliazione> {
    const storico = await this.eventi.elenca(tenantId, fir.id)
    const { soggetto, altri } = this.daRiconciliare(storico)
    if (!soggetto && altri.length === 0) return { esito: 'NIENTE_DA_VERIFICARE' }
    const prenotazione = await this.prenotaInvio(tenantId, fir.id, utenteId)
    try {
      return await this.riconciliaInvioSenzaEsito(fir, tenantId, correlationId)
    } finally {
      await this.rilascia(prenotazione)
    }
  }

  /** Il nostro invio rimasto senza esito (storico dal piu' recente). */
  private invioSenzaEsito(storico: EventoFirRentri[]): EventoFirRentri | null {
    return invioAperto(storico, OPERAZIONE_INVIO)
  }

  /**
   * Risolve un invio senza esito: transazione (se nota), poi `dati_destinazioni_successive` del dettaglio. E' il
   * nostro destinatario se fra le voci in piu' rispetto a quelle registrate da WasteFlow (non annullate) ce n'e'
   * una con lo stesso identificativo (codice fiscale o sito iscritto), anche non ultima: `ACCETTATA`
   * «riconciliata» e SOLO ORA lo snapshot (idempotente), con lo stato letto applicato al FIR. Assente entro la
   * finestra: 409 `NUOVO_DESTINATARIO_IN_VERIFICA`. Assente oltre: nessuna scrittura, l'invio resta aperto. Un
   * errore di lettura si propaga.
   */
  private async riconciliaInvioSenzaEsito(
    fir: FIR,
    tenantId: string,
    correlationId?: string,
    corpo?: unknown
  ): Promise<RisultatoRiconciliazione> {
    const storico = await this.eventi.elenca(tenantId, fir.id)
    const { soggetto, altri } = this.daRiconciliare(storico, corpo)
    if (!soggetto && altri.length === 0) return { esito: 'NIENTE_DA_VERIFICARE' }

    let completataSenzaErrore = false
    const scrivi = scrittoreDiRiconciliazione(
      this.eventi,
      this.logger,
      storico,
      OPERAZIONE_INVIO,
      () =>
        this.inVerifica(
          'Nel frattempo un altro invio ha cambiato la situazione: riprova fra qualche minuto.'
        )
    )
    const esame = await esaminaTransazione(
      storico,
      soggetto,
      async id => {
        const transazione = await this.rentriApiClient.leggiStatoTransazione(tenantId, id)
        completataSenzaErrore = transazione.stato === 'COMPLETATA' && !transazione.esito.errore
        return transazione
      },
      scrivi
    )
    if (esame && 'inElaborazione' in esame) {
      throw this.inVerifica(
        "L'ultimo nuovo destinatario inviato è ancora in elaborazione presso l'ente: riprova fra qualche minuto." +
          quandoSiPotraDecidere(esame.inElaborazione)
      )
    }
    // Transazione conclusa con errore e nessun tentativo precedente: l'ente non ha il destinatario.
    if (!esame && altri.length === 0) return { esito: 'ASSENTE' }

    const dettaglio = await this.rentriApiClient.leggiFormulario(
      tenantId,
      fir.rentriNumeroFir as string
    )
    const dellEnte = destinatariDelDettaglio(dettaglio.dati_destinazioni_successive)
    const tutti = await this.destinatari.elenca(tenantId, fir.id)
    const registrati = tutti.filter(d => !d.annullato)
    const ultimo = dellEnte[dellEnte.length - 1] ?? null
    const corrisponde = (pendente: EventoFirRentri) => (voce: IdentitaDestinatario) => {
      const inviato = identitaDaCorpo(pendente.payload)
      return inviato !== null && stessaIdentita(voce, inviato)
    }
    // Il processo e' morto DOPO lo snapshot e PRIMA della riga ACCETTATA: la copia locale di QUESTO invio c'e' gia'
    // (chiave = id della riga INVIATA), quindi l'ente lo ha accettato. Senza questo ramo il conteggio qui sotto
    // lo scambierebbe per un destinatario vecchio.
    const giaRegistrato = (pendente: EventoFirRentri) =>
      tutti.some(d => d.eventoInvioId === pendente.id)
    if (esame) {
      const { pendente } = esame
      const nostro = corrisponde(pendente)
      const presente =
        giaRegistrato(pendente) ||
        // Fra le voci in piu' di quelle registrate qui (un destinatario ripetuto non va scambiato per il nostro).
        dellEnte.slice(registrati.length).some(nostro) ||
        // Transazione conclusa senza errore: basta il contenuto dell'ultima voce.
        (completataSenzaErrore && ultimo !== null && nostro(ultimo))
      if (presente) {
        return this.adotta(fir, tenantId, pendente, scrivi, correlationId)
      }
    }
    // I tentativi sostituiti: l'ente puo' averli messi prima di quelli registrati qui, quindi si tolgono dalle
    // sue voci quelle gia' registrate (per identificativo) invece di contarle.
    const nonRegistrate = vociNonRegistrate(dellEnte, registrati)
    for (const pendente of altri) {
      if (giaRegistrato(pendente) || nonRegistrate.some(corrisponde(pendente))) {
        return this.adotta(fir, tenantId, pendente, scrivi, correlationId)
      }
    }
    if (!esame) return { esito: soggetto ? 'ASSENTE' : 'NIENTE_DA_VERIFICARE' }

    const { pendente, ancoraInElaborazione } = esame
    if (
      Date.now() - pendente.createdAt.getTime() <
      FINESTRA_RICONCILIAZIONE_NUOVO_DESTINATARIO_MS
    ) {
      throw this.inVerifica(
        "L'ultimo nuovo destinatario inviato è ancora senza esito e l'ente non lo mostra: potrebbe essere " +
          `ancora in elaborazione. Riprova dalle ${oraDiRiprova(pendente.createdAt, FINESTRA_RICONCILIAZIONE_NUOVO_DESTINATARIO_MS)}.`
      )
    }
    return {
      esito: dellEnte.length > registrati.length ? 'ALTRO_DESTINATARIO' : 'ASSENTE',
      daConfermare: pendente,
      ancoraInElaborazione,
      pressoEnte: dellEnte,
      illeggibili: dellEnte.filter(v => v.codiceFiscale === null && v.numIscrSito === null).length,
    }
  }

  /** Il tentativo su cui valgono finestra e domanda, e gli altri ancora senza esito. */
  private daRiconciliare(storico: EventoFirRentri[], corpo?: unknown) {
    return tentativiDaRiconciliare(
      storico,
      OPERAZIONE_INVIO,
      identitaInvio,
      this.invioSenzaEsito(storico),
      corpo === undefined ? null : identitaInvio(corpo)
    )
  }

  /** L'ente ha il destinatario di quel tentativo: snapshot, stato riletto, riga `ACCETTATA` «riconciliata». */
  private async adotta(
    fir: FIR,
    tenantId: string,
    pendente: EventoFirRentri,
    scrivi: (riga: NuovoEventoFirRentri) => Promise<void>,
    correlationId?: string
  ): Promise<RisultatoRiconciliazione> {
    // Esito positivo dell'ente (accertato): lo snapshot nasce ora, una volta sola.
    const { creato, dettaglio: nota } = await this.salvaSnapshotDaPayload(
      fir,
      tenantId,
      pendente,
      correlationId
    )
    // Lo stato si rilegge con `/stato` (la lettura che il contratto garantisce), non dal dettaglio.
    const statoDopo = await this.rileggiStatoEApplica(
      fir,
      tenantId,
      fir.rentriNumeroFir as string,
      correlationId
    )
    await scrivi(
      rigaDiRiconciliazione(
        pendente,
        'ACCETTATA',
        'riconciliata: nuovo destinatario trovato nel dettaglio del formulario con lo stesso identificativo' +
          (nota ? `; ${nota}` : ''),
        statoDopo
      )
    )
    this.logger.info(
      'Invio di nuovo destinatario senza esito riconciliato: presente presso l’ente',
      {
        firId: fir.id,
        tenantId,
        eventoId: pendente.id,
        destinatarioLocaleCreato: creato,
        correlationId,
      }
    )
    const corpo = pendente.payload as { denominazione?: unknown; codice_fiscale?: unknown } | null
    return {
      esito: 'PRESENTE',
      destinatarioLocaleCreato: creato,
      adottato: String(corpo?.denominazione ?? corpo?.codice_fiscale ?? 'indicato'),
    }
  }

  /** Il tentativo che questo invio sostituisce con conferma, o `null`; senza conferma valida solleva la domanda. */
  private verificaConferma(
    comando: ComandoNuovoDestinatario,
    richiesta: unknown,
    storico: EventoFirRentri[],
    { daConfermare, ancoraInElaborazione, pressoEnte = [], illeggibili }: RisultatoRiconciliazione
  ): string | null {
    if (this.daRiconciliare(storico, richiesta).soggetto?.id !== daConfermare?.id) {
      throw this.inVerifica(
        'Nel frattempo un altro invio del nuovo destinatario ha cambiato la situazione: riprova fra qualche minuto.'
      )
    }
    if (!daConfermare) return null
    const corpo = daConfermare.payload as { denominazione?: unknown } | null
    const tentativo = esigiConferma({
      storico,
      rule: 'NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE',
      cosa:
        typeof corpo?.denominazione === 'string'
          ? `il nuovo destinatario «${corpo.denominazione}»`
          : 'un nuovo destinatario',
      oraPressoEnte:
        pressoEnte.length === 0
          ? "ora l'ente non mostra nessun destinatario successivo."
          : "ora l'ente non lo mostra fra i destinatari successivi.",
      ancoraInElaborazione,
      tentativo: daConfermare,
      voci: pressoEnte.map((v, i) => `${i}:${v.codiceFiscale ?? ''}:${v.numIscrSito ?? ''}`),
      conferma: comando.reinvioConfermato,
      illeggibili,
    })
    this.logger.info('Nuovo invio di destinatario confermato dopo un invio senza esito', {
      firId: comando.firId,
      tenantId: comando.tenantId,
      utenteId: comando.utenteId,
      tentativo,
    })
    return tentativo
  }

  /**
   * Scrive lo snapshot del destinatario successivo. Mai un errore verso l'utente: l'ente ha gia' accettato. Se la
   * scrittura fallisce lo dice la nota (che finisce nella riga ACCETTATA) e `creato` e' `false`.
   */
  private async salvaSnapshot(
    fir: FIR,
    tenantId: string,
    scelto: DestinatarioSuccessivoRisolto,
    eventoInvioId: string,
    correlationId?: string
  ): Promise<{ creato: boolean; dettaglio: string | null }> {
    try {
      const esito = await this.destinatari.aggiungi(tenantId, fir.id, {
        destinatarioId: scelto.destinatarioId,
        sedeId: scelto.sedeId,
        denominazione: scelto.denominazione.slice(0, 255),
        codiceFiscale: scelto.codiceFiscale.slice(0, 20),
        numIscrSito: null,
        indirizzo: scelto.indirizzo,
        corpo: scelto.corpo as unknown as Record<string, unknown>,
        eventoInvioId,
      })
      return { creato: true, dettaglio: esito.creato ? null : 'destinatario locale già presente' }
    } catch (errore) {
      this.logger.error(
        'Nuovo destinatario accettato dall’ente ma snapshot locale non salvato',
        errore instanceof Error ? errore : new Error(String(errore)),
        { firId: fir.id, tenantId, correlationId }
      )
      return {
        creato: false,
        dettaglio:
          'nuovo destinatario accettato dall’ente ma copia locale non salvata: il formulario presso l’ente è ' +
          'corretto, la copia locale va completata',
      }
    }
  }

  /** Come {@link salvaSnapshot}, ma dal payload dello storico (la riconciliazione non ha piu' il registro in mano). */
  private async salvaSnapshotDaPayload(
    fir: FIR,
    tenantId: string,
    pendente: EventoFirRentri,
    correlationId?: string
  ): Promise<{ creato: boolean; dettaglio: string | null }> {
    const corpo = pendente.payload as Record<string, any>
    const codiceFiscale =
      typeof corpo?.codice_fiscale === 'string'
        ? normalizzaCodiceFiscaleSoggetto(corpo.codice_fiscale)
        : null
    try {
      const esito = await this.destinatari.aggiungi(tenantId, fir.id, {
        destinatarioId: null,
        sedeId: null,
        denominazione: String(
          corpo?.denominazione ?? codiceFiscale ?? corpo?.num_iscr_sito ?? ''
        ).slice(0, 255),
        codiceFiscale: codiceFiscale?.slice(0, 20) ?? null,
        numIscrSito: typeof corpo?.num_iscr_sito === 'string' ? corpo.num_iscr_sito : null,
        indirizzo: null,
        corpo,
        eventoInvioId: pendente.id,
      })
      return { creato: true, dettaglio: esito.creato ? null : 'destinatario locale già presente' }
    } catch (errore) {
      this.logger.error(
        'Nuovo destinatario accettato dall’ente ma snapshot locale non salvato',
        errore instanceof Error ? errore : new Error(String(errore)),
        { firId: fir.id, tenantId, correlationId }
      )
      return {
        creato: false,
        dettaglio:
          'nuovo destinatario accettato dall’ente ma copia locale non salvata: il formulario presso l’ente è ' +
          'corretto, la copia locale va completata',
      }
    }
  }

  /** Il destinatario dal registro: un dato mancante e' 400, mai un valore inventato. */
  private async risolviDestinatario(
    comando: ComandoNuovoDestinatario
  ): Promise<DestinatarioSuccessivoRisolto> {
    try {
      return await this.risolvi.risolvi(comando.tenantId, comando.destinatarioId, comando.sedeId)
    } catch (errore) {
      if (errore instanceof DatoMancantePerRentriError) {
        throw this.nonValido(errore.message)
      }
      throw errore
    }
  }

  /** Il destinatario scelto deve avere un identificativo fiscale da inviare all'ente. */
  private verificaNuovoDestinatario(scelto: DestinatarioSuccessivoRisolto): void {
    if (normalizzaCodiceFiscaleSoggetto(scelto.codiceFiscale).length === 0) {
      throw this.nonValido('Il destinatario scelto non ha un codice fiscale o una partita IVA.')
    }
  }

  private async leggiFirLegato(firId: string, tenantId: string): Promise<FIR> {
    const fir = await this.firRepository.findById(firId)
    if (!fir) {
      throw DomainException.notFound('FIR', firId)
    }
    if (fir.tenantId !== tenantId) {
      throw new DomainException('Unauthorized access to FIR', 'UNAUTHORIZED')
    }
    // Fase 3 (D4): FIR importato = nessuna scrittura verso RENTRI prima della riconciliazione.
    verificaFirNonBloccato(fir)
    verificaFirNonCartaceoContinuita(fir)
    if (!fir.rentriNumeroFir) {
      throw DomainException.businessRuleViolation(
        'FIR_NON_LEGATO_RENTRI',
        "Questo FIR non è ancora legato a un formulario RENTRI: non c'è nessun formulario a cui indicare un nuovo destinatario."
      )
    }
    return fir
  }

  /** Come le rotte (`@RichiedeModulo('rentri')`): senza il modulo nessuna scrittura sull'ente. */
  private async verificaModulo(tenantId: string): Promise<void> {
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: il nuovo destinatario non può essere inviato."
      )
    }
  }

  /** Identificativi fiscali del tenant, normalizzati (codice fiscale E partita IVA, come per gli altri pezzi). */
  private async identificativiTenant(tenantId: string): Promise<string[]> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { codiceFiscale: true, partitaIva: true },
    })
    const ids = [tenant?.codiceFiscale, tenant?.partitaIva]
      .filter((v): v is string => !!v)
      .map(normalizzaCodiceFiscaleSoggetto)
    if (ids.length === 0) {
      throw DomainException.businessRuleViolation(
        'CF_TENANT_MANCANTE',
        "Codice fiscale dell'azienda non configurato: impossibile gestire il nuovo destinatario. " +
          'Configuralo nei dati anagrafici del tenant.'
      )
    }
    return [...new Set(ids)]
  }

  /**
   * Il CF o la P.IVA del tenant deve essere del produttore o di un trasportatore del FIR (principale o
   * aggiuntivo), altrimenti 409. Contratto (`/destinatario`): lo indica il produttore o il trasportatore che ha in
   * carico il rifiuto; quale dei due lo decide l'ente.
   */
  private verificaTenantNelFir(fir: FIR, identificativi: string[]): void {
    const soggetti = [fir.produttore, fir.trasportatore, ...fir.trasportatoriAggiuntivi]
    const presente = soggetti.some(
      s =>
        s &&
        [s.codiceFiscale, s.partitaIva].some(
          valore => valore && identificativi.includes(normalizzaCodiceFiscaleSoggetto(valore))
        )
    )
    if (!presente) {
      throw DomainException.businessRuleViolation(
        'NUOVO_DESTINATARIO_SOGGETTO_NON_NEL_FIR',
        `Il codice fiscale della tua azienda (${identificativi[0]}) non compare fra produttore e trasportatori di ` +
          'questo formulario: il nuovo destinatario lo può indicare solo il produttore o il trasportatore che ha in ' +
          'carico il rifiuto.'
      )
    }
  }

  /**
   * L'ultimo nuovo destinatario NOSTRO accettato dall'ente e non azzerato: dallo storico locale. `null` se
   * l'ultimo accettato e' stato firmato o azzerato da un reset/rollback.
   */
  private async destinatarioInSospeso(
    tenantId: string,
    firId: string
  ): Promise<EventoFirRentri | null> {
    const storico = await this.eventi.elenca(tenantId, firId) // dal piu' recente
    for (const e of storico) {
      if (e.operazione === OPERAZIONE_FIRMA && e.esito === 'ACCETTATA') return null
      if ((e.operazione === 'Reset' || e.operazione === 'RollbackFirma') && e.esito === 'ACCETTATA')
        return null
      if (e.operazione === OPERAZIONE_INVIO && e.esito === 'ACCETTATA') return e
    }
    return null
  }

  /** Prenota la riga di sessione che serializza gli invii (v. {@link TIPO_PRENOTAZIONE_INVIO}). */
  private async prenotaInvio(
    tenantId: string,
    firId: string,
    utenteId?: string
  ): Promise<SessioneFirmaRentri> {
    const aperta = await this.sessioni.trovaAperta(tenantId, firId)
    if (aperta) {
      const morta = aperta.stato !== 'IN_ATTESA' && aperta.scadenza.getTime() <= Date.now()
      if (!morta) {
        throw DomainException.businessRuleViolation(
          'SESSIONE_FIRMA_IN_CORSO',
          "C'è una richiesta di firma in attesa, o un altro invio in corso, su questo formulario: " +
            'confermala sul telefono, annullala o attendi qualche secondo prima di indicare un nuovo destinatario.'
        )
      }
      await this.sessioni.chiudi(
        tenantId,
        aperta.id,
        'ANNULLATA',
        "Sessione rimasta a meta': scaduta senza completarsi"
      )
    }
    try {
      return await this.sessioni.prenota({
        tenantId,
        firId,
        tipoOperazione: TIPO_PRENOTAZIONE_INVIO,
        scadenza: new Date(Date.now() + DURATA_AVVIO_SESSIONE_MS),
        utenteId: utenteId ?? null,
      })
    } catch (errore) {
      if (errore instanceof SessioneFirmaGiaApertaError) {
        throw DomainException.businessRuleViolation(
          'SESSIONE_FIRMA_IN_CORSO',
          'Un altro nuovo destinatario su questo formulario è appena partito: attendi qualche secondo e controlla lo storico.'
        )
      }
      throw errore
    }
  }

  /** Rilascia la prenotazione: non deve mai bloccare il FIR ne' mascherare l'esito dell'invio. */
  private async rilascia(prenotazione: SessioneFirmaRentri): Promise<void> {
    try {
      await this.sessioni.chiudi(
        prenotazione.tenantId,
        prenotazione.id,
        'ANNULLATA',
        'invio nuovo destinatario concluso'
      )
    } catch (errore) {
      this.logger.warn('Rilascio della prenotazione del nuovo destinatario non riuscito', {
        sessioneId: prenotazione.id,
        causa: errore instanceof Error ? errore.message : String(errore),
      })
    }
  }

  private nonValido(messaggio: string): DomainException {
    return DomainException.businessRuleViolation('NUOVO_DESTINATARIO_NON_VALIDO', messaggio)
  }

  private inVerifica(motivo: string): DomainException {
    return DomainException.businessRuleViolation(
      'NUOVO_DESTINATARIO_IN_VERIFICA',
      `${motivo} Nessuna operazione è stata inviata.`
    )
  }

  private rifiutato(numeroFir: string, dettaglio: string): DomainException {
    return DomainException.businessRuleViolation(
      'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO',
      `L'ente ha rifiutato il nuovo destinatario del formulario ${numeroFir}` +
        (dettaglio ? `: ${dettaglio}` : '.')
    )
  }

  private async rileggiStatoEApplica(
    fir: FIR,
    tenantId: string,
    numeroFir: string,
    correlationId?: string
  ): Promise<StatoFormulario | null> {
    try {
      const statoEnte = await this.rentriApiClient.leggiStato(tenantId, numeroFir)
      return await this.applicaStatoLetto(fir, statoEnte.stato_formulario, correlationId)
    } catch (errore) {
      this.logger.warn('Rilettura dello stato RENTRI non riuscita dopo il nuovo destinatario', {
        firId: fir.id,
        tenantId,
        numeroFir,
        errore: errore instanceof Error ? errore.message : String(errore),
        correlationId,
      })
      return null
    }
  }

  /** Applica al FIR lo stato letto dall'ente (best effort: l'ente ha comunque ragione). */
  private async applicaStatoLetto(
    fir: FIR,
    stato: StatoFormulario | undefined | null,
    correlationId?: string
  ): Promise<StatoFormulario | null> {
    if (!stato) return null
    try {
      fir.applyRentriStato(stato, correlationId)
      await this.firRepository.save(fir)
      return stato
    } catch (errore) {
      this.logger.warn('Stato RENTRI letto ma non applicato al FIR dopo il nuovo destinatario', {
        firId: fir.id,
        errore: errore instanceof Error ? errore.message : String(errore),
        correlationId,
      })
      return null
    }
  }

  private registraEvento(evento: NuovoEventoFirRentri): Promise<void> {
    return registraEventoFirRentri(this.eventi, this.logger, evento)
  }
}

/** L'identificativo del destinatario di un corpo (inviato o dell'ente): CF normalizzato o sito iscritto. */
function identitaDaOggetto(dato: unknown): IdentitaDestinatario | null {
  if (!dato || typeof dato !== 'object') return null
  const { codice_fiscale, num_iscr_sito } = dato as Record<string, unknown>
  const codiceFiscale =
    typeof codice_fiscale === 'string' && codice_fiscale.trim() !== ''
      ? normalizzaCodiceFiscaleSoggetto(codice_fiscale)
      : null
  const numIscrSito =
    typeof num_iscr_sito === 'string' && num_iscr_sito.trim() !== ''
      ? num_iscr_sito.trim().toUpperCase()
      : null
  if (codiceFiscale === null && numIscrSito === null) return null
  return { codiceFiscale, numIscrSito }
}

/** Identificativo del destinatario inviato, come chiave dei tentativi. */
const identitaInvio: IdentitaInvio = payload => {
  const i = identitaDaCorpo(payload)
  return i && `${i.codiceFiscale ?? ''}|${i.numIscrSito ?? ''}`
}

/** Le voci dell'ente che non corrispondono a un destinatario gia' registrato qui (una per registrazione). */
function vociNonRegistrate(
  dellEnte: IdentitaDestinatario[],
  registrati: { codiceFiscale: string | null; corpo: unknown }[]
): IdentitaDestinatario[] {
  const resto = [...dellEnte]
  for (const d of registrati) {
    const identita =
      identitaDaCorpo(d.corpo) ?? identitaDaOggetto({ codice_fiscale: d.codiceFiscale })
    const i = identita ? resto.findIndex(voce => stessaIdentita(voce, identita)) : -1
    if (i >= 0) resto.splice(i, 1)
  }
  return resto
}

/** Il corpo inviato, riletto dal payload dello storico; `null` se senza identificativo (non si adotta a scatola chiusa). */
function identitaDaCorpo(payload: unknown): IdentitaDestinatario | null {
  return identitaDaOggetto(payload)
}

function stessaIdentita(a: IdentitaDestinatario, b: IdentitaDestinatario): boolean {
  if (a.codiceFiscale !== null && b.codiceFiscale !== null)
    return a.codiceFiscale === b.codiceFiscale
  if (a.numIscrSito !== null && b.numIscrSito !== null) return a.numIscrSito === b.numIscrSito
  return false
}

/**
 * `DettaglioFormulario.dati_destinazioni_successive` (`DatiDestinazioniSuccessiveResultModel[]`), letto con
 * prudenza: una voce senza un destinatario riconoscibile conta come voce (l'ordine e il numero contano) ma non
 * ha identita'; in tal caso non coincide mai con quello inviato.
 */
function destinatariDelDettaglio(dato: unknown): IdentitaDestinatario[] {
  if (!Array.isArray(dato)) return []
  return dato.map(
    voce =>
      identitaDaOggetto((voce as Record<string, unknown> | null)?.destinatario) ?? {
        codiceFiscale: null,
        numIscrSito: null,
      }
  )
}
