import { operazioneDaCodice } from '../mud/aggregazione/mud-regole'

/** R12 (scambio) e R13 (messa in riserva): il rifiuto non è ancora stato recuperato. */
const CODICI_IN_ATTESA = /^R\s*1[23]$/i

/**
 * Recupero, attesa di recupero o smaltimento di un FIR nei riepiloghi ESG e cruscotto. Il codice
 * R/D precede il tipo salvato, che ha default `DISPOSAL` e che la creazione dall'app non
 * valorizza. Non riguarda il MUD, che ha le sue regole (`mud-regole`).
 */
export function tipoOperazioneFir(fir: {
  wasteOperationCode?: string | null
  wasteOperationType?: string | null
}): 'RECOVERY' | 'AWAITING' | 'DISPOSAL' | null {
  if (CODICI_IN_ATTESA.test((fir.wasteOperationCode ?? '').trim())) return 'AWAITING'
  const dalCodice = operazioneDaCodice(fir.wasteOperationCode)
  if (dalCodice) return dalCodice === 'R' ? 'RECOVERY' : 'DISPOSAL'
  const tipo = fir.wasteOperationType
  return tipo === 'RECOVERY' || tipo === 'DISPOSAL' ? tipo : null
}
