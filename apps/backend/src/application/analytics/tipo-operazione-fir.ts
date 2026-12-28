import { operazioneDaCodice } from '../mud/aggregazione/mud-regole'

/**
 * Recupero o smaltimento di un FIR nei riepiloghi. Stesso ordine del MUD (Decisione 5): il codice
 * R/D precede il tipo salvato, che ha default `DISPOSAL` e che la creazione dall'app non valorizza.
 */
export function tipoOperazioneFir(fir: {
  wasteOperationCode?: string | null
  wasteOperationType?: string | null
}): 'RECOVERY' | 'DISPOSAL' | null {
  const dalCodice = operazioneDaCodice(fir.wasteOperationCode)
  if (dalCodice) return dalCodice === 'R' ? 'RECOVERY' : 'DISPOSAL'
  const tipo = fir.wasteOperationType
  return tipo === 'RECOVERY' || tipo === 'DISPOSAL' ? tipo : null
}
