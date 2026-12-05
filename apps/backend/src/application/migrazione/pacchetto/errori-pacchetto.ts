export type CodiceErrorePacchetto =
  | 'CARTELLA_NON_VALIDA'
  | 'MANIFEST_ASSENTE'
  | 'MANIFEST_NON_VALIDO'
  | 'FORMATO_SCONOSCIUTO'
  | 'FILE_ASSENTE'
  | 'HASH_NON_CORRISPONDE'
  | 'RIGHE_NON_CORRISPONDENTI'
  | 'MAPPA_ASSENTE'
  | 'MAPPA_NON_VALIDA'
  | 'MAPPA_DIVERSA'
  | 'CODICE_NON_MAPPATO'
  | 'TAGLIO_INFRANNUALE_SCADENZE_ANNUALI'
  | 'RIGA_NON_VALIDA'
  | 'DOCUMENTI_NON_VALIDI'

/**
 * Pacchetto o mappa rifiutati prima di qualunque scrittura. Il dettaglio non riporta valori dei dati,
 * con UNA eccezione dichiarata: `CODICE_NON_MAPPATO` elenca i codici del gestionale precedente da
 * aggiungere alla mappa (codici di catalogo, sulla workstation dell'operatore).
 */
export class PacchettoError extends Error {
  constructor(
    readonly codice: CodiceErrorePacchetto,
    readonly dettaglio: string
  ) {
    super(`${codice}: ${dettaglio}`)
    this.name = 'PacchettoError'
  }
}
