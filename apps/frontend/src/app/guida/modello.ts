/** Ruoli che usano l'app d'ufficio. L'AUTISTA usa l'app campo. */
export type RuoloGuida = 'SUPER_ADMIN' | 'ADMIN' | 'OPERATOR' | 'VIEWER'

/**
 * Condizioni di visibilita' di una scheda, procedura o passo.
 * - `ruoli`: elenco ESATTO dei ruoli che vedono il testo (SUPER_ADMIN va scritto se vale anche per lui).
 * - `modulo`: modulo commerciale richiesto (con un elenco ne basta uno).
 */
export interface Condizioni {
  ruoli?: RuoloGuida[]
  modulo?: string | string[]
}

export interface Procedura extends Condizioni {
  titolo: string
  passi: string[]
  risultato?: string
}

export interface PassoTour extends Condizioni {
  /** Valore di data-guida; assente = passo al centro. */
  ancora?: string
  titolo: string
  testo: string
  lato?: 'top' | 'right' | 'bottom' | 'left'
}

export interface GuidaPagina extends Condizioni {
  /** Chiave: modello di rotta con la barra iniziale, es. '/fir/:id'. `@guscio` = il guscio dell'app. */
  rotta: string
  /** Nome visibile della schermata. */
  titolo: string
  /** Etichette del menu laterale, es. ['FIR']; [] se non c'e' una voce di menu. */
  vociDiMenu: string[]
  /** Obbligatorio se vociDiMenu e' vuoto. */
  comeSiArriva?: string
  aCosaServe: string
  cosaVedi: { nome: string; testo: string }[]
  comeSiFa: Procedura[]
  parole?: { termine: string; significato: string }[]
  attenzione?: string[]
  tour?: PassoTour[]
  /** Rotte di altre schede. */
  collegate?: string[]
  /** +1 quando il testo cambia in modo visibile. */
  versione: number
}

export interface VoceRegistro {
  rotta: string
  /** Altre rotte che mostrano la stessa scheda. */
  alias?: string[]
  carica: () => Promise<GuidaPagina>
}

export interface Esonero {
  rotta: string
  motivo: string
}
