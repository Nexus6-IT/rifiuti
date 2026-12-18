// Un documento «emesso fuori SDI» e' uno che ha `emesso_il` ma non e' passato dall'invio allo SDI:
// XML scaricato (singolo o zip), «segna come emesso», export contabile. Non si puo' piu' inviare allo
// SDI da qui (decisione del 18/12): potrebbe essere gia' stato trasmesso da un altro canale e lo SDI
// lo scarterebbe come duplicato. L'invio dallo SDI scrive `canale_emissione = 'SDI'` insieme a `emesso_il`.

export const CANALI_EMISSIONE = ['SDI', 'ESTERNO'] as const
export type CanaleEmissione = (typeof CANALI_EMISSIONE)[number]

export interface DatiEmissione {
  emessoIl: Date | string | null
  /** Valore della colonna; `null` nei documenti precedenti al marcatore. */
  canaleEmissione: string | null
  /** Esiste una trasmissione EMESSA del documento, in qualunque stato (anche in errore o scartata). */
  haTrasmissioneEmessa: boolean
}

/**
 * Vero se il documento e' emesso e non risulta emesso dall'invio SDI. Con il canale scritto vale il
 * canale; senza canale (documenti precedenti) vale l'assenza di una trasmissione EMESSA.
 */
export function emessoFuoriSdi(d: DatiEmissione): boolean {
  if (d.emessoIl === null) return false
  if (d.canaleEmissione === 'ESTERNO') return true
  if (d.canaleEmissione === 'SDI') return false
  return !d.haTrasmissioneEmessa
}

export const MESSAGGIO_EMESSO_FUORI_SDI =
  'Il documento è già stato emesso fuori dallo SDI (XML scaricato, esportato al gestionale contabile o segnato come emesso): non si può più inviare allo SDI da qui. Se l’hai già trasmesso da un altro canale non serve altro. Se non è mai passato dallo SDI, emetti una nota di credito che lo storna e una nuova fattura, e invia quella.'
