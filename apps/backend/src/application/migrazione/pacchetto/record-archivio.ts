/**
 * Record dell'ambito ARCHIVIO (pezzo I11) e loro validazione. Pura: la usano `migrazione:prepara
 * --archivio` (workstation) e il caricamento lato server, che NON si fida del pacchetto e rivalida
 * ogni riga. Gli errori non riportano mai valori: solo il nome del campo.
 *
 * Un archivio e' la copia consultabile di un anno PRECEDENTE al taglio: nessun movimento vivo, nessuna
 * giacenza, nessun legame col registro corrente. Una riga d'archivio = una riga di una tabella sorgente
 * decodificata (campi di ricerca in colonne, riga intera in `dati`). I documenti (MUD telematici,
 * ricevute) sono i FILE forniti dal cliente: non si ricostruiscono, si conservano con l'impronta.
 */
import { createHash } from 'crypto'
import { dataValida } from '../../../domain/migrazione/legacy/risultato'
import { PacchettoError } from './errori-pacchetto'

/** Tabelle sorgente dell'archivio, con il nome che hanno nel database (colonna `tabella`). */
export const TABELLE_ARCHIVIO = [
  'MOVIMENTI',
  'FORMULARI',
  'REN_REGISTRAZIONI',
  'GIACENZE_FINE_ANNO',
  'MUDAZ',
  'MUDTERZI',
] as const
export type TabellaArchivio = (typeof TABELLE_ARCHIVIO)[number]

/** Fase del pacchetto (nome del file) di ciascuna tabella, nell'ordine di caricamento. */
export const FASI_ARCHIVIO: ReadonlyArray<{ fase: string; tabella: TabellaArchivio }> = [
  { fase: 'movimenti', tabella: 'MOVIMENTI' },
  { fase: 'formulari', tabella: 'FORMULARI' },
  { fase: 'ren-registrazioni', tabella: 'REN_REGISTRAZIONI' },
  { fase: 'giacenze-fine-anno', tabella: 'GIACENZE_FINE_ANNO' },
  { fase: 'mudaz', tabella: 'MUDAZ' },
  { fase: 'mudterzi', tabella: 'MUDTERZI' },
]
export const FASE_DOCUMENTI = 'documenti'

export function tabellaDellaFase(fase: string): TabellaArchivio | null {
  return FASI_ARCHIVIO.find(f => f.fase === fase)?.tabella ?? null
}

export interface RecordRigaArchivio {
  readonly tabella: TabellaArchivio
  /** Chiave naturale della riga nella tabella sorgente (`COD`, `REGISTRO|PROTOCOLLO`, famiglia). */
  readonly cod: string
  /** `AAAA-MM-GG`. */
  readonly data: string | null
  readonly protocollo: string | null
  readonly registro: string | null
  readonly cer: string | null
  readonly causale: string | null
  readonly quantitaKg: number | null
  readonly controparte: string | null
  /** La riga decodificata. Oggetto JSON, al massimo `DATI_MASSIMO_BYTE` serializzato. */
  readonly dati: Readonly<Record<string, unknown>>
}

export const DATI_MASSIMO_BYTE = 65_536
const QUANTITA_MASSIMA = 99_999_999_999_999

// eslint-disable-next-line no-control-regex
const CONTROLLO = /[\u0000-\u001f\u007f]/

function riga(campo: string): never {
  throw new PacchettoError('RIGA_NON_VALIDA', `archivio: ${campo}`)
}

const CHIAVI_RIGA = [
  'tabella',
  'cod',
  'data',
  'protocollo',
  'registro',
  'cer',
  'causale',
  'quantitaKg',
  'controparte',
  'dati',
] as const

function testo(v: unknown, massimo: number, campo: string, obbligatorio: boolean): string | null {
  if (v === null && !obbligatorio) return null
  if (typeof v !== 'string' || v.length > massimo || CONTROLLO.test(v)) return riga(campo)
  if (obbligatorio && v.length < 1) return riga(campo)
  return v
}

/** @throws PacchettoError `RIGA_NON_VALIDA` (senza valori) */
export function validaRecordRigaArchivio(valore: unknown, tabellaFase: string): RecordRigaArchivio {
  if (valore === null || typeof valore !== 'object' || Array.isArray(valore)) return riga('FORMA')
  const o = valore as Record<string, unknown>
  const k = Object.keys(o)
  if (k.length !== CHIAVI_RIGA.length || !CHIAVI_RIGA.every(c => c in o)) return riga('FORMA')
  if (
    !(TABELLE_ARCHIVIO as readonly string[]).includes(tabellaFase) ||
    o.tabella !== tabellaFase
  ) {
    return riga('TABELLA')
  }
  const cod = testo(o.cod, 80, 'COD', true) as string
  let data: string | null = null
  if (o.data !== null) {
    const m = typeof o.data === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(o.data) : null
    if (!m || !dataValida(+m[1], +m[2], +m[3])) return riga('DATA')
    data = o.data as string
  }
  const protocollo = testo(o.protocollo, 40, 'PROTOCOLLO', false)
  const registro = testo(o.registro, 20, 'REGISTRO', false)
  const cer = testo(o.cer, 12, 'CER', false)
  const causale = testo(o.causale, 20, 'CAUSALE', false)
  const controparte = testo(o.controparte, 200, 'CONTROPARTE', false)
  let quantitaKg: number | null = null
  if (o.quantitaKg !== null) {
    if (
      typeof o.quantitaKg !== 'number' ||
      !Number.isFinite(o.quantitaKg) ||
      Math.abs(o.quantitaKg) > QUANTITA_MASSIMA
    ) {
      return riga('QUANTITA')
    }
    quantitaKg = o.quantitaKg
  }
  if (o.dati === null || typeof o.dati !== 'object' || Array.isArray(o.dati)) return riga('DATI')
  if (Buffer.byteLength(JSON.stringify(o.dati), 'utf8') > DATI_MASSIMO_BYTE) return riga('DATI')
  return {
    tabella: tabellaFase as TabellaArchivio,
    cod,
    data,
    protocollo,
    registro,
    cer,
    causale,
    quantitaKg,
    controparte,
    dati: o.dati as Record<string, unknown>,
  }
}

// ---- Documenti ----

export const TIPI_DOCUMENTO_ARCHIVIO = ['MUD_TELEMATICO', 'RICEVUTA', 'ALTRO'] as const
export type TipoDocumentoArchivio = (typeof TIPI_DOCUMENTO_ARCHIVIO)[number]
export const MIME_DOCUMENTO_ARCHIVIO = [
  'application/pdf',
  'application/xml',
  'text/xml',
  'application/zip',
  'text/plain',
] as const
export const DIMENSIONE_MASSIMA_DOCUMENTO = 20 * 1024 * 1024

/** Come arriva nel pacchetto (JSONL). */
export interface DocumentoArchivioPacchetto {
  readonly tipo: TipoDocumentoArchivio
  readonly annoRiferimento: number | null
  readonly nomeFile: string
  readonly mime: string
  readonly dimensione: number
  readonly sha256: string
  readonly contenutoBase64: string
}

/** Dopo la validazione: i byte veri, verificati contro impronta e dimensione. */
export interface RecordDocumentoArchivio extends Omit<DocumentoArchivioPacchetto, 'contenutoBase64'> {
  readonly contenuto: Buffer
}

const CHIAVI_DOC = [
  'tipo',
  'annoRiferimento',
  'nomeFile',
  'mime',
  'dimensione',
  'sha256',
  'contenutoBase64',
] as const

function doc(campo: string): never {
  throw new PacchettoError('RIGA_NON_VALIDA', `archivio documento: ${campo}`)
}

/** @throws PacchettoError `RIGA_NON_VALIDA` (senza valori) */
export function validaRecordDocumentoArchivio(valore: unknown): RecordDocumentoArchivio {
  if (valore === null || typeof valore !== 'object' || Array.isArray(valore)) return doc('FORMA')
  const o = valore as Record<string, unknown>
  const k = Object.keys(o)
  if (k.length !== CHIAVI_DOC.length || !CHIAVI_DOC.every(c => c in o)) return doc('FORMA')
  if (!(TIPI_DOCUMENTO_ARCHIVIO as readonly string[]).includes(o.tipo as string)) return doc('TIPO')
  if (!(MIME_DOCUMENTO_ARCHIVIO as readonly string[]).includes(o.mime as string)) return doc('MIME')
  if (
    typeof o.nomeFile !== 'string' ||
    o.nomeFile.length < 1 ||
    o.nomeFile.length > 255 ||
    /[/\\]/.test(o.nomeFile) ||
    o.nomeFile === '.' ||
    o.nomeFile === '..' ||
    CONTROLLO.test(o.nomeFile)
  ) {
    return doc('NOME')
  }
  if (
    o.annoRiferimento !== null &&
    (!Number.isInteger(o.annoRiferimento) ||
      (o.annoRiferimento as number) < 1990 ||
      (o.annoRiferimento as number) > 2100)
  ) {
    return doc('ANNO')
  }
  if (typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o.sha256)) return doc('IMPRONTA')
  if (
    typeof o.contenutoBase64 !== 'string' ||
    o.contenutoBase64.length < 4 ||
    o.contenutoBase64.length > Math.ceil((DIMENSIONE_MASSIMA_DOCUMENTO * 4) / 3) + 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(o.contenutoBase64)
  ) {
    return doc('CONTENUTO')
  }
  const contenuto = Buffer.from(o.contenutoBase64, 'base64')
  if (contenuto.length < 1 || contenuto.length > DIMENSIONE_MASSIMA_DOCUMENTO) return doc('CONTENUTO')
  if (o.dimensione !== contenuto.length) return doc('DIMENSIONE')
  if (createHash('sha256').update(contenuto).digest('hex') !== o.sha256) return doc('IMPRONTA')
  return {
    tipo: o.tipo as TipoDocumentoArchivio,
    annoRiferimento: o.annoRiferimento as number | null,
    nomeFile: o.nomeFile,
    mime: o.mime as string,
    dimensione: contenuto.length,
    sha256: o.sha256,
    contenuto,
  }
}
