import type {
  RiallineamentoTipo,
  ServizioRentri,
} from '../../../../domain/rentri/continuita/codici'
import { stessoNumeroFir } from '../../../../domain/rentri/numero-fir'
import {
  CODICE_COPIA_DA_CONFERMARE,
  CODICE_COPIA_GIA_REGISTRATA,
  type StatoCopiaDifferita,
} from '../copie-differite/copia-differita'
import { copiaDifferitaAutomaticaAttiva } from '../copie-differite/copie-differite-automatica-attiva'
import type { EsitoCaricamentoScansione } from '../copie-differite/esito-caricamento-scansione'
import type { VoceEsecuzione } from './esecuzione-riallineamento.repository'

/**
 * Esecutori delle voci di riallineamento (K8b, piano §5.2 e §5.3).
 *
 * Un esecutore non parla mai con l'ente da solo: passa dalle porte (`PorteRiallineamento`), che il modulo collega ai
 * casi d'uso e ai client esistenti. Nessun esecutore crea un formulario digitale: i FIR emessi in continuita' sono
 * cartacei e restano tali (Q2 = opzione 1), e le voci di un FIR cartaceo non hanno un esecutore automatico.
 *
 * Quali voci sono automatiche (hanno un esecutore):
 * - `FIR_DIGITALE_DA_VERIFICARE`: verifica presso l'ente con il numero vidimato, adozione se c'e' (servizio FORMULARI);
 * - `TRASMISSIONE_REGISTRO`: il registro non deve avere annotazioni da trasmettere (servizio DATI_REGISTRI).
 * - `COPIA_CARTACEA`: automatica SOLO con `RENTRI_COPIA_DIFFERITA_AUTOMATICA=true` (pila 14, P3a; L4 e L6 aperti):
 *   carica la scansione salvata in continuita'. Con l'interruttore spento e' a gesto («Carica la scansione salvata»).
 * Le altre sono a gesto e non si eseguono mai in automatico: `TRASMISSIONE_PERICOLOSO` (di un FIR cartaceo, finche' il
 * punto L9 del piano e' aperto), `NUMERO_DA_ANNULLARE` (L7), `OPERAZIONE_SOSPESA`. Per le voci a gesto
 * resta solo il controllo locale (`controlliLocali`): una copia gia' registrata la chiude, un FIR annullato la rende
 * non dovuta.
 */

/** Stato locale di un FIR digitale come serve alla verifica. */
export interface StatoFirDigitale {
  status: string
  syncStatus: string
  numeroFir: string | null
  /** Numero di una proposta di legame in attesa di conferma (modalita' IBRIDA), se c'e'. */
  numeroProposto: string | null
  /** Modalita' di legame dell'azienda: in MANUALE la sync non riparte senza un clic. */
  modalita: 'MANUALE' | 'AUTOMATICA' | 'IBRIDA'
  transazioneInAttesa: string | null
  syncAvviatoAt: Date | null
  erroreCodice: string | null
  /** Numero vidimato consumato dalla scorta per questo FIR, se c'e'. */
  numeroVidimato: string | null
}

/** Cio' che gli esecutori possono chiedere: una porta per ogni cosa che esce dal database o va all'ente. */
export interface PorteRiallineamento {
  leggiFirDigitale(tenantId: string, firId: string): Promise<StatoFirDigitale | null>
  /** `true` se il FIR e' annullato (qualunque FIR, digitale o cartaceo). */
  firAnnullato(tenantId: string, firId: string): Promise<boolean>
  /** Lettura per numero presso l'ente (`GET /{numero_fir}`): `false` se l'ente risponde 404. */
  formularioPressoEnte(tenantId: string, numeroFir: string): Promise<boolean>
  /**
   * Lega il FIR al formulario trovato (stessi metodi di dominio della sync e della riconciliazione). `false` = il FIR
   * non e' piu' adottabile (cambiato nel frattempo, sync in corso o gia' legata): non si e' scritto nulla.
   */
  adottaFormulario(tenantId: string, firId: string, numeroFir: string): Promise<boolean>
  /** Una copia del FIR cartaceo caricata da noi e registrata presso l'ente (non un esito incerto). */
  copiaCartaceaRegistrata(tenantId: string, firId: string): Promise<boolean>
  /** La scansione salvata in continuita' piu' recente non annullata del FIR (pila 14, P3a), o `null`. Mai il file. */
  scansioneDifferita(
    tenantId: string,
    firId: string
  ): Promise<{ id: string; stato: StatoCopiaDifferita } | null>
  /**
   * Carica all'ente la scansione salvata (stesso caso d'uso del clic dell'utente). Non lancia: l'esito porta un codice e
   * un messaggio FISSI (mai il testo dell'errore: potrebbe contenere il file).
   */
  caricaScansioneDifferita(
    tenantId: string,
    scansioneId: string
  ): Promise<EsitoCaricamentoScansione>
  /** Annulla la scansione in attesa del FIR e ne cancella il file (FIR annullato). */
  annullaScansioniDifferite(tenantId: string, firId: string): Promise<void>
  /**
   * La copia del FIR e' registrata: se la scansione salvata e' lo STESSO file la si chiude (`CARICATA`, file
   * cancellato). Una scansione con un altro file resta all'utente.
   */
  chiudiScansioneGiaRegistrata(tenantId: string, firId: string): Promise<void>
  /** Annotazioni del registro ancora da trasmettere (o in invio) nate fino alla chiusura dell'ultimo periodo. */
  annotazioniDaTrasmettere(tenantId: string, registroId: string): Promise<number>
  /** Fra quelle da trasmettere, le righe ferme in uno stato che chiede una persona (rifiutata, non trasmissibile, incerta). */
  annotazioniDaPersona(tenantId: string, registroId: string): Promise<number>
  /** Un giro di trasmissione del registro (caso d'uso F2-9, rispetta l'interruttore degli invii). */
  trasmettiRegistro(tenantId: string, registroId: string): Promise<void>
  /** Gli invii del registro sono accesi (`RENTRI_REGISTRO_INVII_ATTIVI`)? */
  inviiRegistroAttivi(): boolean
}

export interface ContestoEsecuzione {
  tenantId: string
  voce: VoceEsecuzione
}

/** Esito di un esecutore: lo traduce in stato della voce `EseguiVoceUseCase`. */
export type EsitoEsecuzione =
  | { tipo: 'FATTA'; prova: string }
  | { tipo: 'FATTA_ALTROVE'; prova: string }
  | { tipo: 'NON_DOVUTA'; motivo: string }
  /** Niente da fare adesso (in attesa di altro): la voce torna `DA_FARE`, senza contare un errore. */
  | { tipo: 'RIMANDATA'; motivo: string }
  /** Errore: un tentativo in piu'; `definitivo` manda la voce `IN_ERRORE` subito. */
  | { tipo: 'ERRORE'; codice: string; messaggio: string; definitivo?: boolean }

export interface EsecutoreVoce {
  /** Il servizio dell'ente da cui dipende: l'esecuzione aspetta che sia `OPERATIVO`. */
  readonly servizio: ServizioRentri
  esegui(contesto: ContestoEsecuzione): Promise<EsitoEsecuzione>
}

/** Chiusura decisa senza chiamare l'ente. */
export type ChiusuraLocale = Extract<EsitoEsecuzione, { tipo: 'FATTA' | 'NON_DOVUTA' }>

export type ControlloLocale = (
  contesto: ContestoEsecuzione,
  porte: PorteRiallineamento
) => Promise<ChiusuraLocale | null>

/** FIR annullato dopo la nascita della voce: non e' piu' dovuta (§5.3), tranne `NUMERO_DA_ANNULLARE`. */
const firAnnullatoNonDovuta: ControlloLocale = async ({ tenantId, voce }, porte) =>
  (await porte.firAnnullato(tenantId, voce.oggettoId))
    ? { tipo: 'NON_DOVUTA', motivo: 'FIR annullato dopo la nascita della voce' }
    : null

/**
 * Controlli che valgono per ogni voce, anche a gesto, e non toccano l'ente. Tipi assenti = nessun controllo
 * (`NUMERO_DA_ANNULLARE` non si chiude da solo ma scarta la scansione salvata; `OPERAZIONE_SOSPESA` non ha controlli).
 */
export const CONTROLLI_LOCALI: Readonly<Partial<Record<RiallineamentoTipo, ControlloLocale>>> = {
  TRASMISSIONE_PERICOLOSO: firAnnullatoNonDovuta,
  // FIR annullato in continuita': la voce di copia non nasce (nasce questa), ma la scansione salvata non serve piu':
  // si annulla e il file si cancella. La voce resta a gesto (L7): nessuna chiusura.
  NUMERO_DA_ANNULLARE: async ({ tenantId, voce }, porte) => {
    await porte.annullaScansioniDifferite(tenantId, voce.oggettoId)
    return null
  },
  COPIA_CARTACEA: async (contesto, porte) => {
    const annullato = await firAnnullatoNonDovuta(contesto, porte)
    if (annullato) {
      // Un FIR annullato non ha piu' una copia da caricare: la scansione salvata si scarta e il file si cancella.
      await porte.annullaScansioniDifferite(contesto.tenantId, contesto.voce.oggettoId)
      return annullato
    }
    // «La lettura delle copie registrate la trova gia' fatta»: l'utente (o l'«Aggiorna») l'ha gia' caricata.
    if (await porte.copiaCartaceaRegistrata(contesto.tenantId, contesto.voce.oggettoId)) {
      await porte.chiudiScansioneGiaRegistrata(contesto.tenantId, contesto.voce.oggettoId)
      return { tipo: 'FATTA', prova: "Copia cartacea gia' registrata presso l'ente" }
    }
    // La scansione salvata in continuita' e' gia' stata caricata (anche con il clic, a interruttore spento).
    const scansione = await porte.scansioneDifferita(contesto.tenantId, contesto.voce.oggettoId)
    return scansione?.stato === 'CARICATA'
      ? { tipo: 'FATTA', prova: "Scansione salvata in continuita' caricata presso l'ente" }
      : null
  },
}

/** Fallimenti dopo i quali il formulario potrebbe esistere gia' presso l'ente: si cerca. */
const CODICI_DA_VERIFICARE: ReadonlySet<string> = new Set([
  'RENTRI_TRASMISSIONE_INCERTA',
  'RENTRI_MISSING_NUMERO_FIR',
  'RENTRI_ESITO_NON_ACQUISITO',
])

/** Fallimenti dopo i quali l'ente non ha creato nulla e non lo fara' senza un intervento dell'utente. */
const CODICI_RIFIUTO_DEFINITIVO: ReadonlySet<string> = new Set([
  'RENTRI_VALIDATION_ERROR',
  'RENTRI_FORBIDDEN',
  'RENTRI_CERTIFICATO_MANCANTE',
])

/** Serve una persona: non e' un errore tecnico, ma la voce deve arrivare in IN_ERRORE perche' l'utente la veda. */
export const CODICE_RICHIEDE_INTERVENTO = 'RIALLINEAMENTO_RICHIEDE_INTERVENTO'

/**
 * `FIR_DIGITALE_DA_VERIFICARE`: un FIR digitale rimasto incerto alla chiusura.
 * - risolto in locale (legato e senza transazione aperta): `FATTA_ALTROVE`;
 * - in corso (sync viva) o in attesa di ritentativo: `RIMANDATA` (la sync lo gestisce da sola);
 * - numero attribuito diverso da quello vidimato: `IN_ERRORE` con `RENTRI_NUMERO_FIR_DIVERSO` (regola del 28/11);
 * - ricerca presso l'ente con il numero vidimato: se il formulario c'e' si adotta e la voce e' `FATTA`; se non c'e',
 *   o non c'e' un numero da cercare, serve una persona (`IN_ERRORE` definitivo): MAI una nuova creazione.
 */
export class VerificaFirDigitaleEsecutore implements EsecutoreVoce {
  readonly servizio = 'FORMULARI' as const

  constructor(private readonly porte: PorteRiallineamento) {}

  async esegui({ tenantId, voce }: ContestoEsecuzione): Promise<EsitoEsecuzione> {
    const fir = await this.porte.leggiFirDigitale(tenantId, voce.oggettoId)
    if (!fir) {
      return {
        tipo: 'ERRORE',
        codice: 'RENTRI_FIR_NON_TROVATO',
        messaggio: 'FIR non trovato',
        definitivo: true,
      }
    }
    if (fir.erroreCodice === 'RENTRI_NUMERO_FIR_DIVERSO') {
      return this.numeroDiverso(
        "L'ente ha attribuito un numero diverso da quello vidimato: verificare sul portale RENTRI"
      )
    }
    const incerto =
      CODICI_DA_VERIFICARE.has(fir.erroreCodice ?? '') ||
      fir.syncStatus === 'SYNCING' ||
      fir.transazioneInAttesa !== null

    // L'annullo locale non scioglie l'incertezza: il formulario puo' esistere presso l'ente e restare orfano (I5).
    if (fir.status === 'CANCELLED') {
      const numero = fir.numeroFir ?? fir.numeroVidimato
      if (!incerto || !numero) {
        return { tipo: 'NON_DOVUTA', motivo: 'FIR annullato dopo la nascita della voce' }
      }
      return (await this.porte.formularioPressoEnte(tenantId, numero))
        ? {
            tipo: 'ERRORE',
            codice: 'RENTRI_FORMULARIO_PRESENTE_FIR_ANNULLATO',
            messaggio: `Il FIR e' annullato in locale ma l'ente ha il formulario ${numero}: annullarlo sul portale RENTRI`,
            definitivo: true,
          }
        : { tipo: 'NON_DOVUTA', motivo: "FIR annullato; nessun formulario presso l'ente" }
    }

    // Il numero effettivo del FIR (legato o proposto) deve coincidere con quello vidimato, in ogni stato (M8).
    const effettivo = fir.numeroFir ?? fir.numeroProposto
    if (effettivo && fir.numeroVidimato && !stessoNumeroFir(fir.numeroVidimato, effettivo)) {
      return this.numeroDiverso(
        "Il numero del FIR e' diverso da quello vidimato: verificare sul portale RENTRI"
      )
    }

    switch (fir.syncStatus) {
      case 'SYNCED':
        // Mai un'adozione su un FIR gia' trasmesso (I1): legato = risolto; proposta in attesa = serve la conferma.
        if (fir.numeroFir && !fir.transazioneInAttesa) {
          return {
            tipo: 'FATTA_ALTROVE',
            prova: `FIR gia' legato all'ente col numero ${fir.numeroFir}`,
          }
        }
        return {
          tipo: 'RIMANDATA',
          motivo: fir.numeroProposto
            ? 'Proposta di legame in attesa di conferma'
            : 'Esito della trasmissione da chiudere',
        }
      case 'SYNCING':
        // Lo stallo e' della sync (lo porta a INCERTA): niente adozione in corsa con la sua ripresa (I3).
        return { tipo: 'RIMANDATA', motivo: 'Trasmissione in corso' }
      case 'PENDING':
        return fir.modalita === 'MANUALE'
          ? this.richiedeIntervento(
              "Il FIR non e' ancora stato trasmesso: in modalita' manuale serve «Trasmetti a RENTRI»"
            )
          : { tipo: 'RIMANDATA', motivo: 'In attesa della prima trasmissione' }
      case 'FAILED':
      case 'PERMANENTLY_FAILED':
        break
      default:
        return { tipo: 'RIMANDATA', motivo: `Stato di trasmissione ${fir.syncStatus}` }
    }

    // FAILED / PERMANENTLY_FAILED (lo stato reale dei fallimenti non ritentabili e del quinto tentativo).
    if (!CODICI_DA_VERIFICARE.has(fir.erroreCodice ?? '')) {
      if (CODICI_RIFIUTO_DEFINITIVO.has(fir.erroreCodice ?? '')) {
        return {
          tipo: 'NON_DOVUTA',
          motivo: "Trasmissione rifiutata dall'ente: nessun formulario da verificare",
        }
      }
      // Errore transitorio: se la sync ritenta (FAILED) tocca a lei; a tentativi finiti si cerca presso l'ente.
      if (fir.syncStatus === 'FAILED') {
        return { tipo: 'RIMANDATA', motivo: 'In attesa del ritentativo automatico' }
      }
    }

    const numero = fir.numeroFir ?? fir.numeroVidimato
    if (!numero) {
      return {
        tipo: 'ERRORE',
        codice: 'RENTRI_NESSUN_NUMERO_DA_CERCARE',
        messaggio: 'Nessun numero vidimato da cercare presso l’ente: verificare sul portale RENTRI',
        definitivo: true,
      }
    }
    if (!(await this.porte.formularioPressoEnte(tenantId, numero))) {
      return {
        tipo: 'ERRORE',
        codice: 'RENTRI_FORMULARIO_NON_TROVATO',
        messaggio: `L'ente non ha un formulario col numero ${numero}: verificare sul portale RENTRI prima di riaprire la trasmissione`,
        definitivo: true,
      }
    }
    if (!(await this.porte.adottaFormulario(tenantId, voce.oggettoId, numero))) {
      return { tipo: 'RIMANDATA', motivo: 'Il FIR e cambiato durante la verifica: si riprova' }
    }
    return { tipo: 'FATTA', prova: `Formulario ${numero} trovato presso l'ente e adottato` }
  }

  private numeroDiverso(messaggio: string): EsitoEsecuzione {
    return {
      tipo: 'ERRORE',
      codice: 'RENTRI_NUMERO_FIR_DIVERSO',
      messaggio,
      definitivo: true,
    }
  }

  private richiedeIntervento(messaggio: string): EsitoEsecuzione {
    return { tipo: 'ERRORE', codice: CODICE_RICHIEDE_INTERVENTO, messaggio }
  }
}

/**
 * `TRASMISSIONE_REGISTRO`: il lavoro lo fa il job F2-9 (e lo rifa il caso d'uso, idempotente per prenotazione). La voce
 * e' `FATTA` solo quando il registro non ha annotazioni da trasmettere nate fino alla chiusura dell'ultimo periodo
 * (contratto K8a: la voce aperta di un periodo assorbe quelle dei successivi).
 */
export class TrasmissioneRegistroEsecutore implements EsecutoreVoce {
  readonly servizio = 'DATI_REGISTRI' as const

  constructor(private readonly porte: PorteRiallineamento) {}

  async esegui({ tenantId, voce }: ContestoEsecuzione): Promise<EsitoEsecuzione> {
    const registroId = voce.oggettoId
    if ((await this.porte.annotazioniDaTrasmettere(tenantId, registroId)) === 0) {
      return { tipo: 'FATTA', prova: 'Nessuna annotazione da trasmettere nel registro' }
    }
    if (!this.porte.inviiRegistroAttivi()) {
      return { tipo: 'RIMANDATA', motivo: 'Invii del registro sospesi (interruttore)' }
    }
    await this.porte.trasmettiRegistro(tenantId, registroId)
    const restanti = await this.porte.annotazioniDaTrasmettere(tenantId, registroId)
    if (restanti === 0) return { tipo: 'FATTA', prova: 'Annotazioni trasmesse' }
    // Righe rifiutate, non trasmissibili o incerte: F2-9 non le ritrasmette da solo, serve una persona (I4).
    if ((await this.porte.annotazioniDaPersona(tenantId, registroId)) >= restanti) {
      return {
        tipo: 'ERRORE',
        codice: CODICE_RICHIEDE_INTERVENTO,
        messaggio:
          'Restano annotazioni rifiutate, non trasmissibili o dall’esito incerto: vanno verificate dal dettaglio del registro',
      }
    }
    return { tipo: 'RIMANDATA', motivo: 'Annotazioni ancora in coda o in attesa di esito' }
  }
}

/**
 * `COPIA_CARTACEA` (solo con `RENTRI_COPIA_DIFFERITA_AUTOMATICA=true`): la scansione del FIR cartaceo salvata in
 * continuita' si carica all'ente. Nessuna scansione salvata = serve una persona (`IN_ERRORE` definitivo: la copia si
 * carica dalla pagina RENTRI). Un errore del caricamento porta il codice e un messaggio fisso; i rifiuti sono
 * definitivi, i guasti si ritentano. Non decide mai che la copia valga come trasmissione nei termini (L4, L6).
 */
export class CopiaCartaceaDifferitaEsecutore implements EsecutoreVoce {
  readonly servizio = 'FORMULARI' as const

  constructor(private readonly porte: PorteRiallineamento) {}

  async esegui({ tenantId, voce }: ContestoEsecuzione): Promise<EsitoEsecuzione> {
    const scansione = await this.porte.scansioneDifferita(tenantId, voce.oggettoId)
    if (!scansione) {
      return {
        tipo: 'ERRORE',
        codice: CODICE_RICHIEDE_INTERVENTO,
        messaggio:
          "Nessuna scansione salvata in continuita': caricare la copia cartacea dalla pagina «Copie cartacee» di RENTRI",
        definitivo: true,
      }
    }
    if (scansione.stato === 'IN_CORSO') {
      return { tipo: 'RIMANDATA', motivo: 'Caricamento della scansione gia in corso' }
    }
    if (scansione.stato === 'CARICATA') {
      return { tipo: 'FATTA', prova: "Scansione salvata in continuita' gia' caricata" }
    }
    const esito = await this.porte.caricaScansioneDifferita(tenantId, scansione.id)
    if (esito.ok) {
      return { tipo: 'FATTA', prova: "Scansione salvata in continuita' caricata presso l'ente" }
    }
    // Registrata a mano dopo il controllo locale: la copia c'e', la voce e' fatta.
    // Anche quella non confermata dal nostro invio: la scansione resta salvata e la guarda l'utente.
    if (
      esito.codice === CODICE_COPIA_GIA_REGISTRATA ||
      esito.codice === CODICE_COPIA_DA_CONFERMARE
    ) {
      return { tipo: 'FATTA', prova: "Copia cartacea gia' registrata presso l'ente" }
    }
    return {
      tipo: 'ERRORE',
      codice: esito.codice,
      messaggio: esito.messaggio,
      definitivo: esito.definitivo,
    }
  }
}

/** Gli esecutori automatici, per tipo. Un tipo assente e' a gesto: il job non lo esegue mai. */
export type Esecutori = Readonly<Partial<Record<RiallineamentoTipo, EsecutoreVoce>>>

/**
 * `COPIA_CARTACEA` e' una proprieta' calcolata a ogni lettura (non enumerabile): l'interruttore si legge a ogni
 * chiamata, come gli altri (`SDI_INVII_ATTIVI`), e con l'interruttore spento il tipo e' a gesto come prima.
 */
export function creaEsecutori(porte: PorteRiallineamento): Esecutori {
  const esecutori: Partial<Record<RiallineamentoTipo, EsecutoreVoce>> = {
    FIR_DIGITALE_DA_VERIFICARE: new VerificaFirDigitaleEsecutore(porte),
    TRASMISSIONE_REGISTRO: new TrasmissioneRegistroEsecutore(porte),
  }
  const copia = new CopiaCartaceaDifferitaEsecutore(porte)
  Object.defineProperty(esecutori, 'COPIA_CARTACEA', {
    enumerable: false,
    get: () => (copiaDifferitaAutomaticaAttiva() ? copia : undefined),
  })
  return esecutori
}
