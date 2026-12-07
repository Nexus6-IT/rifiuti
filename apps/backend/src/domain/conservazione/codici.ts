export const CODICI_CONSERVATORE = ['fake', 'aruba'] as const
export type CodiceConservatore = (typeof CODICI_CONSERVATORE)[number]

export const AMBIENTI_CONSERVAZIONE = ['TEST', 'PRODUZIONE'] as const
export type AmbienteConservazione = (typeof AMBIENTI_CONSERVAZIONE)[number]

export const TIPI_DOCUMENTO_CONSERVAZIONE = ['REGISTRO', 'FIR', 'FATTURA'] as const
export type TipoDocumentoConservazione = (typeof TIPI_DOCUMENTO_CONSERVAZIONE)[number]

export const STATI_PACCHETTO = [
  'DA_VERSARE',
  'IN_VERSAMENTO',
  'INCERTO',
  'VERSATO',
  'CONSERVATO',
  'RIFIUTATO',
  'ERRORE_VERSAMENTO',
] as const
export type StatoPacchetto = (typeof STATI_PACCHETTO)[number]

/** Stati da cui non si esce: si rifà un pacchetto nuovo (versione successiva). */
export const STATI_TERMINALI: readonly StatoPacchetto[] = [
  'CONSERVATO',
  'RIFIUTATO',
  'ERRORE_VERSAMENTO',
]

export const TIPI_EVENTO_PACCHETTO = [
  'CREATO',
  'PRENOTATO',
  'VERSATO',
  'TRANSITORIO',
  'INCERTO',
  'TROVATO',
  'NON_TROVATO',
  'RIFIUTATO',
  'ERRORE',
  'RAPPORTO_RICEVUTO',
  'RAPPORTO_NON_CORRISPONDENTE',
  'SORGENTE_ALTERATA',
  'RIPROVATO',
  'NOTIFICATO',
] as const
export type TipoEventoPacchetto = (typeof TIPI_EVENTO_PACCHETTO)[number]
