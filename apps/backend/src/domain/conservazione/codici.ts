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
  'ANNULLATO',
] as const
export type StatoPacchetto = (typeof STATI_PACCHETTO)[number]

/**
 * Stati da cui non si esce: si rifà un pacchetto nuovo (versione successiva). Unica eccezione (B1 di C8):
 * ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO, solo ADMIN e solo con la sorgente alterata (motivo SORGENTE_ALTERATA).
 */
export const STATI_TERMINALI: readonly StatoPacchetto[] = [
  'CONSERVATO',
  'RIFIUTATO',
  'ERRORE_VERSAMENTO',
  'ANNULLATO',
]

/**
 * Perché un pacchetto è stato annullato. Da DA_VERSARE (unica uscita oltre alla prenotazione) valgono tutti tranne
 * `SORGENTE_ALTERATA`; da ERRORE_VERSAMENTO (B1 di C8, solo ADMIN) vale solo `SORGENTE_ALTERATA`; da RIFIUTATO valgono `SORGENTE_ALTERATA` (ADMIN, B1), `SORGENTE_SUPERATA` e `TIPO_DISATTIVATO` (riconciliazione).
 * `SORGENTE_SUPERATA`: un FIR DA_VERSARE sostituito da un pacchetto piu' recente dello stesso formulario (riconciliazione).
 * Obbligatorio con lo stato ANNULLATO, vuoto altrimenti (CHECK nel database).
 */
export const MOTIVI_ANNULLAMENTO = [
  'CAMBIO_AMBIENTE',
  'CAMBIO_CONSERVATORE',
  'CAMBIO_ARCHIVIO',
  'TIPO_DISATTIVATO',
  'CAMBIO_CLASSE',
  'MANUALE',
  'SORGENTE_ALTERATA',
  'SORGENTE_SUPERATA',
] as const
export type MotivoAnnullamento = (typeof MOTIVI_ANNULLAMENTO)[number]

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
  'ANNULLATO',
  /** Ogni riscarico dell'xFIR dall'ente chiesto dall'ADMIN su un pacchetto FIR con sorgente alterata. */
  'XFIR_RISCARICATO',
  /** Una fattura VERSATA o CONSERVATA come «emessa a mano» e poi sostituita da una versione con canale SDI (G10). */
  'SOSTITUITO',
] as const
export type TipoEventoPacchetto = (typeof TIPI_EVENTO_PACCHETTO)[number]
