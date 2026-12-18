/**
 * Caricamento AUTOMATICO delle scansioni salvate in continuita' (pila 14, P3a, piano continuita' §7 L4 e L6).
 *
 * `RENTRI_COPIA_DIFFERITA_AUTOMATICA`: assente o qualunque valore diverso dal testo esatto `true` = SPENTO (default).
 * Come `SDI_INVII_ATTIVI`, un errore di battitura non deve mai accendere un invio all'ente. Spento significa: la
 * scansione salvata si carica solo con il clic dell'utente («Carica la scansione salvata»), che equivale al gesto di
 * oggi; nessun testo dice che il caricamento dopo il ritorno valga come trasmissione nei termini (L4, L6 aperti).
 * Si legge a ogni chiamata.
 */
export const VARIABILE_COPIA_DIFFERITA_AUTOMATICA = 'RENTRI_COPIA_DIFFERITA_AUTOMATICA'

export function copiaDifferitaAutomaticaAttiva(): boolean {
  return process.env.RENTRI_COPIA_DIFFERITA_AUTOMATICA === 'true'
}
