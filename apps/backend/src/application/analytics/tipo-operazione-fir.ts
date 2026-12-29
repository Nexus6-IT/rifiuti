import { operazioneDaCodice } from '../mud/aggregazione/mud-regole'

/** R12 (scambio) e R13 (messa in riserva): il rifiuto non è ancora stato recuperato. */
const CODICI_IN_ATTESA = /^R\s*1[23]$/i

/**
 * Esito di un FIR nei riepiloghi ESG e cruscotto, dal solo codice R/D del formulario. Il tipo
 * salvato non conta: ha default `DISPOSAL` e la creazione dall'app non lo valorizza. Non riguarda
 * il MUD, che ha le sue regole (`mud-regole`).
 */
export function tipoOperazioneFir(fir: {
  wasteOperationCode?: string | null
}): 'RECOVERY' | 'AWAITING' | 'DISPOSAL' | 'UNCLASSIFIED' {
  if (CODICI_IN_ATTESA.test((fir.wasteOperationCode ?? '').trim())) return 'AWAITING'
  const dalCodice = operazioneDaCodice(fir.wasteOperationCode)
  if (!dalCodice) return 'UNCLASSIFIED'
  return dalCodice === 'R' ? 'RECOVERY' : 'DISPOSAL'
}
