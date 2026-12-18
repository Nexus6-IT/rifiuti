/**
 * Interruttore degli avvisi EMAIL del disservizio RENTRI (pila 14, P3b).
 *
 * `RENTRI_AVVISI_EMAIL_ATTIVI`: assente o qualunque valore diverso dal testo esatto `true` = SPENTI (default).
 * Il testo delle email nasce dal rilevamento passivo/attivo, che il legale non ha ancora validato (L5, L8):
 * un errore di battitura non deve far partire email. Spento = comportamento di prima (solo avvisi in app,
 * escalation compresa). `EMAIL_INVII_SOSPESI` vale comunque: lo applica `EmailService`. Si legge a ogni chiamata.
 */
export const VARIABILE_AVVISI_EMAIL_RENTRI = 'RENTRI_AVVISI_EMAIL_ATTIVI'

export function avvisiEmailRentriAttivi(): boolean {
  return process.env.RENTRI_AVVISI_EMAIL_ATTIVI === 'true'
}
