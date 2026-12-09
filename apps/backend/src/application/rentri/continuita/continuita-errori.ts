/** Esiste gia' un periodo di continuita' aperto per l'azienda (unico parziale su `rentri_continuita_periodi`). */
export class ContinuitaGiaAttivaError extends Error {
  readonly code = 'CONTINUITA_GIA_ATTIVA'
  constructor() {
    super('La continuità RENTRI è già attiva per questa azienda.')
    this.name = 'ContinuitaGiaAttivaError'
  }
}

/** Nessun periodo di continuita' aperto da chiudere. */
export class ContinuitaNonAttivaError extends Error {
  readonly code = 'CONTINUITA_NON_ATTIVA'
  constructor() {
    super('La continuità RENTRI non è attiva per questa azienda.')
    this.name = 'ContinuitaNonAttivaError'
  }
}

/** Emissione in continuita' con la scorta vuota (piano §4.2): niente numero inventato, niente PDF «vidimato» senza QR. */
export const MESSAGGIO_SCORTA_VUOTA_IN_CONTINUITA =
  "Nessun numero vidimato disponibile e l'ente non può vidimarne: vedi la procedura dell'ente per l'indisponibilità."

/** L'emissione ha trovato chiuso il periodo di continuita' deciso poco prima (chiusura concorrente): si ritenta. */
export class ContinuitaCambiataError extends Error {
  readonly code = 'CONTINUITA_CAMBIATA'
  constructor() {
    super("La continuità RENTRI è appena cambiata: l'emissione va ripetuta.")
    this.name = 'ContinuitaCambiataError'
  }
}

/** In continuita' l'emissione non puo' ottenere un numero vidimato (es. nessuna sede principale): mai un FIR senza numero. */
export class NumeroVidimatoNonOttenibileInContinuitaError extends Error {
  /** Codice macchina dedicato (400): manca la sede principale da cui consumare. */
  static readonly CODICE = 'RENTRI_SEDE_PRINCIPALE_MANCANTE'
  constructor(message: string) {
    super(message)
    this.name = 'NumeroVidimatoNonOttenibileInContinuitaError'
  }
}
