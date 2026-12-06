/**
 * Il polling su una transazione RENTRI (o un ciclo di ritentativi verso l'ente) si e' esaurito senza una risposta
 * definitiva. Non e' un errore dell'ente (nessun `status`): l'operazione puo' essere ancora in corso presso l'ente e
 * chi la richiama deve poterla ritrovare, non riprovarla alla cieca.
 *
 * Il messaggio NON contiene identificativi (transazione, numero FIR, URL): finisce in log e risposte HTTP. Si
 * riconosce con `instanceof`, non dal testo.
 */
export class PollingNonConclusoError extends Error {
  /** Prefisso storico del messaggio: resta come ripiego per gli errori ricostruiti da altre parti. */
  static readonly PREFISSO = 'Superato il numero massimo di tentativi'

  constructor(dettaglio = '') {
    super(`${PollingNonConclusoError.PREFISSO}${dettaglio ? ` ${dettaglio}` : ''}.`)
    this.name = 'PollingNonConclusoError'
    Object.setPrototypeOf(this, PollingNonConclusoError.prototype)
  }
}
