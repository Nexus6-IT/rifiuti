/**
 * Interruttore di emergenza dei versamenti al conservatore (piano conservazione §4.7).
 *
 * `CONSERVAZIONE_VERSAMENTI_ATTIVI`: assente o qualunque valore diverso dal testo esatto `true` = versamenti
 * SPENTI (default). Un errore di battitura non deve mai far partire documenti legali verso un conservatore, quindi
 * nessuna interpretazione di "1", "yes", "TRUE", spazi. Si accende solo dopo l'adattatore reale e la verifica legale.
 *
 * Spento significa: il job non prenota e non chiama `versa()`; preparazione, riconciliazione (`stato`, `cerca`) e
 * avvisi proseguono. Nessuna rotta risponde 409 per questo: non esiste un'azione utente di versamento. Si legge a
 * ogni giro.
 */
export const VARIABILE_VERSAMENTI_CONSERVAZIONE = 'CONSERVAZIONE_VERSAMENTI_ATTIVI'

export function versamentiConservazioneAttivi(): boolean {
  return process.env.CONSERVAZIONE_VERSAMENTI_ATTIVI === 'true'
}
