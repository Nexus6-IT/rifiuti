/**
 * Record delle fasi dell'ambito CONTRATTI (pezzo I12b) e loro validazione: `clienti`, `contratti`,
 * `elenchi`, `righe`. Pura: la usano `migrazione:prepara` (workstation) e il caricamento lato server, che
 * NON si fida del pacchetto e rivalida ogni riga con le STESSE regole del motore 4.1/4.2
 * (`validaContrattoCliente`, `validaElenco`, `validaRiga`). Gli errori non riportano mai valori: solo la
 * fase e il nome del campo.
 *
 * I riferimenti a codici di WasteFlow (condizione di pagamento, registro IVA, categoria e tipo del
 * contratto, codice IVA e codifiche delle righe) sono i CODICI della mappa, non id: il server li risolve
 * nell'azienda e, se uno non esiste, ferma il blocco. Importi sempre stringhe decimali, mai `number`.
 */
import {
  chiaveContratto,
  chiaveElenco,
  chiaveMarcatore,
  chiaveRigaAddebito,
  chiaveSede,
  chiaveSoggetto,
} from '../../../domain/migrazione/chiavi-legacy'
import {
  validaContrattoCliente,
  type DatiContrattoCliente,
} from '../../../domain/contratti-cliente/regole-contratto-cliente'
import type { PeriodoFatturazione } from '../../../domain/contratti-cliente/periodi-fatturazione'
import { normalizzaElenco, validaElenco } from '../../../domain/listino/elenco-addebiti'
import { validaRiga, type DatiRiga } from '../../../domain/listino/riga-addebito'
import type { Scaglione } from '../../../domain/listino/prezzo-speciale'
import type { Scadenza } from '../../../domain/listino/scadenze-fisse'
import { PacchettoError } from './errori-pacchetto'
import type { MappaContratti, MappaImport } from './mappa-import'

// ---------------------------------------------------------------------------------------------
// Forme
// ---------------------------------------------------------------------------------------------

export interface RecordClienteContratto {
  /** `ditta|C|<COD di CLIFOR>`. */
  readonly legacyKey: string
  readonly codice: string
  /** Chiave della sede legale importata dalle anagrafiche (I4): `ditta|C|<COD>|SL`. */
  readonly sedeKey: string
}

export type StatoContrattoImport = 'ATTIVO' | 'SOSPESO' | 'SOSPESO_MOVIMENTI' | 'ANNULLATO'

export interface RecordContrattoImport {
  /** `ditta|CTR|<cliente>|<contratto>`. */
  readonly legacyKey: string
  readonly clienteKey: string
  /** Cliente a cui fatturare se diverso; `null` = lo stesso. */
  readonly clienteFatturazioneKey: string | null
  readonly numero: string
  readonly descrizione: string
  readonly stato: StatoContrattoImport
  readonly dataInizio: string
  readonly dataFine: string | null
  readonly dataStipula: string | null
  /** Codici di WasteFlow della mappa o `null`. */
  readonly categoria: string | null
  readonly tipo: string | null
  readonly condizionePagamento: string | null
  readonly registroIva: string | null
  readonly rinnovoAutomatico: boolean
  readonly codiceRinnovo: 'S' | 'N' | null
  readonly incrementoIstat: boolean
  readonly commessa: string | null
  readonly validitaQuantita: number | null
  readonly validitaUnita: 'A' | 'S' | 'M' | 'G' | null
  readonly sogliaDal: string | null
  readonly sogliaImporto: string | null
  readonly sogliaIvaEsclusa: boolean
  readonly ritenutaPercentuale: string | null
  readonly annotazioni: readonly string[]
  readonly periodi: readonly PeriodoFatturazione[]
  /** Solo per `ANNULLATO` (il CHECK lo vuole). */
  readonly motivoAnnullo: string | null
}

export interface RecordElencoImport {
  /** `ditta|ELE|<cliente>|<contratto>|<elenco>`. */
  readonly legacyKey: string
  readonly contrattoKey: string
  readonly codice: string
  readonly descrizione: string
  readonly nota1: string | null
  readonly nota2: string | null
  /** `true` solo per l'elenco `PRE` creato dall'import (righe con elenco `000` o vuoto). */
  readonly predefinito: boolean
}

export type TipoMarcatoreImport = 'SCADENZA_FISSO' | 'PERIODO_CANONE'

export interface MarcatorePregresso {
  readonly tipo: TipoMarcatoreImport
  /** `AAAA-MM-GG` (scadenza) o `AAAA-MM-GG/AAAA-MM-GG` (periodo del canone). */
  readonly chiaveCompetenza: string
}

export interface RecordRigaImport {
  /** `ditta|RIG|<COD di ADDEBCON>`. */
  readonly legacyKey: string
  readonly elencoKey: string
  readonly tipo: string
  /** Solo `CER`: sei cifre; l'asterisco lo decide il catalogo al caricamento. */
  readonly cerCifre: string | null
  /** Solo i tipi diversi da `CER`: codice a cinque cifre dell'addebito importato in I12a. */
  readonly addebitoCodice: string | null
  readonly riferimento: string | null
  readonly tipoQuantita: 'PESO_NETTO' | 'PESO_LORDO' | 'VOLUME' | 'UNO' | null
  readonly quantitaFissa: string | null
  readonly unitaMisura: string
  readonly prezzo: string | null
  readonly prezzoSpeciale: boolean
  readonly sconto: string | null
  readonly provvigione: string | null
  readonly tipoProvvigione: 'SCONTATO' | 'LORDO' | null
  /** Codice IVA di WasteFlow; `null` = quello dell'addebito (se anche quello manca il blocco si ferma). */
  readonly codiceIva: string | null
  readonly categoria: string | null
  readonly centroRicavo: string | null
  readonly applicaA: 'DOCUMENTO' | 'PERIODO' | 'PROGRESSIVO_DA_DATA' | 'CONGUAGLIO_365' | null
  readonly condizioniRiferite: string | null
  readonly condizione: number | null
  readonly minimoFatturabile: string | null
  readonly minimoPerCategoria: boolean
  readonly riferimentoGiorno: number | null
  readonly riferimentoMese: number | null
  readonly statoFisico: string | null
  readonly operazione: string | null
  readonly scaglioni: readonly Scaglione[]
  readonly scadenze: readonly Scadenza[]
  /** Pregresso gia' fatturato fino al taglio, da scrivere con la riga. */
  readonly marcatori: readonly MarcatorePregresso[]
}

export type CodiceRecordContratti =
  | 'FORMA'
  | 'CHIAVE'
  | 'CLIENTE'
  | 'CONTRATTO'
  | 'ELENCO'
  | 'RIGA'
  | 'CODIFICA'
  | 'MARCATORE'

function riga(fase: string, codice: CodiceRecordContratti): never {
  throw new PacchettoError('RIGA_NON_VALIDA', `${fase}: ${codice}`)
}

function esatto(
  v: unknown,
  chiavi: readonly string[],
  fase: string,
  codice: CodiceRecordContratti = 'FORMA'
): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return riga(fase, codice)
  const o = v as Record<string, unknown>
  const k = Object.keys(o)
  if (k.length !== chiavi.length || !chiavi.every(c => c in o)) return riga(fase, codice)
  return o
}

const sceltaOpz = (v: unknown, ammessi: readonly string[], fase: string): string | null => {
  if (v === null) return null
  if (typeof v !== 'string' || !ammessi.includes(v)) return riga(fase, 'FORMA')
  return v
}
const testoOpz = (v: unknown, fase: string, max: number): string | null => {
  if (v === null) return null
  // eslint-disable-next-line no-control-regex
  if (typeof v !== 'string' || v.length < 1 || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) {
    return riga(fase, 'FORMA')
  }
  return v
}
const booleano = (v: unknown, fase: string): boolean =>
  typeof v === 'boolean' ? v : riga(fase, 'FORMA')

/** Il codice della mappa deve essere fra quelli ammessi dalla sezione `contratti`. */
function codiceMappato(
  v: unknown,
  ammessi: ReadonlyArray<{ codice: string }>,
  fase: string
): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !ammessi.some(c => c.codice === v)) return riga(fase, 'CODIFICA')
  return v
}

function sezione(mappa: MappaImport, fase: string): MappaContratti {
  if (mappa.contratti === undefined) return riga(fase, 'FORMA')
  return mappa.contratti
}

// ---------------------------------------------------------------------------------------------
// clienti
// ---------------------------------------------------------------------------------------------

export function validaRecordClienteContratto(
  valore: unknown,
  mappa: MappaImport
): RecordClienteContratto {
  const o = esatto(valore, ['legacyKey', 'codice', 'sedeKey'], 'clienti')
  sezione(mappa, 'clienti')
  if (typeof o.codice !== 'string') return riga('clienti', 'CLIENTE')
  try {
    if (
      o.legacyKey !== chiaveSoggetto(mappa.ditta, 'C', o.codice) ||
      o.sedeKey !== chiaveSede(mappa.ditta, 'C', o.codice, 'SL')
    ) {
      return riga('clienti', 'CHIAVE')
    }
  } catch {
    return riga('clienti', 'CHIAVE')
  }
  return { legacyKey: o.legacyKey as string, codice: o.codice, sedeKey: o.sedeKey as string }
}

// ---------------------------------------------------------------------------------------------
// contratti
// ---------------------------------------------------------------------------------------------

const CHIAVI_CONTRATTO = [
  'legacyKey', 'clienteKey', 'clienteFatturazioneKey', 'numero', 'descrizione', 'stato',
  'dataInizio', 'dataFine', 'dataStipula', 'categoria', 'tipo', 'condizionePagamento',
  'registroIva', 'rinnovoAutomatico', 'codiceRinnovo', 'incrementoIstat', 'commessa',
  'validitaQuantita', 'validitaUnita', 'sogliaDal', 'sogliaImporto', 'sogliaIvaEsclusa',
  'ritenutaPercentuale', 'annotazioni', 'periodi', 'motivoAnnullo',
] as const // prettier-ignore
const CHIAVI_PERIODO = ['giornoInizio', 'meseInizio', 'giornoFine', 'meseFine'] as const

/** Chiave del cliente di un contratto: `ditta|C|<cod>` e codice a 1-6 caratteri. */
function chiaveCliente(v: unknown, mappa: MappaImport, fase: string): string {
  if (typeof v !== 'string') return riga(fase, 'CHIAVE')
  const m = /^(\d{4})\|C\|([^|]{1,6})$/.exec(v)
  if (m === null) return riga(fase, 'CHIAVE')
  try {
    if (chiaveSoggetto(mappa.ditta, 'C', m[2]) !== v) return riga(fase, 'CHIAVE')
  } catch {
    return riga(fase, 'CHIAVE')
  }
  return v
}

/** Dati del contratto nella forma del dominio, con id segnaposto (non si scrivono mai). */
export function datiContrattoPerValidazione(r: RecordContrattoImport): DatiContrattoCliente {
  return {
    numero: r.numero,
    descrizione: r.descrizione,
    clienteId: 'x',
    clienteFatturazioneId: r.clienteFatturazioneKey === null ? null : 'x',
    sedeId: null,
    categoriaId: null,
    tipoId: null,
    dataInizio: r.dataInizio,
    dataFine: r.dataFine,
    dataStipula: r.dataStipula,
    validitaQuantita: r.validitaQuantita,
    validitaUnita: r.validitaUnita,
    contrattoPrincipaleId: null,
    condizionePagamentoId: null,
    contoCorrenteId: null,
    speseIncassoId: null,
    bolloId: null,
    registroIvaId: null,
    esigibilitaIva: 'IMMEDIATA',
    ritenutaPercentuale: r.ritenutaPercentuale,
    agenteId: null,
    testoFatturazioneId: null,
    codiceDestinatario: null,
    riferimentoAmministrazione: null,
    codiceCig: null,
    codiceCup: null,
    idDocumentoPa: null,
    escludiDichiarazioneIntento: false,
    sogliaDal: r.sogliaDal,
    sogliaImporto: r.sogliaImporto,
    sogliaIvaEsclusa: r.sogliaIvaEsclusa,
    rinnovoAutomatico: r.rinnovoAutomatico,
    codiceRinnovo: r.codiceRinnovo,
    incrementoIstat: r.incrementoIstat,
    commessa: r.commessa,
    annotazioni: [...r.annotazioni],
    periodi: r.periodi.map(p => ({ ...p })),
  }
}

export function validaRecordContrattoImport(
  valore: unknown,
  mappa: MappaImport
): RecordContrattoImport {
  const f = 'contratti'
  const o = esatto(valore, CHIAVI_CONTRATTO, f)
  const s = sezione(mappa, f)
  if (typeof o.legacyKey !== 'string') return riga(f, 'CHIAVE')
  const mk = /^\d{4}\|CTR\|([^|]{1,6})\|([^|]{1,3})$/.exec(o.legacyKey)
  if (mk === null) return riga(f, 'CHIAVE')
  try {
    if (chiaveContratto(mappa.ditta, mk[1], mk[2]) !== o.legacyKey) return riga(f, 'CHIAVE')
  } catch {
    return riga(f, 'CHIAVE')
  }
  const clienteKey = chiaveCliente(o.clienteKey, mappa, f)
  if (clienteKey !== chiaveSoggetto(mappa.ditta, 'C', mk[1])) return riga(f, 'CHIAVE')
  const clienteFatturazioneKey =
    o.clienteFatturazioneKey === null ? null : chiaveCliente(o.clienteFatturazioneKey, mappa, f)

  if (typeof o.numero !== 'string' || typeof o.descrizione !== 'string') return riga(f, 'FORMA')
  const stato = sceltaOpz(o.stato, ['ATTIVO', 'SOSPESO', 'SOSPESO_MOVIMENTI', 'ANNULLATO'], f)
  if (stato === null) return riga(f, 'FORMA')
  const data = (v: unknown): string | null =>
    v === null
      ? null
      : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? v
        : riga(f, 'FORMA')
  const dataInizio = data(o.dataInizio)
  if (dataInizio === null) return riga(f, 'FORMA')
  const validitaQuantita =
    o.validitaQuantita === null
      ? null
      : typeof o.validitaQuantita === 'number'
        ? o.validitaQuantita
        : riga(f, 'FORMA')
  if (!Array.isArray(o.annotazioni) || !o.annotazioni.every(a => typeof a === 'string')) {
    return riga(f, 'FORMA')
  }
  if (!Array.isArray(o.periodi)) return riga(f, 'FORMA')
  const periodi = (o.periodi as unknown[]).map((x): PeriodoFatturazione => {
    const p = esatto(x, CHIAVI_PERIODO, f)
    for (const k of CHIAVI_PERIODO) if (!Number.isInteger(p[k])) return riga(f, 'FORMA')
    return {
      giornoInizio: p.giornoInizio as number,
      meseInizio: p.meseInizio as number,
      giornoFine: p.giornoFine as number,
      meseFine: p.meseFine as number,
    }
  })

  const r: RecordContrattoImport = {
    legacyKey: o.legacyKey,
    clienteKey,
    clienteFatturazioneKey,
    numero: o.numero,
    descrizione: o.descrizione,
    stato: stato as StatoContrattoImport,
    dataInizio,
    dataFine: data(o.dataFine),
    dataStipula: data(o.dataStipula),
    categoria: codiceMappato(o.categoria, s.categorieContratto, f),
    tipo: codiceMappato(o.tipo, s.tipiContratto, f),
    condizionePagamento: codiceMappato(o.condizionePagamento, s.condizioniPagamento, f),
    registroIva: codiceMappato(o.registroIva, s.registriIva, f),
    rinnovoAutomatico: booleano(o.rinnovoAutomatico, f),
    codiceRinnovo: sceltaOpz(o.codiceRinnovo, ['S', 'N'], f) as 'S' | 'N' | null,
    incrementoIstat: booleano(o.incrementoIstat, f),
    commessa: testoOpz(o.commessa, f, 12),
    validitaQuantita,
    validitaUnita: sceltaOpz(o.validitaUnita, ['A', 'S', 'M', 'G'], f) as
      | 'A'
      | 'S'
      | 'M'
      | 'G'
      | null,
    sogliaDal: data(o.sogliaDal),
    sogliaImporto: o.sogliaImporto === null ? null : testoOpz(o.sogliaImporto, f, 14),
    sogliaIvaEsclusa: booleano(o.sogliaIvaEsclusa, f),
    ritenutaPercentuale:
      o.ritenutaPercentuale === null ? null : testoOpz(o.ritenutaPercentuale, f, 6),
    annotazioni: o.annotazioni as string[],
    periodi,
    motivoAnnullo: testoOpz(o.motivoAnnullo, f, 255),
  }
  if ((r.stato === 'ANNULLATO') !== (r.motivoAnnullo !== null)) return riga(f, 'CONTRATTO')
  if (validaContrattoCliente(datiContrattoPerValidazione(r)).length > 0) return riga(f, 'CONTRATTO')
  return r
}

// ---------------------------------------------------------------------------------------------
// elenchi
// ---------------------------------------------------------------------------------------------

export function validaRecordElencoImport(valore: unknown, mappa: MappaImport): RecordElencoImport {
  const f = 'elenchi'
  const o = esatto(
    valore,
    ['legacyKey', 'contrattoKey', 'codice', 'descrizione', 'nota1', 'nota2', 'predefinito'],
    f
  )
  sezione(mappa, f)
  if (typeof o.legacyKey !== 'string' || typeof o.contrattoKey !== 'string')
    return riga(f, 'CHIAVE')
  const mk = /^\d{4}\|ELE\|([^|]{1,6})\|([^|]{1,3})\|([^|]{1,3})$/.exec(o.legacyKey)
  if (mk === null) return riga(f, 'CHIAVE')
  try {
    if (
      chiaveElenco(mappa.ditta, mk[1], mk[2], mk[3]) !== o.legacyKey ||
      chiaveContratto(mappa.ditta, mk[1], mk[2]) !== o.contrattoKey
    ) {
      return riga(f, 'CHIAVE')
    }
  } catch {
    return riga(f, 'CHIAVE')
  }
  if (typeof o.codice !== 'string' || typeof o.descrizione !== 'string') return riga(f, 'FORMA')
  const dati = normalizzaElenco({
    codice: o.codice,
    descrizione: o.descrizione,
    nota1: o.nota1,
    nota2: o.nota2,
  })
  if (typeof o.predefinito !== 'boolean') return riga(f, 'FORMA')
  if (dati.codice !== o.codice || validaElenco(dati).length > 0) return riga(f, 'ELENCO')
  // `PRE` e' riservato all'elenco predefinito creato dall'import, e solo quello e' predefinito.
  if ((dati.codice === 'PRE') !== o.predefinito) return riga(f, 'ELENCO')
  return {
    legacyKey: o.legacyKey,
    contrattoKey: o.contrattoKey,
    codice: dati.codice,
    descrizione: dati.descrizione,
    nota1: dati.nota1,
    nota2: dati.nota2,
    predefinito: o.predefinito,
  }
}

// ---------------------------------------------------------------------------------------------
// righe
// ---------------------------------------------------------------------------------------------

const CHIAVI_RIGA = [
  'legacyKey', 'elencoKey', 'tipo', 'cerCifre', 'addebitoCodice', 'riferimento', 'tipoQuantita',
  'quantitaFissa', 'unitaMisura', 'prezzo', 'prezzoSpeciale', 'sconto', 'provvigione',
  'tipoProvvigione', 'codiceIva', 'categoria', 'centroRicavo', 'applicaA', 'condizioniRiferite',
  'condizione', 'minimoFatturabile', 'minimoPerCategoria', 'riferimentoGiorno', 'riferimentoMese',
  'statoFisico', 'operazione', 'scaglioni', 'scadenze', 'marcatori',
] as const // prettier-ignore
const CHIAVI_SCAGLIONE = [
  'ordine',
  'finoA',
  'prezzo',
  'sconto',
  'provvigione',
  'tipoCalcolo',
] as const
const CHIAVI_SCADENZA = ['ordine', 'giorno', 'mese', 'anno'] as const
const CHIAVI_MARCATORE = ['tipo', 'chiaveCompetenza'] as const

/** Righe nella forma del dominio, con id segnaposto e CER canonico (il catalogo aggiunge l'asterisco al caricamento). */
export function datiRigaPerValidazione(r: RecordRigaImport): DatiRiga {
  const cer =
    r.cerCifre === null
      ? null
      : `${r.cerCifre.slice(0, 2)} ${r.cerCifre.slice(2, 4)} ${r.cerCifre.slice(4)}`
  return {
    tipo: r.tipo,
    cerCode: cer,
    addebitoId: r.tipo === 'CER' ? null : 'x',
    riferimento: r.riferimento,
    descrizione: null,
    tipoQuantita: r.tipoQuantita,
    quantitaFissa: r.quantitaFissa,
    unitaMisura: r.unitaMisura,
    prezzo: r.prezzo,
    prezzoSpeciale: r.prezzoSpeciale,
    sconto: r.sconto,
    codiceIvaId: 'x',
    provvigione: r.provvigione,
    tipoProvvigione: r.tipoProvvigione,
    tipologiaRifiuto: null,
    statoFisico: r.statoFisico,
    operazione: r.operazione,
    categoriaId: r.categoria === null ? null : 'x',
    centroRicavoId: r.centroRicavo === null ? null : 'x',
    applicaA: r.applicaA,
    condizione: r.condizione,
    condizioniRiferite: r.condizioniRiferite,
    minimoFatturabile: r.minimoFatturabile,
    minimoPerCategoria: r.minimoPerCategoria,
    riferimentoGiorno: r.riferimentoGiorno,
    riferimentoMese: r.riferimentoMese,
    periodoScadenze: null,
    periodoExtraDal: null,
    periodoExtraAl: null,
    stimaAnnuaKg: null,
    cerProposta: [],
    addebitiProposti: [],
    appunti: null,
    notaUsoInterno: null,
    scaglioni: r.scaglioni.map(x => ({ ...x })),
    scadenze: r.scadenze.map(x => ({ ...x })),
  }
}

export function validaRecordRigaImport(valore: unknown, mappa: MappaImport): RecordRigaImport {
  const f = 'righe'
  const o = esatto(valore, CHIAVI_RIGA, f)
  const s = sezione(mappa, f)
  if (typeof o.legacyKey !== 'string' || typeof o.elencoKey !== 'string') return riga(f, 'CHIAVE')
  const mr = /^\d{4}\|RIG\|(\d{1,10})$/.exec(o.legacyKey)
  const me = /^\d{4}\|ELE\|([^|]{1,6})\|([^|]{1,3})\|([^|]{1,3})$/.exec(o.elencoKey)
  if (mr === null || me === null) return riga(f, 'CHIAVE')
  try {
    if (
      chiaveRigaAddebito(mappa.ditta, Number(mr[1])) !== o.legacyKey ||
      chiaveElenco(mappa.ditta, me[1], me[2], me[3]) !== o.elencoKey
    ) {
      return riga(f, 'CHIAVE')
    }
  } catch {
    return riga(f, 'CHIAVE')
  }
  if (typeof o.tipo !== 'string' || typeof o.unitaMisura !== 'string') return riga(f, 'FORMA')
  const cerCifre =
    o.cerCifre === null
      ? null
      : typeof o.cerCifre === 'string' && /^\d{6}$/.test(o.cerCifre)
        ? o.cerCifre
        : riga(f, 'FORMA')
  const addebitoCodice =
    o.addebitoCodice === null
      ? null
      : typeof o.addebitoCodice === 'string' &&
          /^\d{5}$/.test(o.addebitoCodice) &&
          o.addebitoCodice !== '00000'
        ? o.addebitoCodice
        : riga(f, 'FORMA')
  if (
    (o.tipo === 'CER') !== (cerCifre !== null) ||
    (o.tipo !== 'CER') !== (addebitoCodice !== null)
  ) {
    return riga(f, 'RIGA')
  }
  const intero = (v: unknown): number | null =>
    v === null ? null : Number.isInteger(v) ? (v as number) : riga(f, 'FORMA')
  const decimale = (v: unknown): string | null =>
    v === null
      ? null
      : typeof v === 'string' && /^\d{1,12}(\.\d{1,6})?$/.test(v)
        ? v
        : riga(f, 'FORMA')
  const cascata = (v: unknown): string | null =>
    v === null ? null : typeof v === 'string' && v.length <= 20 ? v : riga(f, 'FORMA')

  if (!Array.isArray(o.scaglioni) || !Array.isArray(o.scadenze) || !Array.isArray(o.marcatori)) {
    return riga(f, 'FORMA')
  }
  const scaglioni = (o.scaglioni as unknown[]).map((x): Scaglione => {
    const g = esatto(x, CHIAVI_SCAGLIONE, f)
    if (
      !Number.isInteger(g.ordine) ||
      typeof g.prezzo !== 'string' ||
      typeof g.tipoCalcolo !== 'string'
    ) {
      return riga(f, 'FORMA')
    }
    return {
      ordine: g.ordine as number,
      finoA:
        g.finoA === null
          ? null
          : typeof g.finoA === 'string' && /^\d{1,11}(\.\d{1,3})?$/.test(g.finoA)
            ? g.finoA
            : riga(f, 'FORMA'),
      prezzo: g.prezzo,
      sconto: cascata(g.sconto),
      provvigione: cascata(g.provvigione),
      tipoCalcolo: g.tipoCalcolo as Scaglione['tipoCalcolo'],
    }
  })
  const scadenze = (o.scadenze as unknown[]).map((x): Scadenza => {
    const g = esatto(x, CHIAVI_SCADENZA, f)
    if (!Number.isInteger(g.ordine) || !Number.isInteger(g.giorno) || !Number.isInteger(g.mese)) {
      return riga(f, 'FORMA')
    }
    return {
      ordine: g.ordine as number,
      giorno: g.giorno as number,
      mese: g.mese as number,
      anno:
        g.anno === null ? null : Number.isInteger(g.anno) ? (g.anno as number) : riga(f, 'FORMA'),
    }
  })
  const marcatori = (o.marcatori as unknown[]).map((x): MarcatorePregresso => {
    const g = esatto(x, CHIAVI_MARCATORE, f, 'MARCATORE')
    if (g.tipo !== 'SCADENZA_FISSO' && g.tipo !== 'PERIODO_CANONE') return riga(f, 'MARCATORE')
    try {
      chiaveMarcatore(mappa.ditta, Number(mr[1]), g.tipo, String(g.chiaveCompetenza))
    } catch {
      return riga(f, 'MARCATORE')
    }
    return { tipo: g.tipo, chiaveCompetenza: g.chiaveCompetenza as string }
  })
  // Un marcatore deve coincidere con la riga: `PERIODO_CANONE` solo senza scadenze, `SCADENZA_FISSO` solo su una
  // scadenza della riga (giorno e mese uguali, 29/02 -> 28/02, anno uguale se esplicito).
  for (const m of marcatori) {
    if (m.tipo === 'PERIODO_CANONE') {
      if (scadenze.length > 0 || !m.chiaveCompetenza.includes('/')) return riga(f, 'MARCATORE')
      // Il pregresso finisce al taglio: un canone «gia' fatturato» oltre il taglio sopprimerebbe fatture future.
      if (m.chiaveCompetenza.slice(11) > mappa.dataTaglio) return riga(f, 'MARCATORE')
    } else {
      const g = Number(m.chiaveCompetenza.slice(8, 10))
      const me = Number(m.chiaveCompetenza.slice(5, 7))
      const a = Number(m.chiaveCompetenza.slice(0, 4))
      const trovata = scadenze.some(
        x =>
          x.mese === me &&
          (x.giorno === g || (x.giorno === 29 && me === 2 && g === 28)) &&
          (x.anno === null || x.anno === a)
      )
      if (m.chiaveCompetenza.includes('/') || !trovata) return riga(f, 'MARCATORE')
      // Una scadenza con anno esplicito dopo il taglio non e' pregresso (senza anno la data e' quella del contratto).
      const esplicita = scadenze.some(x => x.anno === a && x.mese === me)
      if (esplicita && m.chiaveCompetenza > mappa.dataTaglio) return riga(f, 'MARCATORE')
    }
  }
  // I marcatori nascono solo dagli addebiti fissi (scadenze e canoni): su altri tipi sono un errore.
  if (marcatori.length > 0 && o.tipo !== 'F') return riga(f, 'MARCATORE')

  const r: RecordRigaImport = {
    legacyKey: o.legacyKey,
    elencoKey: o.elencoKey,
    tipo: o.tipo,
    cerCifre,
    addebitoCodice,
    riferimento: testoOpz(o.riferimento, f, 8),
    tipoQuantita: sceltaOpz(
      o.tipoQuantita,
      ['PESO_NETTO', 'PESO_LORDO', 'VOLUME', 'UNO'],
      f
    ) as RecordRigaImport['tipoQuantita'],
    quantitaFissa: decimale(o.quantitaFissa),
    unitaMisura: o.unitaMisura,
    prezzo: decimale(o.prezzo),
    prezzoSpeciale: booleano(o.prezzoSpeciale, f),
    sconto: cascata(o.sconto),
    provvigione: cascata(o.provvigione),
    tipoProvvigione: sceltaOpz(
      o.tipoProvvigione,
      ['SCONTATO', 'LORDO'],
      f
    ) as RecordRigaImport['tipoProvvigione'],
    codiceIva: codiceMappato(o.codiceIva, s.codiciIva, f),
    categoria: codifica(o.categoria, 'CATEGORIA', s),
    centroRicavo: codifica(o.centroRicavo, 'CENTRO_RICAVO', s),
    applicaA: sceltaOpz(
      o.applicaA,
      ['DOCUMENTO', 'PERIODO', 'PROGRESSIVO_DA_DATA', 'CONGUAGLIO_365'],
      f
    ) as RecordRigaImport['applicaA'],
    condizioniRiferite: testoOpz(o.condizioniRiferite, f, 10),
    condizione: intero(o.condizione),
    minimoFatturabile: decimale(o.minimoFatturabile),
    minimoPerCategoria: booleano(o.minimoPerCategoria, f),
    riferimentoGiorno: intero(o.riferimentoGiorno),
    riferimentoMese: intero(o.riferimentoMese),
    statoFisico: testoOpz(o.statoFisico, f, 10),
    operazione: testoOpz(o.operazione, f, 10),
    scaglioni,
    scadenze,
    marcatori,
  }
  if (validaRiga(datiRigaPerValidazione(r), { contrattoAllegato: false }).length > 0) {
    return riga(f, 'RIGA')
  }
  return r
}

function codifica(
  v: unknown,
  genere: 'CATEGORIA' | 'CENTRO_RICAVO',
  s: MappaContratti
): string | null {
  if (v === null) return null
  const ammessa =
    typeof v === 'string' && s.codifiche.some(c => c.genere === genere && c.codice === v)
  return ammessa ? (v as string) : riga('righe', 'CODIFICA')
}
