/**
 * Record della fase `addebiti` (ambito ADDEBITI, pezzo I12a) e sua validazione. Pura: la usano
 * `migrazione:prepara` (workstation) e il caricamento lato server, che NON si fida del pacchetto e
 * rivalida ogni riga. Gli errori non riportano mai valori: solo la fase e il nome del campo.
 *
 * Una riga = un addebito dell'archivio con i suoi sei listini. I riferimenti a codice IVA e codifiche
 * sono i CODICI di WasteFlow (quelli della mappa), non id: il server li risolve nell'azienda e,
 * se uno non esiste, ferma il blocco. Importi sempre stringhe decimali, mai `number`.
 */
import { chiaveAddebito } from '../../../domain/migrazione/chiavi-legacy'
import { famigliaTipo, tipoAmmessoInArchivio } from '../../../domain/listino/tipi-addebito'
import { PacchettoError } from './errori-pacchetto'
import type { GenereCodificaMappa, MappaImport } from './mappa-import'

export interface PrezzoListinoRecord {
  readonly numero: 1 | 2 | 3 | 4 | 5 | 6
  /** Stringa decimale (punto), al piu' otto cifre intere e sei decimali; `null` = listino vuoto. */
  readonly prezzo: string | null
  /** Cascata `10+5` (al massimo tre termini fino a 99,99) oppure `null`. */
  readonly sconto: string | null
  readonly provvigione: string | null
}

export interface RecordAddebito {
  /** `ditta|ADD|<codice a cinque cifre>`. */
  readonly legacyKey: string
  readonly codice: string
  readonly descrizione: string
  readonly unitaMisura: string
  readonly tipo: string
  readonly tipoProvvigione: 'SCONTATO' | 'LORDO'
  /** Codice IVA di WasteFlow (della mappa) o `null`. */
  readonly codiceIva: string | null
  /** Codici a tre cifre delle codifiche di WasteFlow (della mappa). */
  readonly gruppo: string
  readonly categoria: string | null
  readonly centroRicavo: string | null
  readonly categoriaStatistica1: string | null
  readonly categoriaStatistica2: string | null
  readonly notaUsoInterno: string | null
  readonly appunti: string | null
  readonly listini: readonly PrezzoListinoRecord[]
}

export type CodiceRecordAddebito =
  | 'FORMA'
  | 'CHIAVE'
  | 'CODICE'
  | 'DESCRIZIONE'
  | 'UNITA_MISURA'
  | 'TIPO'
  | 'TIPO_PROVVIGIONE'
  | 'CODICE_IVA'
  | 'CODIFICA'
  | 'NOTA'
  | 'APPUNTI'
  | 'LISTINI'
  | 'PREZZO'
  | 'CASCATA'

const CHIAVI = [
  'legacyKey',
  'codice',
  'descrizione',
  'unitaMisura',
  'tipo',
  'tipoProvvigione',
  'codiceIva',
  'gruppo',
  'categoria',
  'centroRicavo',
  'categoriaStatistica1',
  'categoriaStatistica2',
  'notaUsoInterno',
  'appunti',
  'listini',
] as const
const CHIAVI_LISTINO = ['numero', 'prezzo', 'sconto', 'provvigione'] as const

export const DESCRIZIONE_ADDEBITO_MAX = 45
export const NOTA_USO_INTERNO_MAX = 45
export const APPUNTI_MAX = 2000
const UNITA_MISURA = /^[A-Z0-9/%#]{1,3}$/
const PREZZO = /^\d{1,8}(\.\d{1,6})?$/
const TERMINE_CASCATA = /^\d{1,2}(\.\d{1,2})?$/
// eslint-disable-next-line no-control-regex
const CONTROLLO = /[\u0000-\u001f\u007f]/
// Il testo libero puo' avere a capo e tabulazioni (appunti), nessun altro carattere di controllo.
// eslint-disable-next-line no-control-regex
const CONTROLLO_TESTO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

function riga(codice: CodiceRecordAddebito): never {
  throw new PacchettoError('RIGA_NON_VALIDA', `addebiti: ${codice}`)
}

function esatto(v: unknown, chiavi: readonly string[], codice: CodiceRecordAddebito) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return riga(codice)
  const o = v as Record<string, unknown>
  const k = Object.keys(o)
  if (k.length !== chiavi.length || !chiavi.every(c => c in o)) return riga(codice)
  return o
}

function cascata(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string') return riga('CASCATA')
  const termini = v.split('+')
  if (termini.length > 3 || !termini.every(t => TERMINE_CASCATA.test(t))) return riga('CASCATA')
  return v
}

/** Il codice deve essere uno di quelli della mappa per quel genere: il pacchetto non puo' inventarne. */
function codifica(
  v: unknown,
  genere: GenereCodificaMappa,
  mappa: MappaImport,
  obbligatoria: boolean
): string | null {
  if (v === null && !obbligatoria) return null
  if (typeof v !== 'string' || !/^\d{3}$/.test(v)) return riga('CODIFICA')
  const ammessa = mappa.addebiti?.codifiche.some(c => c.genere === genere && c.codice === v)
  return ammessa === true ? v : riga('CODIFICA')
}

export function validaRecordAddebito(valore: unknown, mappa: MappaImport): RecordAddebito {
  const o = esatto(valore, CHIAVI, 'FORMA')
  if (mappa.addebiti === undefined) return riga('FORMA')
  if (typeof o.codice !== 'string' || !/^\d{5}$/.test(o.codice) || o.codice === '00000') {
    return riga('CODICE')
  }
  if (o.legacyKey !== chiaveAddebito(mappa.ditta, o.codice)) return riga('CHIAVE')

  if (typeof o.descrizione !== 'string') return riga('DESCRIZIONE')
  const descrizione = o.descrizione
  if (
    descrizione !== descrizione.trim() ||
    descrizione.length < 1 ||
    descrizione.length > DESCRIZIONE_ADDEBITO_MAX ||
    CONTROLLO.test(descrizione)
  ) {
    return riga('DESCRIZIONE')
  }
  if (typeof o.unitaMisura !== 'string' || !UNITA_MISURA.test(o.unitaMisura)) {
    return riga('UNITA_MISURA')
  }
  if (typeof o.tipo !== 'string' || !tipoAmmessoInArchivio(o.tipo)) return riga('TIPO')
  if (
    famigliaTipo(o.tipo) === 'QUANTITA_MOVIMENTI' &&
    o.unitaMisura !== 'KG' &&
    o.unitaMisura !== 'TON'
  ) {
    return riga('UNITA_MISURA')
  }
  if (o.tipoProvvigione !== 'SCONTATO' && o.tipoProvvigione !== 'LORDO') {
    return riga('TIPO_PROVVIGIONE')
  }
  let codiceIva: string | null = null
  if (o.codiceIva !== null) {
    if (typeof o.codiceIva !== 'string') return riga('CODICE_IVA')
    const noto = mappa.addebiti.codiciIva.some(c => c.codice === o.codiceIva)
    if (!noto) return riga('CODICE_IVA')
    codiceIva = o.codiceIva
  }
  const gruppo = codifica(o.gruppo, 'GRUPPO', mappa, true) as string
  const categoria = codifica(o.categoria, 'CATEGORIA', mappa, false)
  const centroRicavo = codifica(o.centroRicavo, 'CENTRO_RICAVO', mappa, false)
  const categoriaStatistica1 = codifica(
    o.categoriaStatistica1,
    'CATEGORIA_STATISTICA_1',
    mappa,
    false
  )
  const categoriaStatistica2 = codifica(
    o.categoriaStatistica2,
    'CATEGORIA_STATISTICA_2',
    mappa,
    false
  )

  let notaUsoInterno: string | null = null
  if (o.notaUsoInterno !== null) {
    if (
      typeof o.notaUsoInterno !== 'string' ||
      o.notaUsoInterno.length < 1 ||
      o.notaUsoInterno.length > NOTA_USO_INTERNO_MAX ||
      o.notaUsoInterno !== o.notaUsoInterno.trim() ||
      CONTROLLO.test(o.notaUsoInterno)
    ) {
      return riga('NOTA')
    }
    notaUsoInterno = o.notaUsoInterno
  }
  let appunti: string | null = null
  if (o.appunti !== null) {
    if (
      typeof o.appunti !== 'string' ||
      o.appunti.length < 1 ||
      o.appunti.length > APPUNTI_MAX ||
      o.appunti !== o.appunti.trim() ||
      CONTROLLO_TESTO.test(o.appunti)
    ) {
      return riga('APPUNTI')
    }
    appunti = o.appunti
  }

  if (!Array.isArray(o.listini) || o.listini.length !== 6) return riga('LISTINI')
  const listini = (o.listini as unknown[]).map((x, i): PrezzoListinoRecord => {
    const l = esatto(x, CHIAVI_LISTINO, 'LISTINI')
    if (l.numero !== i + 1) return riga('LISTINI')
    let prezzo: string | null = null
    if (l.prezzo !== null) {
      if (typeof l.prezzo !== 'string' || !PREZZO.test(l.prezzo)) return riga('PREZZO')
      prezzo = l.prezzo
    }
    return {
      numero: (i + 1) as PrezzoListinoRecord['numero'],
      prezzo,
      sconto: cascata(l.sconto),
      provvigione: cascata(l.provvigione),
    }
  })

  return {
    legacyKey: o.legacyKey as string,
    codice: o.codice,
    descrizione,
    unitaMisura: o.unitaMisura,
    tipo: o.tipo,
    tipoProvvigione: o.tipoProvvigione,
    codiceIva,
    gruppo,
    categoria,
    centroRicavo,
    categoriaStatistica1,
    categoriaStatistica2,
    notaUsoInterno,
    appunti,
    listini,
  }
}
