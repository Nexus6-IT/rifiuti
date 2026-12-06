/**
 * `migrazione:prepara`, ambito CONTRATTI (I12b): `CONTRATTI` -> fasi `clienti` e `contratti`,
 * `ELENCHIADDEB` -> `elenchi`, `ADDEBCON` -> `righe` (con prezzo speciale a fasce, scadenze dei fissi e
 * marcatori del pregresso gia' fatturato). Pura: niente Prisma ne' NestJS, gira sulla workstation, senza
 * database.
 *
 * Corrispondenze dalla MAPPA (sezione `contratti`), mai create dall'import: condizione di pagamento,
 * registro IVA, categoria e tipo del contratto, codice IVA e codifiche delle righe. Un valore
 * non vuoto senza corrispondenza BLOCCA la preparazione (`CODICE_NON_MAPPATO`, uscita 2, nessun pacchetto
 * scritto), anche se la sua riga verrebbe scartata per altro.
 *
 * Una riga non valida e' uno SCARTO tipato e contato, mai corretta (D8). Le regole sono quelle del motore
 * 4.1/4.2 (`validaContrattoCliente`, `validaElenco`, `validaRiga`): l'import non ammette cio' che l'app
 * rifiuterebbe. Le tabelle di prezzo speciale con una fascia D/W seguita da una A/X sono rifiutate (Q7 della
 * 4.2: la stessa quantita' si pagherebbe due volte) e segnalate con un codice proprio.
 *
 * Importi in decimale esatto (stringhe). Il rapporto non riporta mai valori.
 *
 * PREGRESSO: per ogni riga `F` il pacchetto porta i marcatori «gia' fatturato fino al taglio»
 * (`marcatoriPregresso`): la prima elaborazione dopo l'import non rifattura canoni e scadenze gia'
 * fatturati dal gestionale precedente, senza toccare `righeFisse`. Le righe con acconto, detrazione o
 * conguaglio gia' fatturati (`FACC`, `FDET`, `CFATT`) NON si importano: i loro marcatori non hanno una
 * traduzione sicura e una riga rimasta «da fatturare» sarebbe fatturata due volte.
 *
 * Forme PRESUNTE dalla documentazione: vedi `domain/migrazione/legacy/contratti`.
 */
import {
  chiaveContratto,
  chiaveElenco,
  chiaveRigaAddebito,
  chiaveSede,
  chiaveSoggetto,
} from '../../../domain/migrazione/chiavi-legacy'
import { validaContrattoCliente } from '../../../domain/contratti-cliente/regole-contratto-cliente'
import { normalizzaElenco, validaElenco } from '../../../domain/listino/elenco-addebiti'
import { validaRiga } from '../../../domain/listino/riga-addebito'
import { famigliaTipo, tipoAddebitoValido } from '../../../domain/listino/tipi-addebito'
import type { PeriodoFatturazione } from '../../../domain/contratti-cliente/periodi-fatturazione'
import type { Scadenza } from '../../../domain/listino/scadenze-fisse'
import { cerSoloCifre } from '../../../domain/waste-movement/cer-registro'
import {
  decodificaCascataLegacy,
  decodificaCodiceAddebito,
} from '../../../domain/migrazione/legacy/addebiti'
import {
  campoC3,
  decodificaApplicaA,
  decodificaCodiceRinnovo,
  decodificaDataCompatta,
  decodificaDataConguaglio,
  decodificaDecimaleIt,
  decodificaPeriodiLegacy,
  decodificaRinnovoAutomatico,
  decodificaScadenzaLegacy,
  decodificaScaglioniLegacy,
  decodificaStatoContratto,
  decodificaTipoQuantita,
  giornoDopo,
  marcatoriPregresso,
  menoDodiciMesi,
} from '../../../domain/migrazione/legacy/contratti'
import { StagingAperto } from '../staging/lettore-staging'
import { richiediColonne, sorgenteDa } from '../staging/parser/scarti'
import { parsaTabellaEstesa } from '../staging/parser/tabelle-anagrafiche'
import { PacchettoError } from './errori-pacchetto'
import type { MappaContratti, MappaImport } from './mappa-import'
import type { VoceConteggio } from './prepara-anagrafiche'
import {
  datiContrattoPerValidazione,
  datiRigaPerValidazione,
  type RecordClienteContratto,
  type RecordContrattoImport,
  type RecordElencoImport,
  type RecordRigaImport,
} from './record-contratti'

export type CodiceScartoContratti =
  | 'CHIAVE_NON_VALIDA'
  | 'DATA_INIZIO_ASSENTE'
  | 'DATA_NON_VALIDA'
  | 'STATO_NON_VALIDO'
  | 'RINNOVO_NON_VALIDO'
  | 'CODICE_RINNOVO_NON_VALIDO'
  | 'PERIODI_NON_VALIDI'
  | 'IMPORTO_NON_VALIDO'
  | 'CONTRATTO_NON_VALIDO'
  | 'CONTRATTO_ASSENTE'
  | 'ELENCO_NON_VALIDO'
  | 'ELENCO_ASSENTE'
  | 'TIPO_NON_AMMESSO'
  | 'CER_NON_VALIDO'
  | 'ADDEBITO_NON_VALIDO'
  | 'GIA_FATTURATO_NON_TRADUCIBILE'
  | 'TIPO_QUANTITA_NON_VALIDO'
  | 'PREZZO_NON_VALIDO'
  | 'CASCATA_NON_VALIDA'
  | 'TIPO_PROVVIGIONE_NON_VALIDO'
  | 'SPECIAL_NON_VALIDA'
  | 'SCAGLIONI_DW_SEGUITI_DA_AX'
  | 'INTEND_NON_VALIDO'
  | 'DATAC_NON_VALIDA'
  | 'SCADENZA_NON_VALIDA'
  | 'GIAF_NON_VALIDO'
  | 'ELENCO_PRE_RISERVATO'
  | 'RIGA_NON_VALIDA'

export type CodiceAvvisoContratti =
  | 'SEZIONE_MAPPA_ASSENTE'
  | 'NUMERO_CONTRATTO_SOSTITUITO'
  | 'PERIODI_ASSENTI'
  | 'CAMPO_CONTRATTO_NON_IMPORTATO'
  | 'CAMPO_C3_NON_IMPORTATO'
  | 'IVA_SOSPESA_NON_IMPORTATA'
  | 'CONTROPARTITA_NON_IMPORTATA'
  | 'CAMPO_RIGA_NON_IMPORTATO'
  | 'SOMMA_NON_IMPORTATA'
  | 'CONDIZIONE_NON_IMPORTATA'
  | 'RIGA_IVA_DALL_ADDEBITO'
  | 'MARCATORI_CANONE_PREGRESSO'
  | 'MARCATORI_SCADENZE_PREGRESSO'
  | 'SCADENZA_NON_FATTURATA_NELLA_FINESTRA'
  | 'ELENCO_PREDEFINITO_CREATO'
  | 'GIAF_DI_ANNO_PRECEDENTE'
  | 'CONTRATTO_ATTIVO_DA_COMPLETARE'

export interface RisultatoContrattiPacchetto {
  readonly clienti: readonly RecordClienteContratto[]
  readonly contratti: readonly RecordContrattoImport[]
  readonly elenchi: readonly RecordElencoImport[]
  readonly righe: readonly RecordRigaImport[]
  readonly scarti: ReadonlyArray<VoceConteggio<string>>
  readonly avvisi: ReadonlyArray<VoceConteggio<CodiceAvvisoContratti>>
}

const VUOTO: RisultatoContrattiPacchetto = {
  clienti: [],
  contratti: [],
  elenchi: [],
  righe: [],
  scarti: [],
  avvisi: [],
}
const ELENCO_MASSIMO = 20
const chiaveLookup = (v: string): string => v.trim().toUpperCase()

class Conteggi<C extends string> {
  private readonly m = new Map<string, number>()
  constructor(private readonly tabella: string) {}
  aggiungi(codice: C, n = 1): void {
    const k = `${this.tabella}\u0000${codice}`
    this.m.set(k, (this.m.get(k) ?? 0) + n)
  }
  elenco(): Array<VoceConteggio<C>> {
    return [...this.m.entries()].map(([k, conteggio]) => {
      const [tabella, codice] = k.split('\u0000')
      return { tabella, codice: codice as C, conteggio }
    })
  }
}

class NonMappati {
  private readonly per = new Map<string, Set<string>>()
  aggiungi(genere: string, valore: string): void {
    const s = this.per.get(genere) ?? new Set<string>()
    s.add(valore)
    this.per.set(genere, s)
  }
  get vuoto(): boolean {
    return this.per.size === 0
  }
  descrivi(): string {
    return [...this.per.entries()]
      .map(([genere, valori]) => {
        const v = [...valori].sort()
        const resto = v.length > ELENCO_MASSIMO ? ` e altri ${v.length - ELENCO_MASSIMO}` : ''
        return `${genere} [${v.slice(0, ELENCO_MASSIMO).join(', ')}${resto}]`
      })
      .join('; ')
  }
}

/** Codice cliente di CLIFOR (1-6 caratteri) da un PRECOD: a 7 caratteri porta il `C` davanti. */
function codiceCliente(precod: string): string | null {
  const t = precod.trim()
  const c = t.length === 7 && t[0].toUpperCase() === 'C' ? t.slice(1) : t
  return c.length >= 1 && c.length <= 6 && !c.includes('|') ? c.trim() : null
}

/** `PRECOD` di `ELENCHIADDEB`: cliente (6) + contratto (3), con un eventuale `C` davanti. */
function dividiPrecodElenco(precod: string): { cliente: string; contratto: string } | null {
  let t = precod.replace(/\s+$/, '')
  if (t.length === 10 && t[0].toUpperCase() === 'C') t = t.slice(1)
  if (t.length !== 9) return null
  const cliente = t.slice(0, 6).trim()
  const contratto = t.slice(6).trim()
  if (cliente === '' || contratto === '' || cliente.includes('|') || contratto.includes('|')) {
    return null
  }
  return { cliente, contratto }
}

const codiceElenco = (v: string): string => {
  const t = v.trim()
  return /^\d{1,3}$/.test(t) ? t.padStart(3, '0') : t.toUpperCase()
}

// eslint-disable-next-line no-control-regex
const CONTROLLO = /[\u0000-\u001f\u007f]/

export async function preparaContratti(
  staging: StagingAperto,
  mappa: MappaImport
): Promise<RisultatoContrattiPacchetto> {
  const haContratti = staging.ha('CONTRATTI')
  const haElenchi = staging.ha('ELENCHIADDEB')
  const haRighe = staging.ha('ADDEBCON')
  if (!haContratti && !haElenchi && !haRighe) return VUOTO
  if (mappa.contratti === undefined) {
    return {
      ...VUOTO,
      avvisi: [{ tabella: 'CONTRATTI', codice: 'SEZIONE_MAPPA_ASSENTE', conteggio: 1 }],
    }
  }
  const s: MappaContratti = mappa.contratti
  const mappe = {
    condizione: new Map(s.condizioniPagamento.map(c => [chiaveLookup(c.legacy), c.codice])),
    registro: new Map(s.registriIva.map(c => [chiaveLookup(c.legacy), c.codice])),
    categoriaContratto: new Map(s.categorieContratto.map(c => [chiaveLookup(c.legacy), c.codice])),
    tipoContratto: new Map(s.tipiContratto.map(c => [chiaveLookup(c.legacy), c.codice])),
    iva: new Map(s.codiciIva.map(c => [chiaveLookup(c.legacy), c.codice])),
    categoriaRiga: new Map(
      s.codifiche.filter(c => c.genere === 'CATEGORIA').map(c => [chiaveLookup(c.legacy), c.codice])
    ),
    centroRicavo: new Map(
      s.codifiche
        .filter(c => c.genere === 'CENTRO_RICAVO')
        .map(c => [chiaveLookup(c.legacy), c.codice])
    ),
  }
  const nonMappati = new NonMappati()
  const scarti = new Conteggi<string>('')
  const avvisi = new Conteggi<CodiceAvvisoContratti>('')
  const scarto = (tabella: string, codice: CodiceScartoContratti): void => {
    scarti.aggiungi(`${tabella}|${codice}`)
  }
  const avviso = (codice: CodiceAvvisoContratti, n = 1): void => avvisi.aggiungi(codice, n)
  const traduci = (
    mappaCodici: ReadonlyMap<string, string>,
    genere: string,
    legacy: string
  ): string | null => {
    if (legacy === '') return null
    const codice = mappaCodici.get(chiaveLookup(legacy))
    if (codice === undefined) {
      nonMappati.aggiungi(genere, legacy)
      return null
    }
    return codice
  }
  const dataTaglio = mappa.dataTaglio
  const dalFinestraArretrati = menoDodiciMesi(giornoDopo(mappa.dataTaglio))
  const annoArchivio = mappa.anno % 100
  const taglioAFineAnno = dataTaglio.endsWith('-12-31')
  let righeAnnualiConTaglioInfrannuale = 0

  // ---------------------------------------------------------------------------------------------
  // CONTRATTI
  // ---------------------------------------------------------------------------------------------
  const contratti: RecordContrattoImport[] = []
  const periodiPerContratto = new Map<
    string,
    {
      dataInizio: string
      dataFine: string | null
      periodi: readonly PeriodoFatturazione[]
      stato: string
    }
  >()
  const clientiNecessari = new Set<string>()
  if (haContratti) {
    richiediColonne('CONTRATTI', staging.colonne('CONTRATTI'), ['PRECOD', 'COD', 'DES', 'DATAI'])
    const esito = await parsaTabellaEstesa('CONTRATTI', sorgenteDa(staging, 'CONTRATTI'))
    for (const x of esito.scarti) scarto('CONTRATTI', x.codice as CodiceScartoContratti)
    // Numeri dei contratti ripetuti: il numero e' unico per azienda, il duplicato prende il codice di sostituzione.
    const conteggioNumeri = new Map<string, number>()
    for (const rec of esito.record) {
      const n = (rec.campi.NUM ?? '').trim().toUpperCase()
      if (n !== '') conteggioNumeri.set(n, (conteggioNumeri.get(n) ?? 0) + 1)
    }
    for (const rec of esito.record) {
      const t = (n: string): string => rec.campi[n] ?? ''
      const clie = codiceCliente(t('PRECOD'))
      const cod = t('COD')
      if (clie === null || cod === '' || cod.includes('|') || cod.length > 3) {
        scarto('CONTRATTI', 'CHIAVE_NON_VALIDA')
        continue
      }
      // Corrispondenze: si raccolgono per OGNI riga, prima di qualunque scarto.
      const condizionePagamento = traduci(mappe.condizione, 'CONDIZIONE_PAGAMENTO', t('PAG'))
      const registroIva = traduci(mappe.registro, 'REGISTRO_IVA', t('C1'))
      const categoria = traduci(mappe.categoriaContratto, 'CATEGORIA_CONTRATTO', t('CODCAT'))
      const tipo = traduci(mappe.tipoContratto, 'TIPO_CONTRATTO', t('CODTIP'))

      const inizio = decodificaDataCompatta(t('DATAI'))
      const fine = decodificaDataCompatta(t('DATAF'))
      const stipula = decodificaDataCompatta(campoC3(t('C3'), 9))
      const sogliaDal = decodificaDataCompatta(campoC3(t('C3'), 4))
      if (!inizio.ok || !fine.ok || !stipula.ok || !sogliaDal.ok) {
        scarto('CONTRATTI', 'DATA_NON_VALIDA')
        continue
      }
      if (inizio.valore === null) {
        scarto('CONTRATTI', 'DATA_INIZIO_ASSENTE')
        continue
      }
      const stato = decodificaStatoContratto(t('SOSP'))
      if (!stato.ok) {
        scarto('CONTRATTI', 'STATO_NON_VALIDO')
        continue
      }
      const rinnovo = decodificaRinnovoAutomatico(t('RINNOVO'))
      if (!rinnovo.ok) {
        scarto('CONTRATTI', 'RINNOVO_NON_VALIDO')
        continue
      }
      const codiceRinnovo = decodificaCodiceRinnovo(campoC3(t('C3'), 15))
      if (!codiceRinnovo.ok) {
        scarto('CONTRATTI', 'CODICE_RINNOVO_NON_VALIDO')
        continue
      }
      const periodi = decodificaPeriodiLegacy(t('PERIODI'))
      if (!periodi.ok) {
        scarto('CONTRATTI', 'PERIODI_NON_VALIDI')
        continue
      }
      const soglia = decodificaDecimaleIt(campoC3(t('C3'), 5), {
        decimaliMax: 2,
        cifreIntereMax: 10,
      })
      const ritenuta = decodificaDecimaleIt(t('C4'), { decimaliMax: 2, cifreIntereMax: 3 })
      if (!soglia.ok || !ritenuta.ok) {
        scarto('CONTRATTI', 'IMPORTO_NON_VALIDO')
        continue
      }
      const validitaQ = campoC3(t('C3'), 12)
      const validitaU = campoC3(t('C3'), 13).toUpperCase()
      if (
        (validitaQ !== '' && !/^\d{1,3}$/.test(validitaQ)) ||
        (validitaU !== '' && !['A', 'S', 'M', 'G'].includes(validitaU))
      ) {
        scarto('CONTRATTI', 'CONTRATTO_NON_VALIDO')
        continue
      }
      const numeroLegacy = t('NUM').trim()
      const sostituito =
        numeroLegacy !== '' &&
        (numeroLegacy.length > 50 || (conteggioNumeri.get(numeroLegacy.toUpperCase()) ?? 0) > 1)
      const numero = numeroLegacy === '' || sostituito ? `${clie}-${cod}` : numeroLegacy
      const annullato = campoC3(t('C3'), 14) !== ''
      const clienteFat = t('CLIFAT') === '' ? null : codiceCliente(t('CLIFAT'))
      if (t('CLIFAT') !== '' && clienteFat === null) {
        scarto('CONTRATTI', 'CHIAVE_NON_VALIDA')
        continue
      }
      const record: RecordContrattoImport = {
        legacyKey: chiaveContratto(mappa.ditta, clie, cod),
        clienteKey: chiaveSoggetto(mappa.ditta, 'C', clie),
        clienteFatturazioneKey:
          clienteFat === null || clienteFat === clie
            ? null
            : chiaveSoggetto(mappa.ditta, 'C', clienteFat),
        numero,
        descrizione: t('DES'),
        stato: annullato ? 'ANNULLATO' : stato.valore,
        dataInizio: inizio.valore,
        dataFine: fine.valore,
        dataStipula: stipula.valore,
        categoria,
        tipo,
        condizionePagamento,
        registroIva,
        rinnovoAutomatico: rinnovo.valore,
        codiceRinnovo: codiceRinnovo.valore,
        incrementoIstat: campoC3(t('C3'), 17).toUpperCase() === 'S',
        commessa: campoC3(t('C3'), 10) === '' ? null : campoC3(t('C3'), 10),
        validitaQuantita: validitaQ === '' ? null : Number(validitaQ),
        validitaUnita: validitaU === '' ? null : (validitaU as 'A' | 'S' | 'M' | 'G'),
        sogliaDal: sogliaDal.valore,
        sogliaImporto: soglia.valore,
        sogliaIvaEsclusa: campoC3(t('C3'), 6).toUpperCase() === 'S',
        ritenutaPercentuale: ritenuta.valore,
        annotazioni: [t('AN1'), t('AN2'), t('AN3')].filter(a => a !== ''),
        periodi: periodi.valore,
        // Testo fisso: il motivo vero (un codice del gestionale precedente) non ha corrispondenza in WasteFlow.
        motivoAnnullo: annullato ? 'Annullato nel gestionale precedente' : null,
      }
      if (validaContrattoCliente(datiContrattoPerValidazione(record)).length > 0) {
        scarto('CONTRATTI', 'CONTRATTO_NON_VALIDO')
        continue
      }
      if (sostituito) avviso('NUMERO_CONTRATTO_SOSTITUITO')
      if (record.periodi.length === 0) avviso('PERIODI_ASSENTI')
      for (const campo of ['BAN', 'AGE', 'SPB', 'BOLLO', 'TFAT']) {
        if (t(campo) !== '') avviso('CAMPO_CONTRATTO_NON_IMPORTATO')
      }
      for (const pos of [7, 8, 11, 16, 18, 19]) {
        if (campoC3(t('C3'), pos) !== '') avviso('CAMPO_C3_NON_IMPORTATO')
      }
      if (t('IVAS').toUpperCase() === 'S') avviso('IVA_SOSPESA_NON_IMPORTATA')
      // Un contratto attivo resta fatturabile subito, ma senza banca, agente, spese e bollo: da completare (checklist).
      if (record.stato === 'ATTIVO') avviso('CONTRATTO_ATTIVO_DA_COMPLETARE')
      contratti.push(record)
      periodiPerContratto.set(record.legacyKey, {
        dataInizio: record.dataInizio,
        dataFine: record.dataFine,
        periodi: record.periodi,
        stato: record.stato,
      })
      clientiNecessari.add(clie)
      if (clienteFat !== null) clientiNecessari.add(clienteFat)
    }
  }

  // ---------------------------------------------------------------------------------------------
  // ELENCHIADDEB
  // ---------------------------------------------------------------------------------------------
  const elenchi: RecordElencoImport[] = []
  const elenchiChiavi = new Set<string>()
  if (haElenchi) {
    richiediColonne('ELENCHIADDEB', staging.colonne('ELENCHIADDEB'), ['PRECOD', 'COD', 'DES'])
    const esito = await parsaTabellaEstesa('ELENCHIADDEB', sorgenteDa(staging, 'ELENCHIADDEB'))
    for (const x of esito.scarti) scarto('ELENCHIADDEB', x.codice as CodiceScartoContratti)
    for (const rec of esito.record) {
      const t = (n: string): string => rec.campi[n] ?? ''
      const p = dividiPrecodElenco(rec.campi.PRECOD ?? '')
      if (p === null || t('COD') === '' || t('COD').length > 3 || t('COD').includes('|')) {
        scarto('ELENCHIADDEB', 'CHIAVE_NON_VALIDA')
        continue
      }
      const contrattoKey = chiaveContratto(mappa.ditta, p.cliente, p.contratto)
      if (!periodiPerContratto.has(contrattoKey)) {
        scarto('ELENCHIADDEB', 'CONTRATTO_ASSENTE')
        continue
      }
      const dati = normalizzaElenco({
        codice: t('COD'),
        descrizione: t('DES'),
        nota1: t('NOTA1'),
        nota2: t('NOTA2'),
      })
      if (validaElenco(dati).length > 0 || CONTROLLO.test(dati.descrizione)) {
        scarto('ELENCHIADDEB', 'ELENCO_NON_VALIDO')
        continue
      }
      if (dati.codice === 'PRE') {
        // `PRE` e' riservato all'elenco predefinito creato dall'import: un elenco legacy con quel codice non si fonde.
        scarto('ELENCHIADDEB', 'ELENCO_PRE_RISERVATO')
        continue
      }
      const legacyKey = chiaveElenco(mappa.ditta, p.cliente, p.contratto, dati.codice)
      if (elenchiChiavi.has(legacyKey)) {
        scarto('ELENCHIADDEB', 'ELENCO_NON_VALIDO')
        continue
      }
      elenchiChiavi.add(legacyKey)
      elenchi.push({
        legacyKey,
        contrattoKey,
        codice: dati.codice,
        descrizione: dati.descrizione,
        nota1: dati.nota1,
        nota2: dati.nota2,
        predefinito: false,
      })
    }
  }

  // ---------------------------------------------------------------------------------------------
  // ADDEBCON
  // ---------------------------------------------------------------------------------------------
  const righe: RecordRigaImport[] = []
  if (haRighe) {
    richiediColonne('ADDEBCON', staging.colonne('ADDEBCON'), [
      'COD', 'CLIE', 'CONTR', 'ELENCO', 'ADDEB', 'TIPO', 'UM', 'PREZZO',
    ]) // prettier-ignore
    const esito = await parsaTabellaEstesa('ADDEBCON', sorgenteDa(staging, 'ADDEBCON'))
    for (const x of esito.scarti) scarto('ADDEBCON', x.codice as CodiceScartoContratti)
    for (const rec of esito.record) {
      const t = (n: string): string => rec.campi[n] ?? ''
      const cod = Number(t('COD'))
      const clie = codiceCliente(t('CLIE'))
      if (!/^\d{1,10}$/.test(t('COD')) || cod < 1 || cod > 2147483647 || clie === null) {
        scarto('ADDEBCON', 'CHIAVE_NON_VALIDA')
        continue
      }
      // Corrispondenze: per OGNI riga, prima di qualunque scarto.
      const codiceIva = traduci(mappe.iva, 'IVA', t('IVA'))
      const categoria = traduci(mappe.categoriaRiga, 'CATEGORIA', t('CATEG'))
      const centroRicavo = traduci(mappe.centroRicavo, 'CENTRO_RICAVO', t('CCR'))

      // Elenco `000` o vuoto = «predefinito» del gestionale precedente: si importa in un elenco `PRE` del contratto.
      const predefinito = t('ELENCO') === '' || codiceElenco(t('ELENCO')) === '000'
      const elencoCod = predefinito ? 'PRE' : codiceElenco(t('ELENCO'))
      if (t('CONTR') === '' || t('CONTR').includes('|')) {
        scarto('ADDEBCON', 'ELENCO_NON_VALIDO')
        continue
      }
      const elencoKey = chiaveElenco(mappa.ditta, clie, t('CONTR'), elencoCod)
      if (predefinito && !elenchiChiavi.has(elencoKey)) {
        const contrattoDelPre = chiaveContratto(mappa.ditta, clie, t('CONTR'))
        if (!periodiPerContratto.has(contrattoDelPre)) {
          scarto('ADDEBCON', 'CONTRATTO_ASSENTE')
          continue
        }
        elenchiChiavi.add(elencoKey)
        elenchi.push({
          legacyKey: elencoKey,
          contrattoKey: contrattoDelPre,
          codice: 'PRE',
          descrizione: 'Elenco predefinito',
          nota1: null,
          nota2: null,
          predefinito: true,
        })
        avviso('ELENCO_PREDEFINITO_CREATO')
      }
      if (!elenchiChiavi.has(elencoKey)) {
        scarto('ADDEBCON', 'ELENCO_ASSENTE')
        continue
      }
      const contrattoKey = chiaveContratto(mappa.ditta, clie, t('CONTR'))
      const contratto = periodiPerContratto.get(contrattoKey)
      if (contratto === undefined) {
        scarto('ADDEBCON', 'CONTRATTO_ASSENTE')
        continue
      }
      const tipoRiga = t('TIPO').toUpperCase()
      if (!tipoAddebitoValido(tipoRiga)) {
        scarto('ADDEBCON', 'TIPO_NON_AMMESSO')
        continue
      }
      const famiglia = famigliaTipo(tipoRiga)
      if (t('FACC') !== '' || t('FDET') !== '' || t('CFATT') !== '') {
        scarto('ADDEBCON', 'GIA_FATTURATO_NON_TRADUCIBILE')
        continue
      }
      let cerCifre: string | null = null
      let addebitoCodice: string | null = null
      if (tipoRiga === 'CER') {
        const c = cerSoloCifre(t('ADDEB'))
        if (c.length !== 6) {
          scarto('ADDEBCON', 'CER_NON_VALIDO')
          continue
        }
        cerCifre = c
      } else {
        const a = decodificaCodiceAddebito(t('ADDEB'))
        if (!a.ok) {
          scarto('ADDEBCON', 'ADDEBITO_NON_VALIDO')
          continue
        }
        addebitoCodice = a.valore
      }

      let tipoQuantita: RecordRigaImport['tipoQuantita'] = null
      let quantitaFissa: string | null = null
      if (famiglia === 'CER' || famiglia === 'VARIABILE') {
        const q = decodificaTipoQuantita(t('QTA'))
        if (!q.ok) {
          scarto('ADDEBCON', 'TIPO_QUANTITA_NON_VALIDO')
          continue
        }
        tipoQuantita = q.valore
      } else if (famiglia === 'FISSO') {
        const q = decodificaDecimaleIt(t('QTA'), { decimaliMax: 3, cifreIntereMax: 9 })
        if (!q.ok) {
          scarto('ADDEBCON', 'PREZZO_NON_VALIDO')
          continue
        }
        quantitaFissa = q.valore
      }

      const speciale = t('PREZZO').toUpperCase() === 'S'
      const prezzo = speciale
        ? ({ ok: true, valore: null } as const)
        : decodificaDecimaleIt(t('PREZZO'), { decimaliMax: 6, cifreIntereMax: 8 })
      const sconto = decodificaCascataLegacy(t('SCONTO'))
      const provvigione = decodificaCascataLegacy(t('PROVV'))
      if (!prezzo.ok) {
        scarto('ADDEBCON', 'PREZZO_NON_VALIDO')
        continue
      }
      if (!sconto.ok || !provvigione.ok) {
        scarto('ADDEBCON', 'CASCATA_NON_VALIDA')
        continue
      }
      const tprov = t('TPROV').toUpperCase()
      if (tprov !== '' && tprov !== 'S' && tprov !== 'L') {
        scarto('ADDEBCON', 'TIPO_PROVVIGIONE_NON_VALIDO')
        continue
      }

      let scaglioni: RecordRigaImport['scaglioni'] = []
      let applicaA: RecordRigaImport['applicaA'] = null
      let riferimentoGiorno: number | null = null
      let riferimentoMese: number | null = null
      let condizioniRiferite: string | null = null
      let minimoFatturabile: string | null = null
      if (speciale) {
        const sc = decodificaScaglioniLegacy(t('SPECIAL'))
        const ap = decodificaApplicaA(t('INTEND'))
        const dc = decodificaDataConguaglio(t('DATAC'))
        if (!sc.ok) {
          scarto('ADDEBCON', 'SPECIAL_NON_VALIDA')
          continue
        }
        if (!ap.ok) {
          scarto('ADDEBCON', 'INTEND_NON_VALIDO')
          continue
        }
        if (!dc.ok) {
          scarto('ADDEBCON', 'DATAC_NON_VALIDA')
          continue
        }
        scaglioni = sc.valore
        applicaA = ap.valore
        if (
          dc.valore !== null &&
          (applicaA === 'PROGRESSIVO_DA_DATA' || applicaA === 'CONGUAGLIO_365')
        ) {
          riferimentoGiorno = dc.valore.giorno
          riferimentoMese = dc.valore.mese
        }
        condizioniRiferite = t('SOMMA') === '' ? null : t('SOMMA').toUpperCase()
      } else if (t('SOMMA') !== '') {
        if (famiglia === 'CER' || famiglia === 'VARIABILE') {
          const m = decodificaDecimaleIt(t('SOMMA'), { decimaliMax: 2, cifreIntereMax: 10 })
          if (!m.ok) {
            scarto('ADDEBCON', 'PREZZO_NON_VALIDO')
            continue
          }
          minimoFatturabile = m.valore
        } else {
          avviso('SOMMA_NON_IMPORTATA')
        }
      }
      const condizione = /^[1-9]$/.test(t('CONDIZ')) ? Number(t('CONDIZ')) : null
      const ammetteCondizione = famiglia !== 'MINIMO' && famiglia !== 'ACCONTO'
      if (t('CONDIZ') !== '' && (condizione === null || !ammetteCondizione)) {
        avviso('CONDIZIONE_NON_IMPORTATA')
      }

      // Scadenze e marcatori del pregresso (solo `F`).
      const scadenze: Scadenza[] = []
      const fatturate = new Map<number, boolean>()
      let scadenzaInvalida = false
      if (famiglia === 'FISSO') {
        for (let n = 1; n <= 12; n++) {
          const sc = decodificaScadenzaLegacy(t(`SCA${n}`), n)
          if (!sc.ok) {
            scadenzaInvalida = true
            break
          }
          if (sc.valore !== null) {
            scadenze.push(sc.valore)
            // `GIAFn` = codice della registrazione (7 cifre) + ultime due cifre dell'anno: altro e' un valore sconosciuto.
            if (t(`GIAF${n}`) !== '' && !/^\d{9}$/.test(t(`GIAF${n}`))) {
              scadenzaInvalida = true
              break
            }
            // Il suffisso (anno dell'archivio della registrazione) deve essere quello del pacchetto o successivo: un
            // flag di un anno precedente non dice che l'occorrenza dell'anno corrente sia fatturata.
            const giaf = t(`GIAF${n}`)
            const attuale = giaf !== '' && Number(giaf.slice(7)) >= annoArchivio
            if (giaf !== '' && !attuale) avviso('GIAF_DI_ANNO_PRECEDENTE')
            fatturate.set(n, attuale)
          }
        }
      }
      if (scadenzaInvalida) {
        scarto(
          'ADDEBCON',
          fatturate.size < scadenze.length ? 'GIAF_NON_VALIDO' : 'SCADENZA_NON_VALIDA'
        )
        continue
      }

      if (t('CONTROP') !== '') avviso('CONTROPARTITA_NON_IMPORTATA')
      for (const campo of ['TIPOLOG', 'CATQ', 'DES', 'C1', 'C2', 'C3']) {
        if (t(campo) !== '') avviso('CAMPO_RIGA_NON_IMPORTATO')
      }

      const rigaRecord: RecordRigaImport = {
        legacyKey: chiaveRigaAddebito(mappa.ditta, cod),
        elencoKey,
        tipo: tipoRiga,
        cerCifre,
        addebitoCodice,
        riferimento: t('RIFER') === '' ? null : t('RIFER').replace(/\s+$/, ''),
        tipoQuantita,
        quantitaFissa,
        unitaMisura: t('UM').toUpperCase(),
        prezzo: prezzo.valore,
        prezzoSpeciale: speciale,
        sconto: sconto.valore,
        provvigione: provvigione.valore,
        tipoProvvigione: provvigione.valore === null ? null : tprov === 'L' ? 'LORDO' : 'SCONTATO',
        codiceIva,
        categoria,
        centroRicavo,
        applicaA,
        condizioniRiferite,
        condizione: ammetteCondizione ? condizione : null,
        minimoFatturabile,
        minimoPerCategoria:
          (famiglia === 'CER' || famiglia === 'VARIABILE') &&
          (t('C4').split('§')[2] ?? '').trim().toUpperCase() === 'XX',
        riferimentoGiorno,
        riferimentoMese,
        statoFisico: famiglia === 'CER' && t('SF') !== '' ? t('SF') : null,
        operazione: famiglia === 'CER' && t('RECUP') !== '' ? t('RECUP') : null,
        scaglioni,
        scadenze,
        marcatori: [],
      }
      const errori = validaRiga(datiRigaPerValidazione(rigaRecord), { contrattoAllegato: false })
      if (errori.length > 0) {
        // Una fascia D/W seguita da una A/X ha il suo codice: si segnala, non si corregge.
        const dw = errori.some(e => e.campo === 'scaglioni' && e.messaggio.includes('(D/W)'))
        scarto('ADDEBCON', dw ? 'SCAGLIONI_DW_SEGUITI_DA_AX' : 'RIGA_NON_VALIDA')
        continue
      }
      // Blocca solo se la riga produrrebbe marcatori: quantita' diversa da zero, contratto non annullato e non
      // finito prima della finestra degli arretrati.
      const daMarcare =
        !(quantitaFissa !== null && /^0+(\.0+)?$/.test(quantitaFissa)) &&
        contratto.stato !== 'ANNULLATO' &&
        (contratto.dataFine === null || contratto.dataFine >= dalFinestraArretrati)
      if (
        famiglia === 'FISSO' &&
        daMarcare &&
        scadenze.some(x => x.anno === null) &&
        !taglioAFineAnno
      ) {
        righeAnnualiConTaglioInfrannuale++
      }
      const pregresso = marcatoriPregresso({
        tipo: tipoRiga,
        quantitaFissa,
        scadenze,
        fatturate,
        contratto,
        dataTaglio,
      })
      if (codiceIva === null && t('IVA') === '') avviso('RIGA_IVA_DALL_ADDEBITO')
      const canoni = pregresso.marcatori.filter(m => m.tipo === 'PERIODO_CANONE').length
      if (canoni > 0) avviso('MARCATORI_CANONE_PREGRESSO', canoni)
      if (pregresso.marcatori.length - canoni > 0) {
        avviso('MARCATORI_SCADENZE_PREGRESSO', pregresso.marcatori.length - canoni)
      }
      if (pregresso.scadenzeNonFatturate > 0) {
        avviso('SCADENZA_NON_FATTURATA_NELLA_FINESTRA', pregresso.scadenzeNonFatturate)
      }
      righe.push({ ...rigaRecord, marcatori: pregresso.marcatori })
    }
  }

  if (!nonMappati.vuoto) {
    throw new PacchettoError(
      'CODICE_NON_MAPPATO',
      `CONTRATTI: valori senza corrispondenza nella mappa (sezione contratti): ${nonMappati.descrivi()}`
    )
  }

  if (righeAnnualiConTaglioInfrannuale > 0) {
    // `GIAFn` di una scadenza «ogni anno» vale per l'anno dell'archivio letto: con un taglio a meta' anno la
    // finestra degli arretrati attraversa due anni e il flag non dice quale occorrenza e' fatturata.
    throw new PacchettoError(
      'TAGLIO_INFRANNUALE_SCADENZE_ANNUALI',
      `CONTRATTI: ${righeAnnualiConTaglioInfrannuale} righe fisse con scadenze «ogni anno» (anno ??) e data di taglio diversa dal 31/12: ` +
        "il pregresso gia' fatturato non e' ricostruibile in modo sicuro. Usare un taglio al 31/12 o importare anche l'archivio dell'anno precedente"
    )
  }

  const clienti: RecordClienteContratto[] = [...clientiNecessari].sort().map(codice => ({
    legacyKey: chiaveSoggetto(mappa.ditta, 'C', codice),
    codice,
    sedeKey: chiaveSede(mappa.ditta, 'C', codice, 'SL'),
  }))
  return {
    clienti,
    contratti,
    elenchi,
    righe,
    scarti: scarti.elenco().map(v => {
      const [tabella, codice] = v.codice.split('|')
      return { tabella, codice, conteggio: v.conteggio }
    }),
    avvisi: avvisi.elenco().map(v => ({ ...v, tabella: 'CONTRATTI' })),
  }
}
