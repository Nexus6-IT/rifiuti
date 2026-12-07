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
