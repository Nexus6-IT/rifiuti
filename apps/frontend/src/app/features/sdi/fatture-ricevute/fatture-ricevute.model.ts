import { importoItaliano } from '../../listino/listino-calcoli'

/** Contratto HTTP di `/fatture-ricevute` (4.5p): tipi ricopiati dal backend. */

export type OrigineRicevuta = 'PROVIDER' | 'CARICAMENTO'

/** Le fatture di prova del provider: escluse, oppure solo quelle. */
export type FiltroProva = 'ESCLUSE' | 'SOLE'

export interface FatturaRicevutaRiga {
  id: string
  cedente: string
  cedenteId: string
  tipoDocumento: string
  numero: string
  /** `aaaa-mm-gg`. */
  data: string
  totale: string
  divisa: string
  daProvider: boolean
  daCaricamento: boolean
  firmato: boolean
  nAllegati: number
  arrivataIl: string
  /** Arrivata dall'ambiente di prova del provider: non è una fattura vera. */
  prova: boolean
}

export interface AllegatoLetto {
  indice: number
  nome: string
  formato: string | null
  descrizione: string | null
  dimensione: number
}

export interface FatturaRicevutaDettaglio extends FatturaRicevutaRiga {
  nomeFile: string
  caricataDa: string | null
  allegati: AllegatoLetto[]
}

export type MotivoRifiuto =
  | 'FILE_NON_VALIDO'
  | 'CESSIONARIO_DIVERSO'
  | 'AZIENDA_SENZA_IDENTITA_FISCALE'

export interface EsitoFatturaArchiviata {
  id: string
  numero: string
  data: string
  cedente: string
  tipoDocumento: string
  /** `DI_PROVA`: in archivio c'è solo quella di prova. */
  esito: 'NUOVA' | 'GIA_PRESENTE' | 'DI_PROVA'
}

export interface EsitoArchiviazioneFile {
  nomeFile: string
  /** `DA_CONFERMARE`: non archiviato; `fatture` elenca quelle già in archivio come prova. */
  esito: 'ARCHIVIATO' | 'GIA_PRESENTE' | 'RIFIUTATO' | 'DA_CONFERMARE'
  motivo: MotivoRifiuto | null
  motivi: string[]
  fatture: EsitoFatturaArchiviata[]
}

export interface EsitoCaricamento {
  esiti: EsitoArchiviazioneFile[]
  /** File che non sono fatture (in uno zip, o i metadati da soli): senza un esito proprio. */
  ignorati: number
  /** I nomi degli ignorati, tranne i metadati; assente se risponde un backend precedente. */
  nomiIgnorati?: string[]
}

/** I motivi in più rispetto al rifiuto arrivano solo dagli arrivi del provider. */
export type MotivoScarto =
  | MotivoRifiuto
  | 'PROVIDER_NON_DISPONIBILE'
  | 'FATTURA_NON_DISPONIBILE'
  | 'AMBIENTE_DIVERSO'
  | 'ERRORE_ARCHIVIAZIONE'
  | 'ID_PROVIDER_NON_VALIDO'
  | 'INDIRIZZO_SOSTITUITO'

export const TESTI_MOTIVO_SCARTO: Readonly<Record<MotivoScarto, string>> = {
  FILE_NON_VALIDO: 'file non valido',
  CESSIONARIO_DIVERSO: 'la fattura è intestata a un’altra azienda',
  AZIENDA_SENZA_IDENTITA_FISCALE: 'all’azienda mancano partita IVA e codice fiscale',
  PROVIDER_NON_DISPONIBILE: 'non è stato possibile scaricarla dal provider SDI: caricala a mano',
  FATTURA_NON_DISPONIBILE:
    'il provider SDI non ha più il file: chiedilo al fornitore e caricalo a mano',
  AMBIENTE_DIVERSO:
    'è arrivata quando il provider era collegato in un altro ambiente (prova o produzione): se è una fattura vera, caricala a mano',
  ERRORE_ARCHIVIAZIONE: 'non è stato possibile archiviarla: caricala a mano',
  ID_PROVIDER_NON_VALIDO: 'il provider ha inviato un identificativo non valido',
  INDIRIZZO_SOSTITUITO: 'arrivata dal collegamento precedente: caricala a mano',
}

/** Il motivo di uno scarto, col prefisso `SCARTATA:` o senza; mai il codice grezzo. */
export function testoMotivoScarto(motivo: string): string {
  const codice = motivo.replace(/^SCARTATA:/, '')
  return Object.prototype.hasOwnProperty.call(TESTI_MOTIVO_SCARTO, codice)
    ? TESTI_MOTIVO_SCARTO[codice as MotivoScarto]
    : 'motivo non riconosciuto'
}

export interface FiltriRicevute {
  q?: string
  tipo?: string
  dal?: string
  al?: string
  origine?: OrigineRicevuta
  /** Assente: tutte. */
  prova?: FiltroProva
  pagina?: number
  perPagina?: number
}

export interface PaginaRicevute {
  elementi: FatturaRicevutaRiga[]
  /** Comprese quelle di prova: serve alla paginazione. */
  totale: number
  totaleProva: number
}

export interface ArrivoScartato {
  id: string
  ricevutoIl: string
  provider: string
  nomeFile: string | null
  motivo: string
  prova: boolean
  /** Null: ancora da risolvere. */
  risolto: ArrivoRisolto | null
}

export interface ArrivoRisolto {
  il: string
  /** Null se chi l'ha risolto non è un utente di questa azienda. */
  da: string | null
  motivo: string
}

export type VistaScartate = 'APERTI' | 'RISOLTI'

export interface PaginaScartate {
  elementi: ArrivoScartato[]
  totale: number
  risolti: number
}

export const TESTO_CONSERVAZIONE =
  'Questo archivio è una copia di consultazione: non sostituisce la conservazione a norma, che resta a carico dell’azienda per 10 anni.'

export const TIPI_DOCUMENTO_RICEVUTI: Readonly<Record<string, string>> = {
  TD01: 'Fattura',
  TD02: 'Acconto su fattura',
  TD03: 'Acconto su parcella',
  TD04: 'Nota di credito',
  TD05: 'Nota di debito',
  TD06: 'Parcella',
  TD16: 'Integrazione reverse charge interno',
  TD17: 'Integrazione servizi dall’estero',
  TD18: 'Integrazione acquisti intracomunitari',
  TD19: 'Integrazione beni ex art. 17 c. 2',
  TD20: 'Autofattura di regolarizzazione',
  TD21: 'Autofattura per splafonamento',
  TD22: 'Estrazione beni da deposito IVA',
  TD23: 'Estrazione da deposito IVA con versamento',
  TD24: 'Fattura differita',
  TD25: 'Fattura differita (triangolazione)',
  TD26: 'Cessione di beni ammortizzabili',
  TD27: 'Autoconsumo o cessione gratuita',
  TD28: 'Acquisti da San Marino',
  TD29: 'Omessa o irregolare fatturazione',
}

export const tipoDocumentoRicevuto = (tipo: string): string => TIPI_DOCUMENTO_RICEVUTI[tipo] ?? tipo

/** `1.234,56 €`; per le divise diverse dall'euro resta il codice. */
export const formattaImportoRicevuto = (totale: string, divisa: string): string =>
  `${importoItaliano(totale)} ${divisa === 'EUR' ? '€' : divisa}`
