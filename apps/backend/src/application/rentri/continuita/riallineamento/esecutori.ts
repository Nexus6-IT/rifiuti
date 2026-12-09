import type {
  RiallineamentoTipo,
  ServizioRentri,
} from '../../../../domain/rentri/continuita/codici'
import { stessoNumeroFir } from '../../../../domain/rentri/numero-fir'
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
 * Le altre sono a gesto e non si eseguono mai in automatico: `TRASMISSIONE_PERICOLOSO` (di un FIR cartaceo, finche' il
 * punto L9 del piano e' aperto), `COPIA_CARTACEA`, `NUMERO_DA_ANNULLARE` (L7), `OPERAZIONE_SOSPESA`. Per le voci a gesto
 * resta solo il controllo locale (`controlliLocali`): una copia gia' registrata la chiude, un FIR annullato la rende
 * non dovuta.
 */

/** Stato locale di un FIR digitale come serve alla verifica. */
export interface StatoFirDigitale {
  status: string
  syncStatus: string
  numeroFir: string | null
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
  /** Lega il FIR al formulario trovato (stessi metodi di dominio della sync e della riconciliazione). */
  adottaFormulario(tenantId: string, firId: string, numeroFir: string): Promise<void>
  /** Una copia del FIR cartaceo caricata da noi e registrata presso l'ente (non un esito incerto). */
  copiaCartaceaRegistrata(tenantId: string, firId: string): Promise<boolean>
  /** Annotazioni del registro ancora da trasmettere (o in invio) nate fino alla chiusura dell'ultimo periodo. */
  annotazioniDaTrasmettere(tenantId: string, registroId: string): Promise<number>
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
 * (`NUMERO_DA_ANNULLARE` e `OPERAZIONE_SOSPESA` non si chiudono da soli).
 */
export const CONTROLLI_LOCALI: Readonly<Partial<Record<RiallineamentoTipo, ControlloLocale>>> = {
  TRASMISSIONE_PERICOLOSO: firAnnullatoNonDovuta,
  COPIA_CARTACEA: async (contesto, porte) => {
    const annullato = await firAnnullatoNonDovuta(contesto, porte)
    if (annullato) return annullato
    // «La lettura delle copie registrate la trova gia' fatta»: l'utente (o l'«Aggiorna») l'ha gia' caricata.
    return (await porte.copiaCartaceaRegistrata(contesto.tenantId, contesto.voce.oggettoId))
      ? { tipo: 'FATTA', prova: "Copia cartacea gia' registrata presso l'ente" }
      : null
  },
  FIR_DIGITALE_DA_VERIFICARE: firAnnullatoNonDovuta,
}

const SOGLIA_STALLO_MS = 15 * 60 * 1000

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

  constructor(
    private readonly porte: PorteRiallineamento,
    private readonly adesso: () => Date = () => new Date()
  ) {}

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
    if (fir.status === 'CANCELLED') {
      return { tipo: 'NON_DOVUTA', motivo: 'FIR annullato dopo la nascita della voce' }
    }
    if (fir.erroreCodice === 'RENTRI_NUMERO_FIR_DIVERSO') {
      return {
        tipo: 'ERRORE',
        codice: 'RENTRI_NUMERO_FIR_DIVERSO',
        messaggio:
          "L'ente ha attribuito un numero diverso da quello vidimato: verificare sul portale RENTRI",
        definitivo: true,
      }
    }
    if (fir.syncStatus === 'SYNCED' && fir.numeroFir && !fir.transazioneInAttesa) {
      if (fir.numeroVidimato && !stessoNumeroFir(fir.numeroVidimato, fir.numeroFir)) {
        return {
          tipo: 'ERRORE',
          codice: 'RENTRI_NUMERO_FIR_DIVERSO',
          messaggio:
            "Il numero del FIR legato all'ente e' diverso da quello vidimato: verificare sul portale RENTRI",
          definitivo: true,
        }
      }
      return {
        tipo: 'FATTA_ALTROVE',
        prova: `FIR gia' legato all'ente col numero ${fir.numeroFir}`,
      }
    }
    // Una sync viva o con un ritentativo previsto non si pesta: ci pensa il suo job.
    const stallato =
      !fir.syncAvviatoAt || this.adesso().getTime() - fir.syncAvviatoAt.getTime() > SOGLIA_STALLO_MS
    if (fir.syncStatus === 'SYNCING' && !stallato) {
      return { tipo: 'RIMANDATA', motivo: 'Trasmissione in corso' }
    }
    if (fir.syncStatus === 'PENDING') {
      return { tipo: 'RIMANDATA', motivo: 'In attesa della prima trasmissione' }
    }
    if (fir.syncStatus === 'FAILED' && !CODICI_DA_VERIFICARE.has(fir.erroreCodice ?? '')) {
      // Il rifiuto e' definitivo (contenuto, permessi, certificato): il formulario non c'e' e non c'e' nulla da
      // verificare; oppure e' un errore transitorio e il ritentativo e' della sync.
      return CODICI_RIFIUTO_DEFINITIVO.has(fir.erroreCodice ?? '')
        ? {
            tipo: 'NON_DOVUTA',
            motivo: "Trasmissione rifiutata dall'ente: nessun formulario da verificare",
          }
        : { tipo: 'RIMANDATA', motivo: 'In attesa del ritentativo automatico' }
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
    const presente = await this.porte.formularioPressoEnte(tenantId, numero)
    if (!presente) {
      return {
        tipo: 'ERRORE',
        codice: 'RENTRI_FORMULARIO_NON_TROVATO',
        messaggio: `L'ente non ha un formulario col numero ${numero}: verificare sul portale RENTRI prima di riaprire la trasmissione`,
        definitivo: true,
      }
    }
    await this.porte.adottaFormulario(tenantId, voce.oggettoId, numero)
    return { tipo: 'FATTA', prova: `Formulario ${numero} trovato presso l'ente e adottato` }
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
    return (await this.porte.annotazioniDaTrasmettere(tenantId, registroId)) === 0
      ? { tipo: 'FATTA', prova: 'Annotazioni trasmesse' }
      : { tipo: 'RIMANDATA', motivo: 'Annotazioni ancora in coda o in attesa di esito' }
  }
}

/** Gli esecutori automatici, per tipo. Un tipo assente e' a gesto: il job non lo esegue mai. */
export type Esecutori = Readonly<Partial<Record<RiallineamentoTipo, EsecutoreVoce>>>

export function creaEsecutori(porte: PorteRiallineamento): Esecutori {
  return {
    FIR_DIGITALE_DA_VERIFICARE: new VerificaFirDigitaleEsecutore(porte),
    TRASMISSIONE_REGISTRO: new TrasmissioneRegistroEsecutore(porte),
  }
}
