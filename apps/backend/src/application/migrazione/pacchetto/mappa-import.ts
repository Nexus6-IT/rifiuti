/**
 * Mappa di import (`wasteflow-mappa/1`): la scrive l'operatore, viaggia col pacchetto e la sua
 * impronta finisce nel lotto. Dice come i codici del gestionale precedente diventano id e codici di WasteFlow.
 *
 * REGOLA: la mappa NON contiene dati personali. Per questo lo schema e' CHIUSO (ogni chiave e'
 * elencata, una chiave sconosciuta e' un errore: niente campi liberi dove infilare un nome) e ogni
 * stringa e' vincolata da un pattern stretto. In piu' nessun valore puo' somigliare a un codice
 * fiscale di persona fisica, a un indirizzo e-mail o a un numero di telefono. Una partita IVA
 * (11 cifre) e' ammessa solo negli agganci: identifica la ditta, non una persona.
 *
 * Nessuna dipendenza da Prisma o NestJS (la usa anche `migrazione:prepara`, che gira sulla workstation).
 */
import { createHash } from 'crypto'
import { PacchettoError } from './errori-pacchetto'

export const FORMATO_MAPPA = 'wasteflow-mappa/1'

export type VersoCausale = 'CARICO' | 'SCARICO'

export interface MappaRegistro {
  /** `REG1..REG4` o codice del magazzino del gestionale precedente. */
  readonly legacy: string
  readonly registroId: string
}
export interface MappaUnitaLocale {
  /** Soggetto proprio del gestionale precedente, forma `X<sede>.<ul>` (VERSIS XRENTRI). */
  readonly legacy: string
  readonly sedeId: string
  readonly unitaLocaleId: string | null
}
export interface MappaCausale {
  /** `OPER` del gestionale precedente (2 cifre). */
  readonly oper: string
  /** Codice della causale F2-5 (catalogo `causali_registro`). */
  readonly causale: string
  readonly verso: VersoCausale
  /** Le corrispondenze `dedotta` di `oper.ts` vanno confermate una per una dall'operatore. */
  readonly confermata: boolean
}
export interface MappaAggancio {
  /** Partita IVA della ditta gia' presente in WasteFlow. */
  readonly partitaIva: string
  readonly dittaId: string
}

/** Generi di codifica dell'archivio addebiti (stessi valori di `genere_codifica_addebito`). */
export const GENERI_CODIFICA_ADDEBITO = [
  'GRUPPO',
  'CATEGORIA',
  'CATEGORIA_STATISTICA_1',
  'CATEGORIA_STATISTICA_2',
  'CENTRO_RICAVO',
] as const
export type GenereCodificaMappa = (typeof GENERI_CODIFICA_ADDEBITO)[number]

export interface MappaCodiceIva {
  /** `ADDEBITI.IVA` del gestionale precedente (1-3 caratteri). */
  readonly legacy: string
  /** Codice IVA GIA' presente in WasteFlow (`codici_iva.codice`): non se ne creano di nuovi. */
  readonly codice: string
}
export interface MappaCondizionePagamento {
  /** `CONDIZIONI DI PAGAMENTO.COD` del gestionale precedente. */
  readonly legacy: string
  /** Condizione GIA' presente in WasteFlow (`condizioni_pagamento.codice`). */
  readonly codice: string
}
export interface MappaCodifica {
  readonly genere: GenereCodificaMappa
  /** Valore nel gestionale precedente (`GRUPPO`, `CATADD`, `CENTROCR`, `CATSTAT1`, `CATSTAT2`). */
  readonly legacy: string
  /** Codice a tre cifre di una codifica GIA' presente in WasteFlow per quel genere. */
  readonly codice: string
}
/**
 * Corrispondenze del catalogo addebiti (pezzo I12a), tutte verso codici che ESISTONO gia' in
 * azienda: l'import non crea mai codici IVA, condizioni di pagamento o codifiche. Facoltativa: senza
 * sezione l'ambito ADDEBITI non si prepara (nessun altro ambito cambia).
 */
export interface MappaAddebiti {
  readonly codiciIva: readonly MappaCodiceIva[]
  readonly condizioniPagamento: readonly MappaCondizionePagamento[]
  readonly codifiche: readonly MappaCodifica[]
}

/** Corrispondenza semplice «valore del gestionale precedente -> codice di WasteFlow che esiste gia'». */
export interface MappaCorrispondenza {
  readonly legacy: string
  readonly codice: string
}
/**
 * Corrispondenze dei contratti (pezzo I12b), tutte verso codici che ESISTONO gia' in azienda: l'import
 * non crea mai condizioni di pagamento, registri IVA, categorie o tipi di contratto, codici IVA o
 * codifiche. Facoltativa: senza sezione l'ambito CONTRATTI non si prepara. `codiciIva` e `codifiche`
 * (categoria e centro di ricavo) servono alle righe di addebito.
 */
export interface MappaContratti {
  readonly condizioniPagamento: readonly MappaCorrispondenza[]
  readonly registriIva: readonly MappaCorrispondenza[]
  readonly categorieContratto: readonly MappaCorrispondenza[]
  readonly tipiContratto: readonly MappaCorrispondenza[]
  readonly codiciIva: readonly MappaCorrispondenza[]
  readonly codifiche: readonly MappaCodifica[]
}

export interface MappaImport {
  readonly formato: typeof FORMATO_MAPPA
  /** Azienda di WasteFlow a cui appartiene la mappa (UUID: non e' un dato personale). */
  readonly tenantId: string
  /** Ditta del gestionale precedente, 4 cifre. */
  readonly ditta: string
  readonly anno: number
  /** Data di taglio `AAAA-MM-GG`. */
  readonly dataTaglio: string
  readonly registri: readonly MappaRegistro[]
  readonly unitaLocali: readonly MappaUnitaLocale[]
  readonly causali: readonly MappaCausale[]
  readonly agganci: readonly MappaAggancio[]
  /** Solo se la mappa la contiene (I12a): assente, la chiave non compare e l'impronta non cambia. */
  readonly addebiti?: MappaAddebiti
  /** Solo se la mappa la contiene (I12b): assente, la chiave non compare e l'impronta non cambia. */
  readonly contratti?: MappaContratti
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CODICE_LEGACY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/
const OPER = /^[0-9]{2}$/
const CAUSALE = /^[A-Z0-9][A-Z0-9_]{0,99}$/
/** Codice del gestionale precedente di una unita' locale propria: `X` + sede (1-6) `.` UL (1-4). Mai un telefono (comincia per lettera). */
const UNITA_LOCALE_PROPRIA = /^X[0-9A-Za-z]{1,6}\.[0-9A-Za-z]{1,4}$/
const DATA = /^\d{4}-\d{2}-\d{2}$/
/** Codice IVA o condizione di pagamento: corto, alfanumerico (mai un testo libero). */
const CODICE_CORTO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,9}$/
/** Valore di una codifica del gestionale precedente: puo' essere una breve descrizione (`GRUPPO` e' 50). */
const VALORE_CODIFICA_LEGACY = /^[\p{L}\p{N}][\p{L}\p{N} ._/'&()+,-]{0,49}$/u
const CODICE_CODIFICA = /^\d{1,3}$/
// Codice fiscale di persona fisica (anche con omocodia) e di persona giuridica (11 cifre) non
// compaiono mai: l'unico identificativo fiscale ammesso e' la partita IVA degli agganci.
const SOMIGLIA_CF = /[A-Z]{6}[0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]/i
const SOMIGLIA_EMAIL = /\S+@\S+\.\S+/
const SOMIGLIA_TELEFONO = /(?:\+|00)?\d[\d\s./-]{7,}\d/

function errore(dove: string, motivo: string): never {
  throw new PacchettoError('MAPPA_NON_VALIDA', `${dove}: ${motivo}`)
}

function oggetto(v: unknown, dove: string, chiavi: readonly string[]): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) errore(dove, 'atteso un oggetto')
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o)) {
    if (!chiavi.includes(k)) errore(dove, 'chiave non prevista')
  }
  for (const k of chiavi) {
    if (!(k in o)) errore(dove, `manca «${k}»`)
  }
  return o
}

function lista(v: unknown, dove: string): unknown[] {
  if (!Array.isArray(v)) errore(dove, 'atteso un elenco')
  return v as unknown[]
}

function stringa(v: unknown, dove: string, pattern: RegExp): string {
  if (typeof v !== 'string' || !pattern.test(v)) errore(dove, 'valore non valido')
  return v as string
}

function nessunDatoPersonale(valore: string, dove: string): void {
  if (SOMIGLIA_CF.test(valore))
    errore(dove, 'somiglia a un codice fiscale: dato personale non ammesso')
  if (SOMIGLIA_EMAIL.test(valore))
    errore(dove, 'somiglia a un indirizzo e-mail: dato personale non ammesso')
  if (SOMIGLIA_TELEFONO.test(valore))
    errore(dove, 'somiglia a un numero di telefono: dato personale non ammesso')
}

/** Controllo di Luhn della partita IVA italiana (11 cifre). */
export function partitaIvaItalianaValida(p: string): boolean {
  if (!/^[0-9]{11}$/.test(p)) return false
  let somma = 0
  for (let i = 0; i < 10; i++) {
    let c = Number(p[i])
    if (i % 2 === 1) {
      c *= 2
      if (c > 9) c -= 9
    }
    somma += c
  }
  return (10 - (somma % 10)) % 10 === Number(p[10])
}

function senzaDuplicati(valori: readonly string[], dove: string): void {
  if (new Set(valori).size !== valori.length) errore(dove, 'voci duplicate')
}

function validaMappaAddebiti(v: unknown): MappaAddebiti {
  const o = oggetto(v, 'addebiti', ['codiciIva', 'condizioniPagamento', 'codifiche'])
  const codiciIva = lista(o.codiciIva, 'addebiti.codiciIva').map((r, i) => {
    const x = oggetto(r, `addebiti.codiciIva[${i}]`, ['legacy', 'codice'])
    return {
      legacy: stringa(x.legacy, `addebiti.codiciIva[${i}].legacy`, CODICE_CORTO),
      codice: stringa(x.codice, `addebiti.codiciIva[${i}].codice`, /^[A-Za-z0-9]{1,3}$/),
    }
  })
  senzaDuplicati(
    codiciIva.map(c => c.legacy.trim().toUpperCase()),
    'addebiti.codiciIva'
  )
  const condizioniPagamento = lista(o.condizioniPagamento, 'addebiti.condizioniPagamento').map(
    (r, i) => {
      const x = oggetto(r, `addebiti.condizioniPagamento[${i}]`, ['legacy', 'codice'])
      return {
        legacy: stringa(x.legacy, `addebiti.condizioniPagamento[${i}].legacy`, CODICE_CORTO),
        codice: stringa(x.codice, `addebiti.condizioniPagamento[${i}].codice`, CODICE_CORTO),
      }
    }
  )
  senzaDuplicati(
    condizioniPagamento.map(c => c.legacy.trim().toUpperCase()),
    'addebiti.condizioniPagamento'
  )
  const codifiche = lista(o.codifiche, 'addebiti.codifiche').map((r, i): MappaCodifica => {
    const x = oggetto(r, `addebiti.codifiche[${i}]`, ['genere', 'legacy', 'codice'])
    if (!(GENERI_CODIFICA_ADDEBITO as readonly unknown[]).includes(x.genere)) {
      errore(`addebiti.codifiche[${i}].genere`, 'genere non ammesso')
    }
    return {
      genere: x.genere as GenereCodificaMappa,
      legacy: stringa(x.legacy, `addebiti.codifiche[${i}].legacy`, VALORE_CODIFICA_LEGACY),
      // Come `normalizzaCodificaAddebito`: un codice numerico si riempie a tre cifre.
      codice: stringa(x.codice, `addebiti.codifiche[${i}].codice`, CODICE_CODIFICA).padStart(
        3,
        '0'
      ),
    }
  })
  // Lo stesso valore legacy puo' stare in generi diversi (`1` come gruppo e come categoria), mai due
  // volte nello stesso: la traduzione sarebbe ambigua. Il confronto ignora le maiuscole, come il server.
  senzaDuplicati(
    codifiche.map(c => `${c.genere}|${c.legacy.toUpperCase()}`),
    'addebiti.codifiche'
  )
  return { codiciIva, condizioniPagamento, codifiche }
}

const CHIAVI_CONTRATTI = [
  'condizioniPagamento',
  'registriIva',
  'categorieContratto',
  'tipiContratto',
  'codiciIva',
  'codifiche',
] as const

function corrispondenze(
  v: unknown,
  dove: string,
  patternCodice: RegExp
): readonly MappaCorrispondenza[] {
  const voci = lista(v, dove).map((r, i) => {
    const x = oggetto(r, `${dove}[${i}]`, ['legacy', 'codice'])
    return {
      legacy: stringa(x.legacy, `${dove}[${i}].legacy`, CODICE_CORTO),
      codice: stringa(x.codice, `${dove}[${i}].codice`, patternCodice),
    }
  })
  senzaDuplicati(
    voci.map(c => c.legacy.trim().toUpperCase()),
    dove
  )
  return voci
}

function validaMappaContratti(v: unknown): MappaContratti {
  const o = oggetto(v, 'contratti', CHIAVI_CONTRATTI)
  const codifiche = lista(o.codifiche, 'contratti.codifiche').map((r, i): MappaCodifica => {
    const x = oggetto(r, `contratti.codifiche[${i}]`, ['genere', 'legacy', 'codice'])
    // Alle righe servono solo categoria e centro di ricavo.
    if (x.genere !== 'CATEGORIA' && x.genere !== 'CENTRO_RICAVO') {
      errore(`contratti.codifiche[${i}].genere`, 'genere non ammesso (CATEGORIA o CENTRO_RICAVO)')
    }
    return {
      genere: x.genere as GenereCodificaMappa,
      legacy: stringa(x.legacy, `contratti.codifiche[${i}].legacy`, VALORE_CODIFICA_LEGACY),
      codice: stringa(x.codice, `contratti.codifiche[${i}].codice`, CODICE_CODIFICA).padStart(
        3,
        '0'
      ),
    }
  })
  senzaDuplicati(
    codifiche.map(c => `${c.genere}|${c.legacy.toUpperCase()}`),
    'contratti.codifiche'
  )
  return {
    condizioniPagamento: corrispondenze(
      o.condizioniPagamento,
      'contratti.condizioniPagamento',
      CODICE_CORTO
    ),
    registriIva: corrispondenze(o.registriIva, 'contratti.registriIva', CODICE_CORTO),
    categorieContratto: corrispondenze(
      o.categorieContratto,
      'contratti.categorieContratto',
      CODICE_CORTO
    ),
    tipiContratto: corrispondenze(o.tipiContratto, 'contratti.tipiContratto', CODICE_CORTO),
    codiciIva: corrispondenze(o.codiciIva, 'contratti.codiciIva', /^[A-Za-z0-9]{1,3}$/),
    codifiche,
  }
}

/** Valida una mappa gia' letta da JSON. @throws PacchettoError `MAPPA_NON_VALIDA` */
export function validaMappa(json: unknown): MappaImport {
  const m = oggetto(json, 'mappa', [
    'formato',
    'tenantId',
    'ditta',
    'anno',
    'dataTaglio',
    'registri',
    'unitaLocali',
    'causali',
    'agganci',
    ...(json !== null && typeof json === 'object' && 'addebiti' in json ? ['addebiti'] : []),
    ...(json !== null && typeof json === 'object' && 'contratti' in json ? ['contratti'] : []),
  ])
  if (m.formato !== FORMATO_MAPPA) {
    throw new PacchettoError('FORMATO_SCONOSCIUTO', `la mappa non e' ${FORMATO_MAPPA}`)
  }
  const tenantId = stringa(m.tenantId, 'tenantId', UUID).toLowerCase()
  const ditta = stringa(m.ditta, 'ditta', /^\d{4}$/)
  if (typeof m.anno !== 'number' || !Number.isInteger(m.anno) || m.anno < 1990 || m.anno > 2100) {
    errore('anno', 'atteso un intero fra 1990 e 2100')
  }
  const dataTaglio = stringa(m.dataTaglio, 'dataTaglio', DATA)
  if (
    Number.isNaN(Date.parse(`${dataTaglio}T00:00:00Z`)) ||
    !new Date(`${dataTaglio}T00:00:00Z`).toISOString().startsWith(dataTaglio)
  ) {
    errore('dataTaglio', 'data inesistente')
  }
  if (Number(dataTaglio.slice(0, 4)) !== m.anno) {
    errore('dataTaglio', "deve cadere nell'anno della mappa")
  }

  const registri = lista(m.registri, 'registri').map((r, i) => {
    const o = oggetto(r, `registri[${i}]`, ['legacy', 'registroId'])
    return {
      legacy: stringa(o.legacy, `registri[${i}].legacy`, CODICE_LEGACY),
      registroId: stringa(o.registroId, `registri[${i}].registroId`, UUID).toLowerCase(),
    }
  })
  senzaDuplicati(
    registri.map(r => r.legacy),
    'registri'
  )

  const unitaLocali = lista(m.unitaLocali, 'unitaLocali').map((r, i) => {
    const o = oggetto(r, `unitaLocali[${i}]`, ['legacy', 'sedeId', 'unitaLocaleId'])
    return {
      legacy: stringa(o.legacy, `unitaLocali[${i}].legacy`, CODICE_LEGACY),
      sedeId: stringa(o.sedeId, `unitaLocali[${i}].sedeId`, UUID).toLowerCase(),
      unitaLocaleId:
        o.unitaLocaleId === null
          ? null
          : stringa(o.unitaLocaleId, `unitaLocali[${i}].unitaLocaleId`, UUID).toLowerCase(),
    }
  })
  senzaDuplicati(
    unitaLocali.map(r => r.legacy),
    'unitaLocali'
  )

  const causali = lista(m.causali, 'causali').map((r, i) => {
    const o = oggetto(r, `causali[${i}]`, ['oper', 'causale', 'verso', 'confermata'])
    if (o.verso !== 'CARICO' && o.verso !== 'SCARICO')
      errore(`causali[${i}].verso`, 'CARICO o SCARICO')
    if (typeof o.confermata !== 'boolean') errore(`causali[${i}].confermata`, 'atteso true o false')
    return {
      oper: stringa(o.oper, `causali[${i}].oper`, OPER),
      causale: stringa(o.causale, `causali[${i}].causale`, CAUSALE),
      verso: o.verso as VersoCausale,
      confermata: o.confermata,
    }
  })
  senzaDuplicati(
    causali.map(c => c.oper),
    'causali'
  )

  const agganci = lista(m.agganci, 'agganci').map((r, i) => {
    const o = oggetto(r, `agganci[${i}]`, ['partitaIva', 'dittaId'])
    const partitaIva = stringa(o.partitaIva, `agganci[${i}].partitaIva`, /^[0-9]{11}$/)
    if (!partitaIvaItalianaValida(partitaIva))
      errore(`agganci[${i}].partitaIva`, 'cifra di controllo errata')
    return { partitaIva, dittaId: stringa(o.dittaId, `agganci[${i}].dittaId`, UUID).toLowerCase() }
  })
  senzaDuplicati(
    agganci.map(a => a.partitaIva),
    'agganci'
  )

  const addebiti = 'addebiti' in m ? validaMappaAddebiti(m.addebiti) : undefined
  const contratti = 'contratti' in m ? validaMappaContratti(m.contratti) : undefined

  // Difesa in profondita': nessuna stringa della mappa (salvo la P.IVA degli agganci, gia' validata
  // per intero) puo' somigliare a un dato personale.
  const daControllare: Array<[string, string]> = []
  registri.forEach((r, i) => daControllare.push([`registri[${i}].legacy`, r.legacy]))
  // Il codice di una unita' locale PROPRIA (VERSIS `XRENTRI:X<sede>.<ul>`) ha una lunga serie di cifre
  // e punto che somiglierebbe a un telefono: lo si riconosce per FORMA, e solo in questo campo.
  // Una forma diversa (es. un numero di telefono) resta soggetta al controllo.
  unitaLocali.forEach((r, i) => {
    if (!UNITA_LOCALE_PROPRIA.test(r.legacy))
      daControllare.push([`unitaLocali[${i}].legacy`, r.legacy])
  })
  causali.forEach((c, i) => daControllare.push([`causali[${i}].causale`, c.causale]))
  if (addebiti !== undefined) {
    addebiti.codiciIva.forEach((c, i) => {
      daControllare.push([`addebiti.codiciIva[${i}].legacy`, c.legacy])
    })
    addebiti.condizioniPagamento.forEach((c, i) => {
      daControllare.push([`addebiti.condizioniPagamento[${i}].legacy`, c.legacy])
    })
    addebiti.codifiche.forEach((c, i) => {
      daControllare.push([`addebiti.codifiche[${i}].legacy`, c.legacy])
    })
  }
  if (contratti !== undefined) {
    for (const chiave of CHIAVI_CONTRATTI) {
      const voci = contratti[chiave] as ReadonlyArray<{ legacy: string }>
      voci.forEach((c, i) => daControllare.push([`contratti.${chiave}[${i}].legacy`, c.legacy]))
    }
  }
  for (const [dove, valore] of daControllare) nessunDatoPersonale(valore, dove)

  return {
    formato: FORMATO_MAPPA,
    tenantId,
    ditta,
    anno: m.anno as number,
    dataTaglio,
    registri,
    unitaLocali,
    causali,
    agganci,
    ...(addebiti === undefined ? {} : { addebiti }),
    ...(contratti === undefined ? {} : { contratti }),
  }
}

/** JSON canonico: chiavi ordinate, nessuno spazio. Stesso contenuto, stessi byte. */
export function serializzaCanonico(valore: unknown): string {
  const ordina = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(ordina)
    if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return Object.fromEntries(
        Object.keys(o)
          .sort()
          .map(k => [k, ordina(o[k])])
      )
    }
    return v
  }
  return JSON.stringify(ordina(valore))
}

/** Impronta SHA-256 (esadecimale) della mappa, indipendente da spazi e ordine delle chiavi. */
export function improntaMappa(mappa: MappaImport): string {
  return createHash('sha256').update(serializzaCanonico(mappa)).digest('hex')
}
