import { Injectable } from '@nestjs/common'
import {
  verificaFirNonBloccato,
  verificaFirNonCartaceoContinuita,
} from '../../domain/fir/guardia-invio-rentri'
import {
  FIR,
  FIRStato,
  StatoFormulario,
  TipoTratta,
} from '../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { TrasportatoreRepository } from '../../domain/registry/repositories/trasportatore.repository'
import { DomainException } from '../../domain/shared/domain-exception'
import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { LoggerService } from '../../core/logger/logger.service'
import {
  EsitoFormulario,
  RENTRIApiClient,
  TrasmissioneRentriIncertaError,
} from '../../infrastructure/rentri/rentri-api.client'
import { RentriApiError } from '../../infrastructure/rentri/rentri-http-resilienza'
import {
  ConfermaReinvio,
  conTraccia,
  eRifiutoCerto,
  esaminaTransazione,
  esigiConferma,
  tentativoSostituito,
  vociIlleggibili,
  invioAperto,
  quandoSiPotraDecidere,
  motivoRifiutoCerto,
  oraDiRiprova,
} from './reinvio-da-confermare'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { CreateFIRUseCase } from '../fir/use-cases/create-fir.use-case'
import { EmettiFIRUseCase } from '../fir/use-cases/emetti-fir.use-case'
import { CreateFIRCommand, DatiViaggioInput } from '../fir/commands/create-fir.command'
import { EmettiFIRCommand } from '../fir/commands/emetti-fir.command'
import { snapshotTratta } from '../fir/snapshot-parti'
import { GetAzioniDisponibiliUseCase } from './get-azioni-disponibili.use-case'
import {
  CompletaOperazioneConFirmaUseCase,
  DURATA_AVVIO_SESSIONE_MS,
  DURATA_MASSIMA_FASE_ENTE_MS,
  EsitoCompletamentoFirma,
} from './completa-operazione-con-firma.use-case'
import {
  EventoFirRentri,
  IEventiFirRentriRepository,
  NuovoEventoFirRentri,
} from './eventi-fir-rentri.port'
import { registraEventoFirRentri, scrittoreDiRiconciliazione } from './registra-evento-fir-rentri'
import {
  ISessioniFirmaRentriRepository,
  SessioneFirmaGiaApertaError,
  SessioneFirmaRentri,
  STATI_SESSIONE_APERTA,
} from './sessioni-firma-rentri.port'
import { esitoEventoDaErroreFirma, eventoDaEsitoFirma } from './evento-da-esito-firma'
import { AVVISO_FIRMA_RENTRI_DA_COMPLETARE } from './firma-partenza-rentri.use-case'
import { SorgenteNumeroVidimato } from './scorta/numero-vidimato-per-emissione'
import { SyncFIRToRENTRIUseCase } from './sync-fir-to-rentri.use-case'
import { ITrasbordoParzialeRepository } from './trasbordo-parziale.port'
import { LIMITE_CAUSALE_TRASBORDO, mappaTrasbordoParziale } from './mappatura/mappa-viaggio'
import { DatoMancantePerRentriError } from './mappatura/mappa-parti'
import { ValoreNonTraducibilePerRentriError } from './mappatura/mappa-rifiuto'
import { traduciQuantita } from './mappatura/mappa-quantita'
import { stessoNumeroFir } from '../../domain/rentri/numero-fir'

/** `tipoOperazione` della sessione di firma del trasbordo (finisce nel testo letto sul telefono). */
const TIPO_OPERAZIONE_TRASBORDO = 'TRASBORDO_PARZIALE'

export function tipoOperazioneTrasbordoParziale(): string {
  return TIPO_OPERAZIONE_TRASBORDO
}

/**
 * `tipoOperazione` della prenotazione che serializza gli INVII (come per annotazione, sosta e trasbordo totale):
 * nasce prima di `/azioni`, della creazione del figlio e del POST, e si rilascia prima della firma.
 */
const TIPO_PRENOTAZIONE_INVIO = 'TRASBORDO_PARZIALE_INVIO'

export function tipoPrenotazioneInvioTrasbordoParziale(): string {
  return TIPO_PRENOTAZIONE_INVIO
}

/**
 * Finestra entro cui un invio senza esito puo' essere ancora in elaborazione presso l'ente: finche' non e' passata,
 * un trasbordo che l'ente non mostra ancora NON si considera assente (reinviare lo duplicherebbe).
 */
export const FINESTRA_RICONCILIAZIONE_TRASBORDO_PARZIALE_MS = DURATA_MASSIMA_FASE_ENTE_MS

/**
 * La prenotazione protegge TUTTO il flusso: /azioni, letture dell'ente, emissione, trasmissione del figlio (POST +
 * polling), POST asincrono del trasbordo e stato riletto: circa tre fasi con l'ente, non una. Una scadenza piu' corta
 * farebbe trattare come «morta» una prenotazione ancora viva.
 */
const DURATA_PRENOTAZIONE_TRASBORDO_MS = Math.max(
  DURATA_AVVIO_SESSIONE_MS,
  3 * DURATA_MASSIMA_FASE_ENTE_MS
)

const OPERAZIONE_INVIO = 'TrasbordoParziale'
const OPERAZIONE_FIRMA = 'AcquisizioneFirmaTrasbordoParziale'
/** Operazioni dello storico dopo le quali un trasbordo ACCETTATO precedente non e' piu' «in sospeso». */
const OPERAZIONI_CHE_AZZERANO: readonly string[] = ['Reset', 'RollbackFirma']

export interface ComandoTrasbordoParziale {
  firId: string
  tenantId: string
  /** Il trasportatore che prende in carico la parte trasbordata, dall'anagrafica dell'azienda. */
  trasportatoreId: string
  /** Quantita' che passa al figlio, nell'unita' del FIR d'origine (al massimo 2 decimali, come il FIR). */
  quantitaTrasbordata: number
  causale: string
  /** Dati di trasporto e colli del figlio, se gia' noti: con tutti il figlio nasce pronto per la firma. */
  datiViaggio?: DatiViaggioInput
  numeroColli?: number
  /** La risposta alla domanda `TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE` (v. `verificaAnnullatiIncerti`). */
  reinvioConfermato?: ConfermaReinvio
  utenteId?: string
  /** Chi firma l'emissione del figlio (email dell'utente, come per l'emissione ordinaria). */
  firmatario: string
  correlationId?: string
  attesaMassimaMs?: number
  intervalloPollingMs?: number
}

export interface ComandoRiprendiTrasbordoParziale {
  firId: string
  tenantId: string
  /** Il figlio rimasto a meta': emissione, trasmissione o dichiarazione sull'origine da completare. */
  figlioFirId: string
  /** La risposta alla domanda `TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE`: il `details.conferma`, com'e'. */
  reinvioConfermato?: ConfermaReinvio
  utenteId?: string
  firmatario: string
  correlationId?: string
  attesaMassimaMs?: number
  intervalloPollingMs?: number
}

export interface ComandoFirmaTrasbordoParziale {
  firId: string
  tenantId: string
  utenteId?: string
  /** Dopo una richiesta scaduta o rifiutata: nuova richiesta sul telefono, decisa dalla persona. */
  nuovaSessione?: boolean
  correlationId?: string
  attesaMassimaMs?: number
  intervalloPollingMs?: number
}

/** La firma non e' partita o e' fallita DOPO che l'ente ha accettato il trasbordo: si rifa' da «Firma il trasbordo». */
export interface FirmaTrasbordoParzialeDaCompletare {
  esito: 'DA_COMPLETARE'
  codice?: string
  avviso: string
}

export type EsitoFirmaTrasbordoParziale =
  | EsitoCompletamentoFirma
  | FirmaTrasbordoParzialeDaCompletare

export interface EsitoTrasbordoParziale {
  operazione: typeof OPERAZIONE_INVIO
  /** Il formulario figlio nato dal trasbordo, con il numero che l'ente gli ha dato. */
  figlio: { firId: string; numeroFir: string }
  /** Stato dell'ORIGINE riletto dall'ente dopo la dichiarazione (`FirmaTrasbordoParziale`); `null` se la rilettura non e' riuscita. */
  statoFormulario: StatoFormulario | null
  /** Esito del ciclo di firma. Il trasbordo, una volta accettato dall'ente, non si annulla mai per colpa della firma. */
  firma: EsitoFirmaTrasbordoParziale
}

/** Un trasbordo parziale come lo mostra il dettaglio dell'ente (`DatiTrasbordoParzialeResultModel`), letto con prudenza. */
interface TrasbordoDellEnte {
  numeroFir: string
  firmato: boolean
}

/** Che cosa resta dopo la riconciliazione di un invio senza esito per un figlio. */
interface Riconciliazione {
  /** L'ente mostra gia' il trasbordo del figlio (stato del formulario al momento della lettura). */
  presente?: { stato: StatoFormulario | null }
  /** L'invio che l'ente non mostra oltre la finestra: resta aperto, si ripete solo con conferma. */
  daConfermare?: EventoFirRentri
  /** La sua transazione e' ancora aperta presso l'ente dopo 24 ore. */
  ancoraInElaborazione?: boolean
  /** I trasbordi parziali del dettaglio letto. */
  trasbordi: TrasbordoDellEnte[]
  illeggibili?: number
  /** Lo storico letto prima del dettaglio dell'ente: base del compare-and-set. */
  visto: EventoFirRentri[]
}

/**
 * Trasbordo parziale di un FIR digitale in viaggio (FIR in viaggio, P7): il trasportatore che ha in carico il
 * rifiuto ne passa una PARTE a un altro trasportatore. Ammesso solo durante il viaggio: lo decide SEMPRE `/azioni`.
 *
 * **Sequenza** ({@link invia}): precondizioni locali -> prenotazione dell'invio -> `/azioni` sull'origine -> nessun
 * figlio rimasto a meta' -> **FIR figlio** in locale (stesso rifiuto, quantita' trasbordata, trasportatore scelto,
 * produttore dell'origine) legato all'origine -> emissione (consuma il numero vidimato dalla scorta, ADR
 * 2026-11-28, nella stessa transaction dell'emissione) -> trasmissione all'ente con `trasbordo_parziale_origine`
 * -> **solo ORA** `POST /{origine}/trasbordo-parziale` col numero del figlio -> stato riletto -> storico ACCETTATA ->
 * firma del trasportatore (best effort: se fallisce resta `DA_COMPLETARE`).
 *
 * **Compensazione** (nessuna transazione distribuita, quindi nessun rollback finto):
 * - se il figlio non nasce (creazione, legame, emissione, trasmissione) l'ORIGINE non si tocca: nessun POST;
 * - se il legame figlio -> origine non si scrive, il figlio appena creato si annulla (mai emesso come FIR ordinario);
 * - se l'origine rifiuta o l'esito e' incerto, il figlio RESTA (legato, emesso, trasmesso) con l'avviso «trasbordo
 *   non dichiarato»: un nuovo trasbordo e' bloccato finche' non si chiude questo, che si porta avanti con
 *   {@link riprendi} senza mai creare un secondo figlio.
 *
 * **Regola chiave: l'ente e' l'autorita'.** Prima di ogni POST si legge `dati_trasbordi_parziali` dell'origine: se
 * il trasbordo del figlio c'e' gia' non si reinvia (ACCETTATA «riconciliata»); un invio rimasto senza esito dentro
 * la finestra di attesa e' «in verifica» (409), mai un secondo POST.
 *
 * **Differenze dal trasbordo totale (P6)**: il trasportatore del modello e' piu' semplice (nessun tipo di trasporto),
 * i trasbordi parziali sono un ELENCO, e la firma e' di chi effettua il trasbordo (il trasportatore in carico, cioe'
 * l'utente che lo dichiara), non del nuovo trasportatore: passa dal ciclo comune dopo l'invio.
 */
@Injectable()
export class TrasbordoParzialeRentriUseCase {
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
    private readonly trasportatori: TrasportatoreRepository,
    private readonly trasbordi: ITrasbordoParzialeRepository,
    private readonly creaFiglio: CreateFIRUseCase,
    private readonly emettiFiglio: EmettiFIRUseCase,
    private readonly sync: SyncFIRToRENTRIUseCase,
    private readonly sorgenteNumeroVidimato: SorgenteNumeroVidimato
  ) {
    this.logger.setContext('TrasbordoParzialeRentriUseCase')
  }

  async invia(comando: ComandoTrasbordoParziale): Promise<EsitoTrasbordoParziale> {
    const { firId, tenantId, utenteId, correlationId } = comando

    // --- 1. Precondizioni locali, PRIMA di qualunque rete e di qualunque figlio ---
    const origine = await this.leggiOrigine(firId, tenantId)
    await this.verificaModulo(tenantId)
    await this.verificaTenantTrasportatore(origine, tenantId)
    const nuovo = await this.trasportatori.findById(comando.trasportatoreId)
    if (!nuovo) {
      throw DomainException.notFound('Trasportatore', comando.trasportatoreId)
    }
    const causale = this.validaCausale(comando.causale)
    this.verificaPartiConRegistro(origine)
    if (!(await this.sorgenteNumeroVidimato.perTenant(tenantId))) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO',
        'Il trasbordo parziale crea un nuovo formulario che deve portare un numero vidimato dalla scorta: ' +
          "serve il modulo RENTRI attivo, un certificato configurato, la modalità automatica o ibrida e una sede principale. Nessun formulario è stato creato e l'ente non è stato contattato."
      )
    }

    // --- 2. Prenotazione locale: PRIMA di /azioni, del figlio e del POST ---
    const prenotazione = await this.prenotaInvio(tenantId, firId, utenteId)
    let risultato: { figlio: FIR; statoDopo: StatoFormulario | null }
    try {
      // I figli si leggono DOPO la prenotazione (sotto il lock): un invio concorrente non puo' cambiarli fra la
      // lettura e la creazione. Un annullato non blocca nulla, e conta nel residuo solo se l'ente lo ha ricevuto
      // come trasbordo dichiarato (v. `quantitaGiaTrasbordata`).
      const tuttiFigli = await this.trasbordi.elencaFigli(tenantId, firId)
      const chiediConferma = await this.verificaAnnullatiIncerti(origine, comando, tuttiFigli)
      const figliEsistenti = tuttiFigli.filter(f => !f.annullato)
      const gia = await this.quantitaGiaTrasbordata(origine, tenantId, tuttiFigli)
      this.validaQuantita(origine, comando.quantitaTrasbordata, gia)
      await this.verificaAzioniPerInvio(origine, tenantId, correlationId)
      await this.verificaNessunFiglioPendente(origine, tenantId, figliEsistenti)
      const sostituisce = chiediConferma()
      // Riletto subito prima di creare il figlio: se intanto un altro ha usato la conferma, non nasce un secondo
      // figlio (la guardia in `dichiara` resta per il tempo fra qui e il POST).
      if (
        sostituisce &&
        this.confermaGiaUsata(await this.eventi.elenca(tenantId, firId), sostituisce)
      ) {
        throw this.inVerifica(
          'Questa conferma è già stata usata da un altro invio del trasbordo parziale: controlla lo storico. ' +
            'Nessun formulario figlio è stato creato.'
        )
      }
      const figlio = await this.creaFiglioLegato(origine, comando, causale)
      risultato = await this.portaAvanti(origine, figlio.id, {
        tenantId,
        utenteId,
        firmatario: comando.firmatario,
        correlationId,
        causale,
        sostituisce,
      })
    } finally {
      await this.rilascia(prenotazione)
    }

    // --- 3. Firma: il trasbordo e' gia' dell'ente, un problema qui non lo annulla ---
    const firma = await this.firmaDopoInvio(comando)
    return {
      operazione: OPERAZIONE_INVIO,
      figlio: {
        firId: risultato.figlio.id,
        numeroFir: risultato.figlio.rentriNumeroFir as string,
      },
      statoFormulario: risultato.statoDopo,
      firma,
    }
  }

  /**
   * Porta avanti un figlio rimasto a meta' (emissione, trasmissione o dichiarazione sull'origine non riuscite):
   * mai un secondo figlio. Ogni passo e' idempotente: lo si salta se l'ente (o il FIR) mostra gia' che e' fatto.
   */
  async riprendi(comando: ComandoRiprendiTrasbordoParziale): Promise<EsitoTrasbordoParziale> {
    const { firId, tenantId, utenteId, correlationId } = comando

    const origine = await this.leggiOrigine(firId, tenantId)
    await this.verificaModulo(tenantId)
    await this.verificaTenantTrasportatore(origine, tenantId)
    const legame = await this.trasbordi.leggiOrigine(tenantId, comando.figlioFirId)
    if (!legame || legame.origineFirId !== firId) {
      throw DomainException.notFound('FIR figlio del trasbordo parziale', comando.figlioFirId)
    }
    const figlio = await this.firRepository.findById(comando.figlioFirId)
    if (!figlio || figlio.tenantId !== tenantId) {
      throw DomainException.notFound('FIR figlio del trasbordo parziale', comando.figlioFirId)
    }
    const figliDellOrigine = await this.trasbordi.elencaFigli(tenantId, firId)
    if (figliDellOrigine.find(f => f.firId === figlio.id)?.annullato) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_FIGLIO_ANNULLATO',
        `Il formulario figlio del trasbordo (id ${figlio.id}) è annullato e non si può riprendere. ` +
          "Per passare quella parte di carico dichiara un nuovo trasbordo parziale. L'ente non è stato contattato."
      )
    }

    const prenotazione = await this.prenotaInvio(tenantId, firId, utenteId)
    let risultato: { figlio: FIR; statoDopo: StatoFormulario | null }
    try {
      // Se l'ente mostra gia' il trasbordo di questo figlio non c'e' nulla da verificare in /azioni (la firma
      // del trasbordo sarebbe proposta, non il trasbordo): si chiude solo lo storico.
      const numero = figlio.rentriNumeroFir
      const dichiarato = numero ? await this.giaDichiaratoPresso(origine, tenantId, numero) : null
      if (!dichiarato) {
        await this.verificaAzioniPerInvio(origine, tenantId, correlationId)
      }
      risultato = await this.portaAvanti(origine, figlio.id, {
        tenantId,
        utenteId,
        firmatario: comando.firmatario,
        correlationId,
        causale: legame.causale,
        reinvioConfermato: comando.reinvioConfermato,
      })
    } finally {
      await this.rilascia(prenotazione)
    }

    const firma = await this.firmaDopoInvio({ ...comando, firId, tenantId, utenteId })
    return {
      operazione: OPERAZIONE_INVIO,
      figlio: { firId: figlio.id, numeroFir: risultato.figlio.rentriNumeroFir as string },
      statoFormulario: risultato.statoDopo,
      firma,
    }
  }

  /**
   * Firma il trasbordo in attesa (`AcquisizioneFirmaTrasbordoParziale`, proposta da `/azioni`): ripresa dopo un
   * invio la cui firma non si e' conclusa, oppure «Richiedi di nuovo». Passa dal ciclo comune. Firma SOLO un
   * trasbordo NOSTRO (storico locale) che l'ente conferma come unico non firmato, con lo stesso numero di figlio.
   */
  async firma(comando: ComandoFirmaTrasbordoParziale): Promise<EsitoCompletamentoFirma> {
    const { firId, tenantId, utenteId, correlationId } = comando

    const origine = await this.leggiOrigine(firId, tenantId)
    await this.verificaModulo(tenantId)

    // Un invio in corso in un altro processo (prenotazione viva) ha la precedenza: niente firma concorrente.
    const aperta = await this.sessioni.trovaAperta(tenantId, firId)
    if (
      aperta?.tipoOperazione === TIPO_PRENOTAZIONE_INVIO &&
      aperta.scadenza.getTime() > Date.now()
    ) {
      throw DomainException.businessRuleViolation(
        'SESSIONE_FIRMA_IN_CORSO',
        'Un trasbordo parziale è in invio all’ente su questo formulario: attendi qualche secondo e riprova la firma.'
      )
    }

    const { azioni } = await this.getAzioniDisponibiliUseCase.execute(
      firId,
      tenantId,
      correlationId
    )
    if (!azioni.some(a => a.operazione === OPERAZIONE_FIRMA)) {
      throw DomainException.businessRuleViolation(
        'FIRMA_TRASBORDO_PARZIALE_NON_DISPONIBILE',
        "L'ente non chiede ora la firma di un trasbordo parziale su questo formulario: non c'è nessun trasbordo da firmare. Nessuna firma è stata richiesta."
      )
    }

    const sospeso = await this.trasbordoInSospeso(tenantId, firId)
    const numeroNostro = numeroDaPayload(sospeso?.payload)
    if (!sospeso || !numeroNostro) {
      throw this.dAltroSoggetto(
        'Il trasbordo parziale in attesa di firma non risulta dichiarato dalla tua azienda da WasteFlow: lo deve firmare chi lo ha inserito.'
      )
    }
    const legame = { transazioneIdTrasbordo: sospeso.transazioneId, numeroFirFiglio: numeroNostro }

    // Lo storico locale non basta (un reset dal portale e un nuovo trasbordo di un altro soggetto lo renderebbero
    // falso): prima di ogni authorize l'ente deve mostrare UN solo trasbordo non firmato, e deve essere il nostro.
    const dettaglio = await this.rentriApiClient.leggiFormulario(
      tenantId,
      origine.rentriNumeroFir as string
    )
    const nonFirmati = trasbordiDelDettaglio(dettaglio.dati_trasbordi_parziali).filter(
      t => !t.firmato
    )
    const confermato =
      nonFirmati.length === 1 && stessoNumeroFir(nonFirmati[0].numeroFir, numeroNostro)
    if (!confermato) {
      throw this.dAltroSoggetto(
        'Il trasbordo parziale in attesa di firma presso l’ente non è quello dichiarato dalla tua azienda (formulario figlio diverso): lo deve firmare chi lo ha inserito.'
      )
    }

    let firma: EsitoCompletamentoFirma
    try {
      firma = await this.completaOperazioneConFirma.execute({
        firId,
        tenantId,
        tipoOperazione: TIPO_OPERAZIONE_TRASBORDO,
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
          payload: legame,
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
      payload: legame,
      transazioneId: null,
      ...eventoDaEsitoFirma(firma),
      utenteId: utenteId ?? null,
    })
    this.logger.info('Firma del trasbordo parziale RENTRI', {
      firId,
      tenantId,
      esito: firma.esito,
      utenteId,
      correlationId,
    })
    return firma
  }

  /**
   * Ripresa di una prenotazione `TRASBORDO_PARZIALE_INVIO`: MAI una firma da riprendere con il ciclo comune. Viva =
   * invio in corso (409); appesa (processo morto) si chiude: l'utente riparte da «Riprova» del figlio rimasto a meta'.
   */
  async riprendiPrenotazione(tenantId: string, firId: string, sessioneId: string): Promise<void> {
    await this.leggiOrigine(firId, tenantId)
    const prenotazione = await this.sessioni.trovaPerId(tenantId, sessioneId)
    if (
      !prenotazione ||
      prenotazione.firId !== firId ||
      prenotazione.tipoOperazione !== TIPO_PRENOTAZIONE_INVIO
    ) {
      throw DomainException.notFound('Prenotazione dell’invio del trasbordo parziale', sessioneId)
    }
    if (STATI_SESSIONE_APERTA.includes(prenotazione.stato)) {
      if (prenotazione.scadenza.getTime() > Date.now()) {
        throw DomainException.businessRuleViolation(
          'SESSIONE_FIRMA_IN_CORSO',
          'Il trasbordo parziale è ancora in invio all’ente: attendi qualche secondo e controlla lo storico.'
        )
      }
      await this.sessioni.chiudi(
        tenantId,
        prenotazione.id,
        'ANNULLATA',
        'Invio del trasbordo parziale interrotto: si riprende dal figlio rimasto a meta'
      )
    }
  }

  /** Elenco del legame per il dettaglio: origine e figli, con cio' che manca a ogni figlio. */
  async legami(
    firId: string,
    tenantId: string
  ): Promise<{
    origine: { firId: string; numeroFir: string; causale: string } | null
    figli: {
      firId: string
      numeroProgressivo: string | null
      numeroFir: string | null
      quantita: number
      unitaMisura: string
      causale: string
      dichiarato: boolean | null
    }[]
  }> {
    const fir = await this.firRepository.findById(firId)
    if (!fir) throw DomainException.notFound('FIR', firId)
    if (fir.tenantId !== tenantId)
      throw new DomainException('Unauthorized access to FIR', 'UNAUTHORIZED')

    const origine = await this.trasbordi.leggiOrigine(tenantId, firId)
    const figli = await this.trasbordi.elencaFigli(tenantId, firId)
    // «Dichiarato» = lo dice lo storico delle operazioni inviate (ACCETTATA con il numero del figlio): nessuna
    // chiamata all'ente per una semplice lettura del dettaglio.
    const accettati = new Set(
      (await this.eventi.elenca(tenantId, firId))
        .filter(e => e.operazione === OPERAZIONE_INVIO && e.esito === 'ACCETTATA')
        .map(e => numeroDaPayload(e.payload))
        .filter((n): n is string => !!n)
        .map(normalizzaNumero)
    )
    return {
      origine: origine
        ? {
            firId: origine.origineFirId,
            numeroFir: origine.origineNumero,
            causale: origine.causale,
          }
        : null,
      figli: figli
        .filter(f => !f.annullato)
        .map(f => ({
          firId: f.firId,
          numeroProgressivo: f.numeroProgressivo,
          numeroFir: f.numeroFirRentri,
          quantita: f.quantita,
          unitaMisura: f.unitaMisura,
          causale: f.causale,
          dichiarato: f.numeroFirRentri
            ? accettati.has(normalizzaNumero(f.numeroFirRentri))
            : false,
        })),
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Passi
  // ---------------------------------------------------------------------------------------------

  /** Emissione, trasmissione e dichiarazione sull'origine del figlio: ognuno si salta se e' gia' fatto. */
  private async portaAvanti(
    origine: FIR,
    figlioId: string,
    contesto: {
      tenantId: string
      utenteId?: string
      firmatario: string
      correlationId?: string
      causale: string
      reinvioConfermato?: ConfermaReinvio
      sostituisce?: string | null
    }
  ): Promise<{ figlio: FIR; statoDopo: StatoFormulario | null }> {
    const { tenantId, utenteId, firmatario, correlationId } = contesto
    let figlio = await this.rileggi(figlioId, tenantId)

    // Emissione: consuma il numero vidimato dalla scorta (stessa transaction dell'emissione, ADR 2026-11-28).
    if (figlio.stato === FIRStato.BOZZA) {
      const emesso = await this.emettiFiglio.execute(
        new EmettiFIRCommand(figlioId, utenteId ?? '', firmatario)
      )
      if (emesso.isFailure) {
        throw DomainException.businessRuleViolation(
          'TRASBORDO_PARZIALE_FIGLIO_NON_EMESSO',
          `Il formulario figlio del trasbordo (id ${figlioId}) non è stato emesso: ${emesso.error}. ` +
            "L'origine non è stata toccata: risolvi il problema e usa «Riprova» sul figlio, senza crearne un altro."
        )
      }
      figlio = await this.rileggi(figlioId, tenantId)
    }

    // Trasmissione all'ente con `trasbordo_parziale_origine`: senza il numero del figlio non si dichiara nulla.
    if (!figlio.rentriNumeroFir) {
      let esito: { error?: string; giaInCorso?: boolean }
      try {
        esito = await this.sync.execute(figlioId, tenantId, correlationId)
      } catch (errore) {
        // Il figlio non e' trasmissibile ora (proposta IBRIDA da confermare, trasmissione ferma, creazione incerta):
        // mai un 400 tecnico, ma il 409 che dice cosa fare.
        if (errore instanceof DomainException && errore.metadata?.rule === 'CANNOT_SYNC_FIR') {
          throw DomainException.businessRuleViolation(
            'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO',
            `Il formulario figlio del trasbordo (id ${figlioId}) non si può trasmettere ora: ` +
              `${errore.metadata?.details ?? 'la trasmissione è ferma'}. Se è in attesa di conferma del legame, confermalo dal suo dettaglio; ` +
              "se la trasmissione è ferma, risolvi il problema e riprova. L'origine non è stata toccata e non si crea un altro formulario."
          )
        }
        throw errore
      }
      figlio = await this.rileggi(figlioId, tenantId)
      if (!figlio.rentriNumeroFir) {
        throw DomainException.businessRuleViolation(
          'TRASBORDO_PARZIALE_FIGLIO_NON_TRASMESSO',
          `Il formulario figlio del trasbordo (id ${figlioId}) non è stato trasmesso all’ente` +
            (esito.error
              ? `: ${esito.error}`
              : esito.giaInCorso
                ? ': trasmissione già in corso'
                : '') +
            ". L'origine non è stata toccata: usa «Riprova» sul figlio, senza crearne un altro."
        )
      }
    }

    // Dichiarazione sull'origine: SOLO ORA.
    const statoDopo = await this.dichiara(origine, figlio, contesto)
    return { figlio, statoDopo }
  }

  /**
   * Il figlio eredita produttore e destinatario dell'origine: se uno dei due non ha un riferimento
   * al registro (FIR importato, o parte propria senza riga di ruolo) la creazione fallirebbe piu'
   * avanti, dopo la prenotazione e la chiamata all'ente, con un messaggio generico.
   */
  private verificaPartiConRegistro(origine: FIR): void {
    const mancanti: string[] = []
    if (!origine.produttoreId) mancanti.push('produttore')
    if (!origine.destinatarioId) mancanti.push('destinatario')
    if (mancanti.length === 0) return
    throw DomainException.businessRuleViolation(
      'TRASBORDO_PARZIALE_PARTE_SENZA_REGISTRO',
      `Il formulario non ha il riferimento in anagrafica per: ${mancanti.join(', ')}. ` +
        "Apri il dettaglio del formulario e usa «Collega all'anagrafica» sulla parte indicata (se la ditta non e' " +
        'ancora in anagrafica, censiscila prima con il ruolo corrispondente), poi ripeti il trasbordo parziale. ' +
        "Nessun formulario e' stato creato e l'ente non e' stato contattato."
    )
  }

  /** Crea il figlio in locale e lo lega all'origine PRIMA di qualunque chiamata all'ente. */
  private async creaFiglioLegato(
    origine: FIR,
    comando: ComandoTrasbordoParziale,
    causale: string
  ): Promise<FIR> {
    const rifiuto = origine.rifiuto
    const comandoCreazione = new CreateFIRCommand(
      origine.produttoreId,
      {
        cerCode: rifiuto.cerCode,
        quantita: comando.quantitaTrasbordata,
        unitaMisura: rifiuto.quantita.unitaMisura,
        statoFisico: rifiuto.statoFisico,
        caratteristichePericolo: rifiuto.caratteristichePericolo,
        numeroColli: comando.numeroColli,
        descrizione: rifiuto.descrizione,
        categoria: rifiuto.categoria,
        tipoOperazione: rifiuto.tipoOperazione,
        codiceOperazione: rifiuto.codiceOperazione,
      },
      comando.trasportatoreId,
      origine.destinatarioId,
      comando.utenteId ?? '',
      comando.tenantId,
      // Provenienza e modalita' di trasporto del figlio: quelle del formulario d'origine (il rifiuto e' lo stesso).
      origine.provenienza as never,
      origine.tipoTrattaPrincipale as never,
      [],
      undefined,
      origine.produttore?.sedeId,
      origine.destinatario?.sedeId,
      undefined,
      comando.datiViaggio,
      // Il legame con l'origine si scrive NELLA STESSA transaction della creazione del figlio (nessun FIR figlio
      // non legato, nemmeno se il processo muore subito dopo), prima di qualunque chiamata all'ente.
      { origineFirId: origine.id, origineNumero: origine.rentriNumeroFir as string, causale }
    )
    const creato = await this.creaFiglio.execute(comandoCreazione)
    if (creato.isFailure) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_FIGLIO_NON_CREATO',
        `Il formulario figlio del trasbordo non è stato creato: ${creato.error}. Nessuna operazione è stata inviata all’ente.`
      )
    }
    const figlio = creato.value
    return figlio
  }

  /**
   * `POST /{origine}/trasbordo-parziale`, preceduto dalla riconciliazione con l'ente. Restituisce lo stato
   * dell'origine riletto dopo l'accettazione (o quello del dettaglio se il trasbordo c'era gia').
   */
  private async dichiara(
    origine: FIR,
    figlio: FIR,
    contesto: {
      tenantId: string
      utenteId?: string
      correlationId?: string
      causale: string
      reinvioConfermato?: ConfermaReinvio
      /** Il tentativo di un figlio annullato che la persona ha confermato di sostituire con questo. */
      sostituisce?: string | null
    }
  ): Promise<StatoFormulario | null> {
    const { tenantId, utenteId, correlationId } = contesto
    const numeroOrigine = origine.rentriNumeroFir as string
    const numeroFiglio = figlio.rentriNumeroFir as string

    // 1. Un invio precedente senza esito (transazione, poi dettaglio). L'ente e' l'autorita': se mostra gia'
    // il trasbordo di questo figlio, non si reinvia.
    const riconciliazione = await this.riconciliaInvioSenzaEsito(origine, tenantId, numeroFiglio)
    if (riconciliazione.presente) return riconciliazione.presente.stato

    // 2. Corpo: numero del figlio, trasportatore dall'anagrafica, quantita' residua, causale.
    const corpo = await this.costruisciCorpo(origine, figlio, contesto.causale)

    // Lo storico «visto» e' quello letto PRIMA del dettaglio dell'ente: se da allora al POST qualcun altro
    // invia, `registraInvio` ferma la richiesta.
    const storico = riconciliazione.visto
    const ultimo = storico.find(e => e.operazione === OPERAZIONE_INVIO)
    // Sullo storico «visto»: con il compare-and-set di `registraInvio`, la stessa conferma non vale due volte
    // neppure a prenotazione scaduta.
    if (contesto.sostituisce && this.confermaGiaUsata(storico, contesto.sostituisce)) {
      throw this.inVerifica(
        `Questa conferma è già stata usata da un altro invio: il formulario figlio ${numeroFiglio} è stato creato ` +
          "ma non dichiarato. Prima di usare «Riprova» controlla lo storico e i trasbordi presso l'ente: se quel " +
          'trasbordo risulta già, il formulario figlio si può annullare dal suo dettaglio.'
      )
    }
    const confermato =
      this.verificaConferma(storico, numeroFiglio, riconciliazione, contesto, origine.id) ??
      contesto.sostituisce ??
      null

    // Riga INVIATA PRIMA del POST, e NON best effort: se non si puo' scrivere, il POST non parte.
    const inviata = await this.eventi.registraInvio(
      {
        tenantId,
        firId: origine.id,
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
        'Un altro trasbordo parziale su questo formulario è partito nel frattempo: nessuna operazione è stata inviata, attendi qualche secondo e controlla lo storico.'
      )
    }

    let esito: EsitoFormulario
    try {
      esito = await this.rentriApiClient.inviaTrasbordoParziale(
        tenantId,
        numeroOrigine,
        corpo as unknown as {
          numero_fir: string
          trasportatore: Record<string, unknown>
          quantita_residua: Record<string, unknown>
          causale: string
        }
      )
    } catch (errore) {
      if (eRifiutoCerto(errore)) {
        const { nonPartita, motivo, registrato } = motivoRifiutoCerto(errore)
        await this.registraEvento({
          tenantId,
          firId: origine.id,
          operazione: OPERAZIONE_INVIO,
          payload: corpo,
          transazioneId: null,
          esito: 'RIFIUTATA',
          dettaglioEnte: conTraccia(confermato, registrato),
          statoFormularioDopo: null,
          utenteId: utenteId ?? null,
        })
        if (!nonPartita) throw this.rifiutato(numeroOrigine, numeroFiglio, motivo)
        if (errore instanceof DomainException) throw errore
        throw DomainException.businessRuleViolation(
          'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO',
          `Il trasbordo parziale del formulario ${numeroOrigine}: ${motivo}`
        )
      }
      // Rete, timeout o resilienza esaurita: non si sa se l'ente abbia registrato. Se la transazione e' nota la
      // si conserva: la riconciliazione ne interroga lo stato.
      await this.registraEvento({
        tenantId,
        firId: origine.id,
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
      if (
        !(errore instanceof TrasmissioneRentriIncertaError) &&
        !(errore instanceof RentriApiError)
      ) {
        this.logger.error(
          'Errore imprevisto nell’invio a RENTRI: esito trattato come incerto',
          errore instanceof Error ? errore : new Error(String(errore)),
          { firId: origine.id, tenantId, numeroOrigine, correlationId }
        )
      }
      this.logger.warn('Esito dell’invio RENTRI incerto: nessun reinvio automatico', {
        firId: origine.id,
        tenantId,
        numeroOrigine,
        causa: errore instanceof Error ? errore.message : String(errore),
        correlationId,
      })
      throw this.esitoIncerto(figlio.id)
    }

    if (esito.errore) {
      await this.registraEvento({
        tenantId,
        firId: origine.id,
        operazione: OPERAZIONE_INVIO,
        payload: corpo,
        transazioneId: esito.transazioneId ?? null,
        esito: 'RIFIUTATA',
        dettaglioEnte: conTraccia(confermato, JSON.stringify(esito.validazione)),
        statoFormularioDopo: null,
        utenteId: utenteId ?? null,
      })
      throw this.rifiutato(
        numeroOrigine,
        numeroFiglio,
        `Dettaglio della validazione RENTRI: ${JSON.stringify(esito.validazione)}`
      )
    }

    const statoDopo = await this.rileggiStatoEApplica(
      origine,
      tenantId,
      numeroOrigine,
      correlationId
    )
    await this.registraEvento({
      tenantId,
      firId: origine.id,
      operazione: OPERAZIONE_INVIO,
      payload: corpo,
      transazioneId: esito.transazioneId ?? null,
      esito: 'ACCETTATA',
      dettaglioEnte: null,
      statoFormularioDopo: statoDopo,
      utenteId: utenteId ?? null,
    })
    this.logger.info('Trasbordo parziale inviato a RENTRI', {
      firId: origine.id,
      figlioId: figlio.id,
      tenantId,
      numeroOrigine,
      numeroFiglio,
      utenteId,
      statoFormularioDopo: statoDopo,
      correlationId,
    })
    return statoDopo
  }

  private async costruisciCorpo(origine: FIR, figlio: FIR, causale: string) {
    const nuovo = await this.trasportatori.findById(figlio.trasportatoreId)
    if (!nuovo) throw DomainException.notFound('Trasportatore', figlio.trasportatoreId)
    const snapshot = snapshotTratta(nuovo, 0, TipoTratta.TERRESTRE)

    const figli = await this.trasbordi.elencaFigli(origine.tenantId as string, origine.id)
    const altri = await this.quantitaGiaTrasbordata(
      origine,
      origine.tenantId as string,
      figli.filter(f => f.firId !== figlio.id)
    )
    const residuo = arrotonda2(
      origine.rifiuto.quantita.valore - altri - figlio.rifiuto.quantita.valore
    )
    try {
      return mappaTrasbordoParziale({
        numeroFirFiglio: figlio.rentriNumeroFir as string,
        trasportatore: {
          ragioneSociale: snapshot.denominazione,
          partitaIva: snapshot.partitaIva ?? '',
          codiceFiscale: snapshot.codiceFiscale,
          numeroIscrizioneAlbo: snapshot.numeroIscrizioneAlbo,
        },
        quantitaResidua: { valore: residuo, unitaMisura: origine.rifiuto.quantita.unitaMisura },
        causale,
      })
    } catch (errore) {
      if (
        errore instanceof DatoMancantePerRentriError ||
        errore instanceof ValoreNonTraducibilePerRentriError
      ) {
        throw this.nonValido(errore.message)
      }
      throw errore
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Riconciliazione con l'ente
  // ---------------------------------------------------------------------------------------------

  /** Il trasbordo del figlio presso l'ente, se c'e' gia' (con lo stato del formulario al momento della lettura). */
  private async giaDichiaratoPresso(
    origine: FIR,
    tenantId: string,
    numeroFiglio: string
  ): Promise<{ stato: StatoFormulario | null } | null> {
    const dettaglio = await this.rentriApiClient.leggiFormulario(
      tenantId,
      origine.rentriNumeroFir as string
    )
    const trovato = trasbordiDelDettaglio(dettaglio.dati_trasbordi_parziali).some(t =>
      stessoNumeroFir(t.numeroFir, numeroFiglio)
    )
    return trovato ? { stato: (dettaglio.stato_formulario as StatoFormulario) ?? null } : null
  }

  private async chiudiComeRiconciliata(
    origine: FIR,
    tenantId: string,
    numeroFiglio: string,
    stato: StatoFormulario | null,
    scrivi: (riga: NuovoEventoFirRentri) => Promise<void>
  ): Promise<void> {
    const { aperto, delFiglio } = this.invioSenzaEsito(
      await this.eventi.elenca(tenantId, origine.id),
      numeroFiglio
    )
    // Gia' chiuso solo se non c'e' un invio aperto piu' recente dell'accettazione (reset dal portale).
    if (!aperto && delFiglio.some(e => e.esito === 'ACCETTATA')) return
    const ultimo = aperto ?? delFiglio[0]
    await scrivi({
      tenantId,
      firId: origine.id,
      operazione: OPERAZIONE_INVIO,
      payload: ultimo?.payload ?? { numero_fir: numeroFiglio },
      transazioneId: ultimo?.transazioneId ?? null,
      esito: 'ACCETTATA',
      dettaglioEnte:
        'riconciliata: trasbordo parziale trovato nel dettaglio del formulario con il numero del figlio',
      statoFormularioDopo: stato,
      utenteId: ultimo?.utenteId ?? null,
    })
  }

  /** L'invio di questo figlio rimasto senza esito (storico dal piu' recente). */
  private invioSenzaEsito(
    storico: EventoFirRentri[],
    numeroFiglio: string
  ): { aperto: EventoFirRentri | null; delFiglio: EventoFirRentri[] } {
    const delFiglio = storico.filter(
      e =>
        e.operazione === OPERAZIONE_INVIO &&
        stessoNumeroFirOpt(numeroDaPayload(e.payload), numeroFiglio)
    )
    return { aperto: invioAperto(delFiglio, OPERAZIONE_INVIO), delFiglio }
  }

  /**
   * Prima la transazione di un invio rimasto `INVIATA`/`INCERTA` (se nota), poi il dettaglio: cosi' una
   * transazione che si conclude in mezzo non porta a un secondo POST. Presente = riconciliato. Assente entro la
   * finestra = 409 `IN_VERIFICA`; oltre = nessuna scrittura, l'invio resta aperto. Un errore di lettura si
   * propaga (mai reinviare alla cieca).
   */
  private async riconciliaInvioSenzaEsito(
    origine: FIR,
    tenantId: string,
    numeroFiglio: string
  ): Promise<Riconciliazione> {
    const letto = await this.eventi.elenca(tenantId, origine.id)
    const { aperto, delFiglio } = this.invioSenzaEsito(letto, numeroFiglio)
    const scrivi = scrittoreDiRiconciliazione(
      this.eventi,
      this.logger,
      letto,
      OPERAZIONE_INVIO,
      () =>
        this.inVerifica(
          'Nel frattempo un altro invio ha cambiato la situazione: riprova fra qualche minuto.'
        )
    )
    const esame = await esaminaTransazione(
      delFiglio,
      aperto,
      id => this.rentriApiClient.leggiStatoTransazione(tenantId, id),
      scrivi
    )
    if (esame && 'inElaborazione' in esame) {
      throw this.inVerifica(
        "L'ultimo trasbordo parziale inviato è ancora in elaborazione presso l'ente: riprova fra qualche minuto." +
          quandoSiPotraDecidere(esame.inElaborazione)
      )
    }

    // Riletto dopo l'esame della transazione (che puo' scrivere) e prima del dettaglio.
    const visto = await this.eventi.elenca(tenantId, origine.id)
    const dettaglio = await this.rentriApiClient.leggiFormulario(
      tenantId,
      origine.rentriNumeroFir as string
    )
    const trasbordi = trasbordiDelDettaglio(dettaglio.dati_trasbordi_parziali)
    if (trasbordi.some(t => stessoNumeroFir(t.numeroFir, numeroFiglio))) {
      const stato = (dettaglio.stato_formulario as StatoFormulario) ?? null
      await this.chiudiComeRiconciliata(origine, tenantId, numeroFiglio, stato, scrivi)
      return { presente: { stato }, trasbordi, visto }
    }
    if (!esame) return { trasbordi, visto }

    const { pendente, ancoraInElaborazione } = esame
    if (
      Date.now() - pendente.createdAt.getTime() <
      FINESTRA_RICONCILIAZIONE_TRASBORDO_PARZIALE_MS
    ) {
      throw this.inVerifica(
        "L'ultimo trasbordo parziale inviato è ancora senza esito e l'ente non lo mostra: potrebbe essere " +
          `ancora in elaborazione. Riprova dalle ${oraDiRiprova(pendente.createdAt, FINESTRA_RICONCILIAZIONE_TRASBORDO_PARZIALE_MS)}.`
      )
    }
    const illeggibili = vociIlleggibili(dettaglio.dati_trasbordi_parziali, trasbordi.length)
    return { daConfermare: pendente, ancoraInElaborazione, trasbordi, illeggibili, visto }
  }

  /** Il tentativo che questo invio sostituisce con conferma, o `null`; senza conferma valida solleva la domanda. */
  private verificaConferma(
    storico: EventoFirRentri[],
    numeroFiglio: string,
    { daConfermare, ancoraInElaborazione, trasbordi, illeggibili }: Riconciliazione,
    contesto: { tenantId: string; utenteId?: string; reinvioConfermato?: ConfermaReinvio },
    origineId: string
  ): string | null {
    if (this.invioSenzaEsito(storico, numeroFiglio).aperto?.id !== daConfermare?.id) {
      throw this.inVerifica(
        'Nel frattempo un altro invio del trasbordo parziale ha cambiato la situazione: riprova fra qualche minuto.'
      )
    }
    if (!daConfermare) return null
    const tentativo = esigiConferma({
      storico,
      rule: 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
      cosa: `il trasbordo parziale del formulario figlio ${numeroFiglio}`,
      oraPressoEnte: "ora l'ente non lo mostra fra i trasbordi parziali del formulario.",
      ancoraInElaborazione,
      tentativo: daConfermare,
      voci: trasbordi.map(t => `${t.numeroFir}:${t.firmato ? 1 : 0}`),
      conferma: contesto.reinvioConfermato,
      illeggibili,
    })
    this.logger.info('Nuovo invio di trasbordo parziale confermato dopo un invio senza esito', {
      firId: origineId,
      tenantId: contesto.tenantId,
      utenteId: contesto.utenteId,
      tentativo,
    })
    return tentativo
  }

  // ---------------------------------------------------------------------------------------------
  // Controlli
  // ---------------------------------------------------------------------------------------------

  /** `/azioni` decide: il trasbordo deve essere proposto e non ce ne deve essere uno gia' da firmare. */
  private async verificaAzioniPerInvio(
    origine: FIR,
    tenantId: string,
    correlationId?: string
  ): Promise<void> {
    const { azioni } = await this.getAzioniDisponibiliUseCase.execute(
      origine.id,
      tenantId,
      correlationId
    )
    const proposte = new Set(azioni.map(a => a.operazione))
    if (proposte.has(OPERAZIONE_FIRMA)) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_DA_FIRMARE',
        "C'è già un trasbordo parziale in attesa di firma su questo formulario: firmalo (o annullalo) prima di dichiararne un altro. Nessun formulario figlio è stato creato."
      )
    }
    if (!proposte.has(OPERAZIONE_INVIO)) {
      throw DomainException.businessRuleViolation(
        'OPERAZIONE_NON_DISPONIBILE',
        "L'ente non consente ora il trasbordo parziale su questo formulario: nessuna operazione è stata inviata e nessun formulario figlio è stato creato."
      )
    }
  }

  /**
   * Quantita' gia' trasbordata dall'origine. I figli vivi contano sempre; un figlio ANNULLATO conta solo se
   * l'ente lo ha ricevuto come trasbordo dichiarato (il suo numero e' fra i `dati_trasbordi_parziali` del
   * dettaglio): annullarlo all'ente dopo la dichiarazione non restituisce quella parte all'origine, e la
   * `quantita_residua` inviata deve restare coerente con i trasbordi gia' dichiarati. Un annullato mai dichiarato
   * non conta (e il dettaglio si legge solo se serve).
   */
  private async quantitaGiaTrasbordata(
    origine: FIR,
    tenantId: string,
    figli: { quantita: number; annullato: boolean; numeroFirRentri: string | null }[]
  ): Promise<number> {
    const annullatiConNumero = figli.filter(f => f.annullato && f.numeroFirRentri)
    let dichiarati: TrasbordoDellEnte[] = []
    if (annullatiConNumero.length > 0) {
      const dettaglio = await this.rentriApiClient.leggiFormulario(
        tenantId,
        origine.rentriNumeroFir as string
      )
      dichiarati = trasbordiDelDettaglio(dettaglio.dati_trasbordi_parziali)
    }
    return figli.reduce((somma, f) => {
      if (!f.annullato) return somma + f.quantita
      const dichiarato =
        !!f.numeroFirRentri &&
        dichiarati.some(d => stessoNumeroFir(d.numeroFir, f.numeroFirRentri as string))
      return dichiarato ? somma + f.quantita : somma
    }, 0)
  }

  /**
   * Un figlio ANNULLATO in locale la cui dichiarazione non ha mai avuto un esito certo puo' essere presso
   * l'ente, o comparirvi: un nuovo trasbordo non parte in silenzio. La riconciliazione avviene subito, sotto
   * la prenotazione. (I figli vivi non dichiarati li ferma `verificaNessunFiglioPendente`.) La domanda invece e'
   * restituita al chiamante, che la pone DOPO i controlli su quantita' e `/azioni` (inutile confermare un invio
   * che non potrebbe partire) e PRIMA di creare il figlio: solleva la domanda, o restituisce il tentativo che la
   * persona ha confermato di sostituire (`null` se non c'e' nulla da chiedere).
   */
  private async verificaAnnullatiIncerti(
    origine: FIR,
    comando: ComandoTrasbordoParziale,
    figli: { annullato: boolean; numeroFirRentri: string | null }[]
  ): Promise<() => string | null> {
    const { tenantId, utenteId } = comando
    const storico = await this.eventi.elenca(tenantId, origine.id)
    const daChiedere: { numero: string; esame: Riconciliazione }[] = []
    for (const figlio of figli) {
      const numero = figlio.numeroFirRentri
      if (!figlio.annullato || !numero) continue
      const { aperto } = this.invioSenzaEsito(storico, numero)
      if (!aperto) continue
      // Gia' confermato da un invio successivo non rifiutato: la domanda ha avuto risposta.
      if (this.confermaGiaUsata(storico, aperto.id)) {
        // Chi rimanda quella conferma ripete la richiesta gia' eseguita: non vale due volte.
        if (comando.reinvioConfermato?.tentativo === aperto.id) {
          throw this.inVerifica(
            'Questa conferma è già stata usata da un altro invio del trasbordo parziale: controlla lo storico.'
          )
        }
        continue
      }
      const esame = await this.riconciliaInvioSenzaEsito(origine, tenantId, numero)
      if (esame.presente) {
        throw DomainException.businessRuleViolation(
          'TRASBORDO_PARZIALE_GIA_REGISTRATO',
          `L'ente ha già il trasbordo parziale del formulario figlio ${numero}, che in WasteFlow è annullato: ` +
            "quella quantità risulta uscita dal formulario d'origine. Nessun nuovo formulario è stato creato e " +
            "nessuna operazione è stata inviata. Controlla presso l'ente la quantità residua: per trasbordare " +
            'un’altra parte ripeti il trasbordo con la sola quantità rimasta; se quel trasbordo non doveva ' +
            "esserci, annullalo presso l'ente."
        )
      }
      if (esame.daConfermare) daChiedere.push({ numero, esame })
    }
    if (daChiedere.length === 0) return () => null

    return () => {
      // Una domanda alla volta: l'impronta comprende tutti i tentativi aperti.
      const [{ numero, esame }, ...altri] = daChiedere
      const tentativo = esigiConferma({
        storico,
        rule: 'TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE',
        cosa: `il trasbordo parziale del formulario figlio ${numero}, poi annullato in WasteFlow`,
        oraPressoEnte: "ora l'ente non lo mostra fra i trasbordi parziali del formulario.",
        ancoraInElaborazione: esame.ancoraInElaborazione,
        tentativo: esame.daConfermare as EventoFirRentri,
        voci: [
          ...esame.trasbordi.map(t => `${t.numeroFir}:${t.firmato ? 1 : 0}`),
          ...altri.map(a => (a.esame.daConfermare as EventoFirRentri).id),
        ],
        conferma: comando.reinvioConfermato,
        illeggibili: esame.illeggibili,
      })
      this.logger.info('Nuovo trasbordo parziale confermato dopo un invio senza esito', {
        firId: origine.id,
        tenantId,
        utenteId,
        tentativo,
      })
      return tentativo
    }
  }

  /** Un invio successivo non rifiutato porta la traccia della conferma di quel tentativo (storico dal piu' recente). */
  private confermaGiaUsata(storico: readonly EventoFirRentri[], tentativo: string): boolean {
    const successivo = storico.find(r => tentativoSostituito(r) === tentativo)
    return !!successivo && successivo.esito !== 'RIFIUTATA'
  }

  /** Un figlio non ancora dichiarato sull'origine blocca un nuovo trasbordo: si porta avanti quello. */
  private async verificaNessunFiglioPendente(
    origine: FIR,
    tenantId: string,
    figli: { firId: string; numeroFirRentri: string | null; numeroProgressivo: string | null }[]
  ): Promise<void> {
    if (figli.length === 0) return
    const dettaglio = await this.rentriApiClient.leggiFormulario(
      tenantId,
      origine.rentriNumeroFir as string
    )
    const dichiarati = trasbordiDelDettaglio(dettaglio.dati_trasbordi_parziali)
    const pendente = figli.find(
      f =>
        !f.numeroFirRentri ||
        !dichiarati.some(d => stessoNumeroFir(d.numeroFir, f.numeroFirRentri as string))
    )
    if (pendente) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_FIGLIO_NON_DICHIARATO',
        `Un trasbordo parziale precedente (formulario figlio ${pendente.numeroProgressivo ?? pendente.firId}) ` +
          'non risulta ancora dichiarato presso l’ente: portalo a termine con «Riprova» prima di dichiararne un altro. ' +
          'Nessun nuovo formulario figlio è stato creato.'
      )
    }
  }

  private validaCausale(causale: unknown): string {
    const pulita = typeof causale === 'string' ? causale.trim() : ''
    if (pulita === '') {
      throw this.nonValido('Indica la causale del trasbordo: non può essere vuota.')
    }
    if (pulita.length > LIMITE_CAUSALE_TRASBORDO) {
      throw this.nonValido(
        `La causale può avere al massimo ${LIMITE_CAUSALE_TRASBORDO} caratteri (ne ha ${pulita.length}).`
      )
    }
    return pulita
  }

  /**
   * La parte trasbordata deve essere un numero positivo con al massimo 2 decimali (come la quantita' del FIR), e
   * lasciare sull'origine una quantita' positiva dopo i trasbordi gia' fatti.
   */
  private validaQuantita(origine: FIR, trasbordata: number, giaTrasbordato: number): void {
    if (typeof trasbordata !== 'number' || !Number.isFinite(trasbordata) || trasbordata <= 0) {
      throw this.nonValido('La quantità trasbordata deve essere un numero maggiore di zero.')
    }
    if (arrotonda2(trasbordata) !== trasbordata) {
      throw this.nonValido('La quantità trasbordata può avere al massimo 2 decimali.')
    }
    const disponibile = arrotonda2(origine.rifiuto.quantita.valore - giaTrasbordato)
    if (trasbordata >= disponibile) {
      throw this.nonValido(
        `La quantità trasbordata (${trasbordata} ${origine.rifiuto.quantita.unitaMisura}) deve essere minore di quella che resta sul formulario d'origine (${disponibile}): ` +
          'se passa tutto il carico si tratta di un trasbordo totale.'
      )
    }
    try {
      traduciQuantita(arrotonda2(disponibile - trasbordata), origine.rifiuto.quantita.unitaMisura)
    } catch (errore) {
      if (errore instanceof ValoreNonTraducibilePerRentriError) {
        throw this.nonValido(errore.message)
      }
      throw errore
    }
  }

  private async leggiOrigine(firId: string, tenantId: string): Promise<FIR> {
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
        "Questo FIR non è ancora legato a un formulario RENTRI: non c'è nessun formulario da cui trasbordare una parte del carico."
      )
    }
    return fir
  }

  private async rileggi(firId: string, tenantId: string): Promise<FIR> {
    const fir = await this.firRepository.findById(firId)
    if (!fir || fir.tenantId !== tenantId) throw DomainException.notFound('FIR', firId)
    return fir
  }

  /** Come le rotte (`@RichiedeModulo('rentri')`): senza il modulo nessuna scrittura sull'ente. */
  private async verificaModulo(tenantId: string): Promise<void> {
    if (!(await this.moduli.moduliAttivi(tenantId)).includes('rentri')) {
      throw DomainException.businessRuleViolation(
        'MODULO_NON_ATTIVO',
        "Il modulo RENTRI non è attivo per l'azienda: il trasbordo parziale non può essere inviato."
      )
    }
  }

  /** Il CF del tenant deve essere di un trasportatore del FIR (principale o aggiuntivo), altrimenti 409. */
  private async verificaTenantTrasportatore(fir: FIR, tenantId: string): Promise<void> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { codiceFiscale: true },
    })
    if (!tenant?.codiceFiscale) {
      throw DomainException.businessRuleViolation(
        'CF_TENANT_MANCANTE',
        "Codice fiscale dell'azienda non configurato: impossibile dichiarare un trasbordo parziale. " +
          'Configuralo nei dati anagrafici del tenant.'
      )
    }
    const cf = normalizzaCodiceFiscaleSoggetto(tenant.codiceFiscale)
    const soggetti = [fir.trasportatore, ...fir.trasportatoriAggiuntivi]
    const presente = soggetti.some(
      s =>
        s &&
        [s.codiceFiscale, s.partitaIva].some(
          valore => valore && normalizzaCodiceFiscaleSoggetto(valore) === cf
        )
    )
    if (!presente) {
      throw DomainException.businessRuleViolation(
        'TRASBORDO_PARZIALE_SOGGETTO_NON_NEL_FIR',
        `Il codice fiscale della tua azienda (${cf}) non compare fra i trasportatori di questo formulario: ` +
          'il trasbordo parziale lo può dichiarare solo il trasportatore che ha in carico il rifiuto.'
      )
    }
  }

  /**
   * L'ultimo trasbordo NOSTRO accettato dall'ente e non ancora firmato, dallo storico locale. `null` se l'ultimo
   * accettato e' gia' stato firmato o se un reset/rollback ha cambiato cio' che c'e' presso l'ente.
   */
  private async trasbordoInSospeso(
    tenantId: string,
    firId: string
  ): Promise<EventoFirRentri | null> {
    const storico = await this.eventi.elenca(tenantId, firId) // dal piu' recente
    for (const e of storico) {
      if (e.operazione === OPERAZIONE_FIRMA && e.esito === 'ACCETTATA') return null
      if (OPERAZIONI_CHE_AZZERANO.includes(e.operazione) && e.esito === 'ACCETTATA') return null
      if (e.operazione === OPERAZIONE_INVIO && e.esito === 'ACCETTATA') return e
    }
    return null
  }

  private async firmaDopoInvio(
    comando: Pick<
      ComandoTrasbordoParziale,
      | 'firId'
      | 'tenantId'
      | 'utenteId'
      | 'correlationId'
      | 'attesaMassimaMs'
      | 'intervalloPollingMs'
    >
  ): Promise<EsitoFirmaTrasbordoParziale> {
    try {
      return await this.firma({
        firId: comando.firId,
        tenantId: comando.tenantId,
        utenteId: comando.utenteId,
        correlationId: comando.correlationId,
        attesaMassimaMs: comando.attesaMassimaMs,
        intervalloPollingMs: comando.intervalloPollingMs,
      })
    } catch (errore) {
      const codice =
        errore instanceof DomainException
          ? (errore.metadata?.rule as string | undefined)
          : undefined
      this.logger.warn('Firma del trasbordo parziale RENTRI non completata', {
        firId: comando.firId,
        tenantId: comando.tenantId,
        codice,
        causa: errore instanceof Error ? errore.message : String(errore),
      })
      return {
        esito: 'DA_COMPLETARE',
        ...(codice && { codice }),
        avviso:
          `${AVVISO_FIRMA_RENTRI_DA_COMPLETARE}: il trasbordo parziale è stato registrato ma la firma non è andata a buon fine, ` +
          'puoi riprovare da «Firma il trasbordo parziale».',
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Prenotazione
  // ---------------------------------------------------------------------------------------------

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
          "C'è una richiesta di firma in attesa, o un altro trasbordo parziale in invio, su questo formulario: " +
            'confermala sul telefono, annullala o attendi qualche secondo prima di dichiarare un trasbordo parziale.'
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
        scadenza: new Date(Date.now() + DURATA_PRENOTAZIONE_TRASBORDO_MS),
        utenteId: utenteId ?? null,
      })
    } catch (errore) {
      if (errore instanceof SessioneFirmaGiaApertaError) {
        throw DomainException.businessRuleViolation(
          'SESSIONE_FIRMA_IN_CORSO',
          'Un altro trasbordo parziale su questo formulario è appena partito: attendi qualche secondo e controlla lo storico.'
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
        'invio trasbordo parziale concluso'
      )
    } catch (errore) {
      this.logger.warn('Rilascio della prenotazione del trasbordo parziale non riuscito', {
        sessioneId: prenotazione.id,
        causa: errore instanceof Error ? errore.message : String(errore),
      })
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Errori
  // ---------------------------------------------------------------------------------------------

  private nonValido(messaggio: string): DomainException {
    return DomainException.businessRuleViolation('TRASBORDO_PARZIALE_NON_VALIDO', messaggio)
  }

  private dAltroSoggetto(motivo: string): DomainException {
    return DomainException.businessRuleViolation(
      'TRASBORDO_PARZIALE_DI_ALTRO_SOGGETTO',
      `${motivo} Nessuna firma è stata richiesta.`
    )
  }

  private inVerifica(motivo: string): DomainException {
    return DomainException.businessRuleViolation(
      'TRASBORDO_PARZIALE_IN_VERIFICA',
      `${motivo} Nessuna operazione è stata inviata.`
    )
  }

  /**
   * Esito ignoto (rete, timeout, 5xx): non e' un errore del server ne' un rifiuto, e' uno stato da verificare.
   * 409 dedicato (mai un 500 generico). La riga INCERTA e' gia' nello storico: al prossimo «Riprova» la
   * riconciliazione legge il formulario presso l'ente PRIMA di inviare qualunque cosa, quindi non si duplica.
   */
  private esitoIncerto(figlioId: string): DomainException {
    return DomainException.businessRuleViolation(
      'TRASBORDO_PARZIALE_ESITO_INCERTO',
      'Non sappiamo se l’ente ha registrato il trasbordo parziale (nessuna risposta o esito non arrivato). ' +
        'WasteFlow non lo reinvia da solo: il formulario figlio è già stato creato (id ' +
        `${figlioId}) e resta legato all'origine. Attendi qualche minuto e usa «Riprova»: WasteFlow controlla ` +
        'prima con l’ente, senza duplicare nulla. Nessuna firma è stata richiesta.'
    )
  }

  /** L'origine rifiuta: il figlio resta, con l'avviso «trasbordo non dichiarato». */
  private rifiutato(
    numeroOrigine: string,
    numeroFiglio: string,
    dettaglio: string
  ): DomainException {
    return DomainException.businessRuleViolation(
      'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO',
      `L'ente ha rifiutato il trasbordo parziale del formulario ${numeroOrigine}` +
        (dettaglio ? `: ${dettaglio}` : '.') +
        ` Trasbordo non dichiarato: il formulario figlio ${numeroFiglio} resta creato e legato all'origine. ` +
        'Correggi il problema e usa «Riprova» sul figlio, senza crearne un altro.'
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
      fir.applyRentriStato(statoEnte.stato_formulario, correlationId)
      await this.firRepository.save(fir)
      return statoEnte.stato_formulario
    } catch (errore) {
      this.logger.warn('Rilettura dello stato RENTRI non riuscita dopo il trasbordo parziale', {
        firId: fir.id,
        tenantId,
        numeroFir,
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

// -------------------------------------------------------------------------------------------------
// Funzioni pure
// -------------------------------------------------------------------------------------------------

function arrotonda2(valore: number): number {
  return Math.round(Number((valore * 100).toPrecision(15))) / 100
}

/** Il contratto ammette separatori fra le parti del numero: due scritture della STESSA vidimazione coincidono. */
function normalizzaNumero(numero: string): string {
  return numero.replace(/[\s\-/_]/g, '').toUpperCase()
}

function stessoNumeroFirOpt(a: string | null, b: string): boolean {
  return a !== null && stessoNumeroFir(a, b)
}

/** `numero_fir` del corpo inviato (payload dello storico), se c'e'. */
function numeroDaPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const numero = (payload as { numero_fir?: unknown; numeroFirFiglio?: unknown }).numero_fir
  if (typeof numero === 'string' && numero.trim() !== '') return numero
  const legame = (payload as { numeroFirFiglio?: unknown }).numeroFirFiglio
  return typeof legame === 'string' && legame.trim() !== '' ? legame : null
}

/**
 * `DettaglioFormulario.dati_trasbordi_parziali` (`DatiTrasbordoParzialeResultModel[]`), letto con prudenza: una
 * voce senza `numero_fir` si scarta, `dati_firma` assente o `null` = non firmato.
 */
function trasbordiDelDettaglio(dati: unknown[] | null | undefined): TrasbordoDellEnte[] {
  if (!Array.isArray(dati)) return []
  const risultato: TrasbordoDellEnte[] = []
  for (const voce of dati) {
    if (!voce || typeof voce !== 'object') continue
    const { numero_fir, dati_firma } = voce as Record<string, unknown>
    if (typeof numero_fir !== 'string' || numero_fir.trim() === '') continue
    risultato.push({
      numeroFir: numero_fir,
      firmato: dati_firma !== null && dati_firma !== undefined,
    })
  }
  return risultato
}
