import type { ServizioRentri } from '../../../domain/rentri/continuita/codici'

/** Nome del servizio dell'ente come lo leggono gli utenti (avvisi in app e email). */
export const ETICHETTE: Readonly<Record<ServizioRentri, string>> = {
  FORMULARI: 'Formulari',
  CA_RENTRI: 'Firma remota (CA RENTRI)',
  VIDIMAZIONE_FORMULARI: 'Vidimazione dei formulari',
  DATI_REGISTRI: 'Trasmissione dei registri',
  ANAGRAFICHE: 'Anagrafiche',
  CODIFICHE: 'Codifiche',
}

/** Cosa non si puo' fare mentre il servizio non risponde (avvisi in app). */
export const EFFETTI: Readonly<Record<ServizioRentri, string>> = {
  FORMULARI:
    'Non si possono creare FIR digitali né eseguire le operazioni in viaggio, le copie e gli xFIR.',
  CA_RENTRI: 'Non si possono firmare i FIR digitali con la firma remota.',
  VIDIMAZIONE_FORMULARI:
    'La scorta di numeri non si può rifornire: il FIR cartaceo resta possibile finché ci sono numeri.',
  DATI_REGISTRI:
    'Le trasmissioni del registro restano in attesa e partiranno al ritorno dell’ente.',
  ANAGRAFICHE: 'I controlli e le anagrafiche non si aggiornano.',
  CODIFICHE: 'I cataloghi non si aggiornano.',
}

/**
 * Come `EFFETTI`, per l'email: stesse conseguenze operative, ma senza la frase sulla possibilita' del FIR
 * cartaceo (e' un'affermazione sulla legittimita' del cartaceo, ancora da validare: L1, L8).
 */
export const EFFETTI_EMAIL: Readonly<Record<ServizioRentri, string>> = {
  ...EFFETTI,
  VIDIMAZIONE_FORMULARI: 'La scorta di numeri vidimati non si può rifornire.',
}
