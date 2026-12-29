/**
 * Un POST non idempotente verso l'ente (trasmissione dei dati, vidimazione di un numero, caricamento di una copia) e'
 * partito, ma la risposta non dice se l'ente l'ha acquisito: 5xx, timeout o connessione chiusa. Il client NON
 * ripete la richiesta (potrebbe duplicarla o consumare un altro numero): lo lancia e chi chiama risolve l'incertezza
 * cercando l'esito presso l'ente.
 *
 * `status` e' lo stato HTTP dell'ente se c'e' stata una risposta 5xx, assente per timeout e connessione chiusa.
 *
 * Il messaggio NON contiene identificativi (transazione, numero FIR, blocco, unita' locale) ne' URL: finisce in log e
 * risposte HTTP. Si riconosce con `instanceof`, non dal testo.
 */
export class EsitoIncertoEnteError extends Error {
  static readonly MESSAGGIO =
    "Esito incerto: l'ente non ha confermato l'operazione e la richiesta non e' stata ripetuta."

  constructor(readonly status?: number) {
    super(EsitoIncertoEnteError.MESSAGGIO)
    this.name = 'EsitoIncertoEnteError'
    Object.setPrototypeOf(this, EsitoIncertoEnteError.prototype)
  }
}

const NON_PARTITE = new WeakSet<object>()

/**
 * Segnala che l'errore e' nato PRIMA di inviare la richiesta (certificato, firma, limitatore): l'ente non l'ha
 * ricevuta e l'operazione si puo' ripetere. L'errore resta lo stesso oggetto, con il suo tipo e messaggio.
 */
export function segnaRichiestaNonPartita<E>(errore: E): E {
  if (typeof errore === 'object' && errore !== null) NON_PARTITE.add(errore)
  return errore
}

/** `true` solo se il client l'ha segnalato: senza segnale la richiesta puo' essere partita. */
export function eRichiestaNonPartita(errore: unknown): boolean {
  return typeof errore === 'object' && errore !== null && NON_PARTITE.has(errore)
}

/**
 * Tolleranza fra l'orologio dell'ente e il nostro nel confronto fra la data di una risorsa trovata presso l'ente e
 * l'inizio del tentativo (recupero dopo un esito incerto).
 */
export const TOLLERANZA_OROLOGI_MS = 60 * 1000

const OFFSET_ESPLICITO = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i
const FUSO_ENTE = 'Europe/Rome'

/** Scarto (ms) del fuso dell'ente rispetto a UTC all'istante dato. */
function scartoFusoEnte(istanteUtcMs: number): number {
  const parti = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO_ENTE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(istanteUtcMs))
  const v = (tipo: string): number => Number(parti.find(p => p.type === tipo)?.value)
  const comeUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'))
  return comeUtc - Math.floor(istanteUtcMs / 1000) * 1000
}

/**
 * Data restituita dall'ente, in millisecondi. Il contratto la dichiara UTC, ma se la stringa non ha un offset
 * esplicito (`Z`, `+02:00`) si legge come ora di Roma e NON nel fuso del processo (che puo' essere UTC o altro):
 * altrimenti una data italiana sembrerebbe 1-2 ore piu' recente. `NaN` se non e' una data.
 */
export function dataEnteInMs(valore: string | null | undefined): number {
  if (!valore) return Number.NaN
  if (OFFSET_ESPLICITO.test(valore.trim())) return Date.parse(valore)
  const comeUtc = Date.parse(`${valore.trim()}Z`)
  if (!Number.isFinite(comeUtc)) return Number.NaN
  // Due passate: lo scarto va valutato all'istante reale (cambio ora legale).
  const prima = comeUtc - scartoFusoEnte(comeUtc)
  return comeUtc - scartoFusoEnte(prima)
}
