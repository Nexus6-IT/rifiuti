/**
 * Registro locale delle trasmissioni dei dati dei FIR con rifiuti pericolosi verso l'ente (FIR in viaggio, P12).
 * Una riga per tentativo: `ESTRATTA` (i dati sono stati estratti dall'xFIR, la trasmissione non e' ancora partita),
 * `TRASMESSA` (l'ente ha risposto con l'identificativo), `ANNULLATA` (annullata dall'utente o sostituita da una
 * trasmissione successiva), `ERRORE`. Per FIR e unita' locale al piu' una `TRASMESSA`: una nuova trasmissione annulla
 * e sostituisce la precedente, come fa l'ente (formulari.yaml r. 5302).
 */

/** Motivo registrato sulla riga `ESTRATTA` quando l'invio e' partito ma l'esito presso l'ente e' incerto. */
export const MOTIVO_ESITO_INCERTO = 'esito incerto'

/** Motivo con cui una riga incerta passa a `ERRORE` quando una trasmissione successiva dello stesso FIR riesce. */
export const MOTIVO_INCERTA_SUPERATA = 'esito incerto: superata da una trasmissione successiva'

export type StatoTrasmissione = 'ESTRATTA' | 'TRASMESSA' | 'ANNULLATA' | 'ERRORE'

/**
 * Entro questo tempo una riga `ESTRATTA` (estrazione in corso, o interrotta da poco) impedisce una seconda
 * trasmissione dello stesso FIR dalla stessa unita' locale: due invii paralleli estrarrebbero e trasmetterebbero due
 * volte. Oltre, si presume l'estrazione abbandonata e si puo' ripartire.
 */
export const FINESTRA_TRASMISSIONE_IN_CORSO_MS = 10 * 60 * 1000

/** Una riga `ESTRATTA` piu' vecchia di cosi' e' orfana: non e' piu' «in corso», e' un tentativo interrotto. */
export const SOGLIA_TRASMISSIONE_INTERROTTA_MS = 24 * 60 * 60 * 1000

/** Esito di {@link ITrasmissioniRentriRepository.riservaEstratta}. */
export type EsitoRiserva =
  | { esito: 'OK'; riga: TrasmissioneRentri }
  /** Un'altra estrazione dello stesso FIR, da qualunque unita' locale, e' in corso (o interrotta da poco). */
  | { esito: 'IN_CORSO' }
  /** La trasmissione in vigore non e' piu' quella letta dal chiamante: qualcuno ha trasmesso nel frattempo. */
  | { esito: 'CAMBIATA' }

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
  /** `rule` dell'errore, se noto (es. il rifiuto dell'unita' locale); nullo nelle righe precedenti. */
  codiceErrore: string | null
  utenteId: string | null
  trasmessaIl: Date | null
  annullataIl: Date | null
  creataIl: Date
  aggiornataIl: Date
}

export interface OpzioniTrasmessa {
  /** La data dell'ente, per una trasmissione ritrovata; senza, adesso. */
  trasmessaIl?: Date
  /** Ammette una riga `ERRORE`: l'ente l'aveva accettata e il registro non la dava per trasmessa. */
  daErrore?: boolean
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
   * Riserva l'estrazione PRIMA di chiamare l'ente: in modo atomico (serializzato per FIR) crea la riga `ESTRATTA`
   * solo se per lo stesso FIR, da qualunque unita' locale, non c'e' gia' una `ESTRATTA` aggiornata da meno di
   * {@link FINESTRA_TRASMISSIONE_IN_CORSO_MS} (`IN_CORSO`) e se la `TRASMESSA` in vigore riletta sotto il blocco e'
   * ancora quella che il chiamante ha visto, `inVigoreAtteso` (`CAMBIATA` altrimenti: senza questo una richiesta
   * ferma in coda trasmetterebbe una seconda volta e sostituirebbe la trasmissione appena fatta da un'altra).
   */
  abstract riservaEstratta(
    tenantId: string,
    dati: NuovaTrasmissione,
    inVigoreAtteso: string | null
  ): Promise<EsitoRiserva>
  /** Dopo l'avvio dell'estrazione presso l'ente: registra la transazione sulla riga riservata (ancora `ESTRATTA`). */
  abstract collegaTransazione(
    tenantId: string,
    id: string,
    transazioneEstrazioneId: string
  ): Promise<void>
  /** Rinnova la finestra «in corso» di una riga ancora `ESTRATTA` (l'operazione avanza): `aggiornata_il = now()` del database. */
  abstract rinnovaFinestra(tenantId: string, id: string): Promise<void>
  /**
   * L'ente ha accettato la trasmissione: la riga diventa `TRASMESSA` e, nella stessa transazione, la `TRASMESSA`
   * precedente dello stesso FIR e della stessa unita' locale diventa `ANNULLATA` con `sostituitaDaId`; le righe
   * `ESTRATTA` rimaste con l'esito incerto ({@link MOTIVO_ESITO_INCERTO}) dello stesso FIR e unita' locale passano a
   * `ERRORE` ({@link MOTIVO_INCERTA_SUPERATA}): l'incertezza e' risolta. `null` se la riga non c'e', non e' piu'
   * `ESTRATTA` (o `ERRORE`, con `daErrore`) oppure lo stesso FIR ha gia' una `TRASMESSA` creata dopo di lei nella
   * stessa unita' locale (non si annulla una trasmissione piu' recente). Lo stato si legge sotto il blocco del FIR.
   */
  abstract segnaTrasmessa(
    tenantId: string,
    id: string,
    identificativoEnte: string,
    opzioni?: OpzioniTrasmessa
  ): Promise<TrasmissioneRentri | null>
  /**
   * L'invio e' partito ma l'esito presso l'ente e' incerto (5xx, timeout, connessione chiusa) e non si e' potuto
   * ritrovare: la riga RESTA `ESTRATTA` con il motivo e `aggiornata_il = now()` del database, cosi' la finestra di
   * {@link FINESTRA_TRASMISSIONE_IN_CORSO_MS} blocca un secondo invio finche' l'ente potrebbe ancora elaborare il
   * primo. `null` se la riga non c'e' o non e' piu' `ESTRATTA`.
   */
  abstract segnaIncerta(
    tenantId: string,
    id: string,
    motivo: string
  ): Promise<TrasmissioneRentri | null>
  /**
   * La trasmissione non e' andata a buon fine: `ERRORE` con il motivo. Una riga gia' `TRASMESSA` non si tocca.
   * `identificativoEnte`, se noto, si conserva: l'ente ha accettato ma il registro non e' riuscito a promuovere la riga.
   * `codiceErrore` e' il codice con cui il motivo si riconosce senza leggerne il testo.
   */
  abstract segnaErrore(
    tenantId: string,
    id: string,
    motivo: string,
    identificativoEnte?: string,
    codiceErrore?: string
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
