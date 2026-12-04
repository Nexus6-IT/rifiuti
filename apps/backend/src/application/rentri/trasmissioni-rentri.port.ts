/**
 * Registro locale delle trasmissioni dei dati dei FIR con rifiuti pericolosi verso l'ente (FIR in viaggio, P12).
 * Una riga per tentativo: `ESTRATTA` (i dati sono stati estratti dall'xFIR, la trasmissione non e' ancora partita),
 * `TRASMESSA` (l'ente ha risposto con l'identificativo), `ANNULLATA` (annullata dall'utente o sostituita da una
 * trasmissione successiva), `ERRORE`. Per FIR e unita' locale al piu' una `TRASMESSA`: una nuova trasmissione annulla
 * e sostituisce la precedente, come fa l'ente (formulari.yaml r. 5302).
 */

export type StatoTrasmissione = 'ESTRATTA' | 'TRASMESSA' | 'ANNULLATA' | 'ERRORE'

export const STATI_TRASMISSIONE: readonly StatoTrasmissione[] = [
  'ESTRATTA',
  'TRASMESSA',
  'ANNULLATA',
  'ERRORE',
]

export interface TrasmissioneRentri {
  id: string
  tenantId: string
  firId: string
  numeroFir: string
  numIscrSito: string
  /** Unita' locale del produttore, se la trasmissione e' del primo trasportatore per suo conto. */
  numIscrSitoProduttore: string | null
  /** Identificativo assegnato dall'ente. */
  identificativoEnte: string | null
  transazioneEstrazioneId: string | null
  stato: StatoTrasmissione
  xfirSha256: string | null
  codiceEer: string | null
  /** Trasmissione che ha preso il posto di questa (solo se `ANNULLATA` per sostituzione). */
  sostituitaDaId: string | null
  errore: string | null
  utenteId: string | null
  trasmessaIl: Date | null
  annullataIl: Date | null
  creataIl: Date
  aggiornataIl: Date
}

export interface NuovaTrasmissione {
  firId: string
  numeroFir: string
  numIscrSito: string
  numIscrSitoProduttore?: string | null
  transazioneEstrazioneId?: string | null
  xfirSha256?: string | null
  codiceEer?: string | null
  utenteId?: string | null
}

export interface FiltriTrasmissioni {
  firId?: string
  numeroFir?: string
  stato?: StatoTrasmissione
  /** Trasmissioni create da questa data (inclusa). */
  da?: Date
  /** Trasmissioni create fino a questa data (esclusa). */
  a?: Date
  /** Pagina da 1. */
  pagina?: number
  /** Righe per pagina (1-200). */
  perPagina?: number
}

export interface PaginaTrasmissioni {
  righe: TrasmissioneRentri[]
  totale: number
  pagina: number
  perPagina: number
}

export abstract class ITrasmissioniRentriRepository {
  /** Registra l'estrazione dei dati: nasce `ESTRATTA`, senza identificativo dell'ente. */
  abstract creaEstratta(tenantId: string, dati: NuovaTrasmissione): Promise<TrasmissioneRentri>
  /**
   * L'ente ha accettato la trasmissione: la riga diventa `TRASMESSA` e, nella stessa transazione, la `TRASMESSA`
   * precedente dello stesso FIR e della stessa unita' locale diventa `ANNULLATA` con `sostituitaDaId`. `null` se la
   * riga non c'e' o non e' piu' `ESTRATTA`.
   */
  abstract segnaTrasmessa(
    tenantId: string,
    id: string,
    identificativoEnte: string
  ): Promise<TrasmissioneRentri | null>
  /**
   * La trasmissione non e' andata a buon fine: `ERRORE` con il motivo. Una riga gia' `TRASMESSA` non si tocca.
   * `identificativoEnte`, se noto, si conserva: l'ente ha accettato ma il registro non e' riuscito a promuovere la riga.
   */
  abstract segnaErrore(
    tenantId: string,
    id: string,
    motivo: string,
    identificativoEnte?: string
  ): Promise<TrasmissioneRentri | null>
  /** L'ente ha annullato la trasmissione: `ANNULLATA`. `null` se la riga non c'e' o non e' `TRASMESSA`. */
  abstract segnaAnnullata(tenantId: string, id: string): Promise<TrasmissioneRentri | null>
  abstract leggi(tenantId: string, id: string): Promise<TrasmissioneRentri | null>
  /** La trasmissione in vigore (`TRASMESSA`) del FIR, se c'e' (di una sola unita' locale se indicata). */
  abstract inVigore(
    tenantId: string,
    firId: string,
    numIscrSito?: string
  ): Promise<TrasmissioneRentri | null>
  /** Tutte le righe del FIR, dalla piu' recente. */
  abstract elencaDelFir(tenantId: string, firId: string): Promise<TrasmissioneRentri[]>
  /** Elenco paginato con filtri, dalla piu' recente. */
  abstract elenca(tenantId: string, filtri: FiltriTrasmissioni): Promise<PaginaTrasmissioni>
}
