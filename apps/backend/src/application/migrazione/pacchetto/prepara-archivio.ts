/**
 * `migrazione:prepara --archivio` (I11, parte pura): staging di un anno PRECEDENTE al taglio ->
 * pacchetto di ambito ARCHIVIO, in sola consultazione. Niente Prisma ne' NestJS: gira sulla
 * workstation, sui dati del cliente, senza database.
 *
 * COSA PRODUCE. Una fase per tabella sorgente (`movimenti`, `formulari`, `ren-registrazioni`,
 * `giacenze-fine-anno`, `mudaz`, `mudterzi`) con le righe decodificate, e la fase `documenti` con i file
 * forniti dal cliente (MUD telematici, ricevute). NIENTE anagrafiche, FIR vivi, registro o giacenze: il
 * pacchetto non puo' creare un movimento vivo e il server non ha una fase che lo faccia.
 *
 * COMPLETEZZA. L'archivio e' una copia: una riga che il decodificatore non riesce a interpretare entra
 * lo stesso, con la riga grezza (`dati.campi`) e il codice dello scarto (`dati.scarto`). Si esclude solo
 * cio' che non ha chiave (COD assente, PROTOCOLLO vuoto) o la ripete (la prima vince): sono scarti
 * tipati e contati nel rapporto, mai valori.
 *
 * I documenti NON si ricostruiscono: i byte del file del cliente arrivano nel pacchetto cosi' come sono,
 * con SHA-256 e dimensione verificati anche dal server.
 */
import { createHash } from 'crypto'
import { constants } from 'fs'
import { lstat, open, readdir } from 'fs/promises'
import { join } from 'path'
import {
  calcolaGiacenzeAlTaglio,
  CodiceScartoGiacenze,
} from '../../../domain/migrazione/legacy/giacenze-taglio'
import {
  decodificaDecimaleSql,
  decodificaNumeroIt,
} from '../../../domain/migrazione/legacy/numero-it'
import { dataValida } from '../../../domain/migrazione/legacy/risultato'
import {
  RecordCorpoComune,
  RecordFormulario,
  RecordMovimento,
} from '../../../domain/migrazione/legacy/record'
import { RigaGrezza, StagingAperto } from '../staging/lettore-staging'
import { parsaFormulari } from '../staging/parser/formulari'
import { parsaGiacenzeRifiuti } from '../staging/parser/giacenze-rifiuti'
import { parsaMovimenti } from '../staging/parser/movimenti'
import { sorgenteDa } from '../staging/parser/scarti'
import { PacchettoError } from './errori-pacchetto'
import { ManifestPacchetto } from './manifest-pacchetto'
import { MappaImport } from './mappa-import'
import { VoceConteggio } from './prepara-anagrafiche'
import {
  DIMENSIONE_MASSIMA_DOCUMENTO,
  DocumentoArchivioPacchetto,
  FASE_DOCUMENTI,
  FASI_ARCHIVIO,
  MIME_DOCUMENTO_ARCHIVIO,
  RecordRigaArchivio,
  TabellaArchivio,
  TipoDocumentoArchivio,
  validaRecordDocumentoArchivio,
} from './record-archivio'
import { FaseDaScrivere, scriviPacchetto } from './scrittore-pacchetto'

export type CodiceScartoArchivio =
  | 'RIGA_ILLEGGIBILE'
  | 'COD_ASSENTE'
  | 'COD_DUPLICATO'
  | 'CHIAVE_ASSENTE'
  | 'CHIAVE_DUPLICATA'
  | 'CHIAVE_TROPPO_LUNGA'
  | CodiceScartoGiacenze
export type CodiceAvvisoArchivio =
  | 'RIGA_NON_DECODIFICATA'
  | 'DATA_NON_INTERPRETATA'
  | 'QUANTITA_NON_INTERPRETATA'
  | 'DIFFERENZA_GIASCAR'
  | 'DOCUMENTO_DUPLICATO'

export interface OpzioniArchivio {
  /** Cartella dei file del cliente: sottocartelle `mud-telematico`, `ricevute`, `altro`. */
  readonly documenti?: string
}

export interface RapportoArchivio {
  readonly manifest: ManifestPacchetto
  /** Righe archiviate per tabella sorgente. */
  readonly righe: Readonly<Partial<Record<TabellaArchivio, number>>>
  readonly documenti: number
  readonly scarti: ReadonlyArray<VoceConteggio<CodiceScartoArchivio>>
  readonly avvisi: ReadonlyArray<VoceConteggio<CodiceAvvisoArchivio>>
}

class Contatori<C extends string> {
  private readonly m = new Map<string, VoceConteggio<C>>()
  conta(tabella: string, codice: C, n = 1): void {
    const k = `${tabella}|${codice}`
    const v = this.m.get(k)
    if (v) this.m.set(k, { ...v, conteggio: v.conteggio + n })
    else this.m.set(k, { tabella, codice, conteggio: n })
  }
  elenco(): VoceConteggio<C>[] {
    return [...this.m.values()]
  }
}

const iso = (a: number, m: number, g: number): string =>
  `${String(a).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(g).padStart(2, '0')}`

/** Valori della riga ripuliti dagli spazi, senza i vuoti. */
function campiNonVuoti(riga: RigaGrezza): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(riga.campi)) {
    const t = (v ?? '').trim()
    if (t !== '') out[k] = t
  }
  return out
}

const tre = (n: number): number => Math.round(n * 1000) / 1000

/** Chiave numerica di `COD` come la vedono i parser (`0012` e `12` sono la stessa riga). */
function chiaveCod(valore: string | null | undefined): string {
  const t = (valore ?? '').trim()
  if (t === '') return ''
  return /^\d+$/.test(t) ? String(Number(t)) : t
}

/** Nome della controparte dalla anagrafica dello staging (solo se il codice e' univoco), col codice. */
function nomiControparti(staging: StagingAperto): Promise<Map<string, string>> {
  return (async () => {
    const nomi = new Map<string, string | null>()
    if (!staging.ha('CLIFOR')) return new Map<string, string>()
    for await (const el of staging.leggi('CLIFOR')) {
      if (el.tipo !== 'riga') continue
      const cod = (el.riga.campi.COD ?? '').trim()
      const des = `${(el.riga.campi.DES ?? '').trim()} ${(el.riga.campi.EST ?? '').trim()}`.trim()
      if (cod === '') continue
      // Lo stesso COD in clienti e fornitori e' ambiguo: si lascia il solo codice.
      nomi.set(cod, nomi.has(cod) ? null : des)
    }
    return new Map([...nomi].filter((e): e is [string, string] => !!e[1]))
  })()
}

function etichetta(codice: string | null, nomi: Map<string, string>): string | null {
  if (codice === null || codice === '') return null
  const nome = nomi.get(codice)
  return (nome ? `${nome} (${codice})` : codice).slice(0, 200)
}

/** Il record decodificato senza il numero di riga dello staging e senza il grezzo (sta in `campi`). */
function senzaRiga(r: object): Record<string, unknown> {
  const { riga: _riga, grezzo: _grezzo, ...resto } = r as Record<string, unknown>
  return resto
}

function protocolloDi(r: RecordMovimento): { registro: string | null; protocollo: string | null } {
  const p = r.registri.find(x => x.protocollo !== null)
  return p
    ? { registro: p.registro.slice(0, 20), protocollo: String(p.protocollo) }
    : { registro: null, protocollo: null }
}

function controparteMovimento(r: RecordCorpoComune): string | null {
  const t = r.oper.tipo
  const ordine =
    t === 'SCARICO'
      ? [r.destinatario, r.trasportatore, r.produttore]
      : [r.produttore, r.destinatario, r.trasportatore]
  return ordine.find(s => s !== null)?.codice ?? null
}

type Generatore = {
  tabella: TabellaArchivio
  fase: string
  righe: RecordRigaArchivio[]
}

async function righeCorpo(
  staging: StagingAperto,
  mappa: MappaImport,
  tabella: 'MOVIMENTI' | 'FORMULARI',
  nomi: Map<string, string>,
  scarti: Contatori<CodiceScartoArchivio>,
  avvisi: Contatori<CodiceAvvisoArchivio>
): Promise<RecordRigaArchivio[]> {
  const contesto = { ditta: mappa.ditta, anno: mappa.anno }
  const decodificati = new Map<string, RecordMovimento | RecordFormulario>()
  const scartati = new Map<string, string>()
  if (tabella === 'MOVIMENTI') {
    const e = await parsaMovimenti(sorgenteDa(staging, tabella), contesto)
    for (const r of e.record) decodificati.set(String(r.cod), r)
    for (const s of e.scarti) if (!scartati.has(s.cod)) scartati.set(s.cod, s.codice)
  } else {
    const e = await parsaFormulari(sorgenteDa(staging, tabella), contesto)
    for (const r of e.record) decodificati.set(String(r.cod), r)
    for (const s of e.scarti) if (!scartati.has(s.cod)) scartati.set(s.cod, s.codice)
  }
  const out: RecordRigaArchivio[] = []
  const visti = new Set<string>()
  for await (const el of staging.leggi(tabella)) {
    if (el.tipo === 'scarto') {
      scarti.conta(tabella, 'RIGA_ILLEGGIBILE')
      continue
    }
    const cod = chiaveCod(el.riga.campi.COD)
    if (cod.length > 80) {
      scarti.conta(tabella, 'CHIAVE_TROPPO_LUNGA')
      continue
    }
    if (cod === '' || cod === '0') {
      scarti.conta(tabella, 'COD_ASSENTE')
      continue
    }
    if (visti.has(cod)) {
      scarti.conta(tabella, 'COD_DUPLICATO')
      continue
    }
    visti.add(cod)
    const dec = decodificati.get(cod) ?? null
    const motivo = dec ? null : (scartati.get(cod) ?? 'NON_DECODIFICATA')
    if (!dec) avvisi.conta(tabella, 'RIGA_NON_DECODIFICATA')
    const dati: Record<string, unknown> = {
      campi: campiNonVuoti(el.riga),
      decodificato: dec ? senzaRiga(dec) : null,
      scarto: motivo,
    }
    let registro: string | null = null
    let protocollo: string | null = null
    if (dec && dec.tabella === 'MOVIMENTI') ({ registro, protocollo } = protocolloDi(dec))
    if (dec && dec.tabella === 'FORMULARI')
      protocollo = dec.formu !== '' ? dec.formu.slice(0, 40) : null
    out.push({
      tabella,
      cod,
      data: dec ? (dec.data ?? dec.dataRegistrazione) : null,
      protocollo,
      registro,
      cer: dec?.cer?.codice ?? null,
      causale: dec ? dec.causale.slice(0, 20) || null : null,
      quantitaKg: dec?.nettoKg != null ? tre(dec.nettoKg) : null,
      controparte: dec ? etichetta(controparteMovimento(dec), nomi) : null,
      dati,
    })
  }
  return out
}

function dataCompatta(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v)
  return m && dataValida(+m[1], +m[2], +m[3]) ? iso(+m[1], +m[2], +m[3]) : null
}

async function righeRenRegistrazioni(
  staging: StagingAperto,
  scarti: Contatori<CodiceScartoArchivio>,
  avvisi: Contatori<CodiceAvvisoArchivio>
): Promise<RecordRigaArchivio[]> {
  const tabella = 'REN_REGISTRAZIONI' as const
  const sorgente = 'RENregistrazioni'
  const out: RecordRigaArchivio[] = []
  const visti = new Set<string>()
  for await (const el of staging.leggi(sorgente)) {
    if (el.tipo === 'scarto') {
      scarti.conta(sorgente, 'RIGA_ILLEGGIBILE')
      continue
    }
    const c = campiNonVuoti(el.riga)
    const registro = c.REGISTRO ?? ''
    const protocollo = c.PROTOCOLLO ?? ''
    if (protocollo === '') {
      scarti.conta(sorgente, 'CHIAVE_ASSENTE')
      continue
    }
    const cod = `${registro}|${protocollo}`
    if (cod.length > 80) {
      scarti.conta(sorgente, 'CHIAVE_TROPPO_LUNGA')
      continue
    }
    if (visti.has(cod)) {
      scarti.conta(sorgente, 'CHIAVE_DUPLICATA')
      continue
    }
    visti.add(cod)
    let data: string | null = null
    if (c.DATAREGISTRAZIONE) {
      data = dataCompatta(c.DATAREGISTRAZIONE)
      if (data === null) avvisi.conta(sorgente, 'DATA_NON_INTERPRETATA')
    }
    let quantitaKg: number | null = null
    if (c.QuantitaRifiuto) {
      const n = decodificaNumeroIt(c.QuantitaRifiuto)
      const d = n.ok ? n : decodificaDecimaleSql(c.QuantitaRifiuto)
      if (d.ok && d.valore !== null) quantitaKg = tre(d.valore)
      else avvisi.conta(sorgente, 'QUANTITA_NON_INTERPRETATA')
    }
    out.push({
      tabella,
      cod,
      data,
      protocollo: protocollo.slice(0, 40),
      registro: registro === '' ? null : registro.slice(0, 20),
      cer: c.Cer ? c.Cer.slice(0, 12) : null,
      causale: c.CAUSALERENTRI ? c.CAUSALERENTRI.slice(0, 20) : null,
      quantitaKg,
      controparte: c.RagSocProd ? c.RagSocProd.slice(0, 200) : null,
      dati: { campi: c },
    })
  }
  return out
}

async function righeMud(
  staging: StagingAperto,
  sorgente: 'MUDAZ' | 'MUDTERZI',
  scarti: Contatori<CodiceScartoArchivio>
): Promise<RecordRigaArchivio[]> {
  const out: RecordRigaArchivio[] = []
  const visti = new Set<string>()
  for await (const el of staging.leggi(sorgente)) {
    if (el.tipo === 'scarto') {
      scarti.conta(sorgente, 'RIGA_ILLEGGIBILE')
      continue
    }
    const c = campiNonVuoti(el.riga)
    const cod = chiaveCod(c.COD)
    if (cod.length > 80) {
      scarti.conta(sorgente, 'CHIAVE_TROPPO_LUNGA')
      continue
    }
    if (cod === '') {
      scarti.conta(sorgente, 'COD_ASSENTE')
      continue
    }
    if (visti.has(cod)) {
      scarti.conta(sorgente, 'COD_DUPLICATO')
      continue
    }
    visti.add(cod)
    out.push({
      tabella: sorgente,
      cod,
      data: null,
      protocollo: c.MUD ? c.MUD.slice(0, 40) : null,
      registro: null,
      cer: null,
      causale: c.TIPO ? c.TIPO.slice(0, 20) : null,
      quantitaKg: null,
      controparte: null,
      dati: { campi: c },
    })
  }
  return out
}

/** Giacenza di ogni famiglia (magazzino, CER, stato fisico) al 31 dicembre dell'anno, ricalcolata da RELAZ. */
async function righeGiacenzeFineAnno(
  staging: StagingAperto,
  mappa: MappaImport,
  scarti: Contatori<CodiceScartoArchivio>,
  avvisi: Contatori<CodiceAvvisoArchivio>
): Promise<RecordRigaArchivio[]> {
  const contesto = { ditta: mappa.ditta, anno: mappa.anno }
  const movimenti = await parsaMovimenti(sorgenteDa(staging, 'MOVIMENTI'), contesto)
  const righe = await parsaGiacenzeRifiuti(sorgenteDa(staging, 'GIACENZE RIFIUTI'))
  const esito = calcolaGiacenzeAlTaglio({
    movimenti: movimenti.record,
    righeGiacenza: righe.record,
    dataTaglio: iso(mappa.anno, 12, 31),
    // Il registro del gestionale precedente e' il magazzino: nell'archivio resta il suo codice.
    registroDi: codice => (codice.trim() === '' ? null : codice.trim()),
  })
  for (const s of esito.scarti) scarti.conta('GIACENZE_FINE_ANNO', s.codice, s.conteggio)
  if (esito.differenzeGiascar.length > 0)
    avvisi.conta('GIACENZE_FINE_ANNO', 'DIFFERENZA_GIASCAR', esito.differenzeGiascar.length)
  return esito.famiglie.map(f => ({
    tabella: 'GIACENZE_FINE_ANNO' as const,
    cod: `${f.registroId}|${f.cerCode.replace(/\D/g, '')}|${f.statoFisico ?? '-'}`.slice(0, 80),
    data: iso(mappa.anno, 12, 31),
    protocollo: null,
    registro: f.registroId.slice(0, 20),
    cer: f.cerCode,
    causale: null,
    quantitaKg: tre(f.quantitaKg),
    controparte: null,
    dati: {
      statoFisico: f.statoFisico,
      unita: 'KG',
      origini: f.origini.map(o => ({
        anno: o.anno,
        protocollo: o.protocollo,
        quantita: o.quantita,
      })),
    },
  }))
}

// ---- Documenti ----

const CARTELLE_DOCUMENTI: Readonly<Record<string, TipoDocumentoArchivio>> = {
  'mud-telematico': 'MUD_TELEMATICO',
  ricevute: 'RICEVUTA',
  altro: 'ALTRO',
}
const MIME_PER_ESTENSIONE: Readonly<Record<string, (typeof MIME_DOCUMENTO_ARCHIVIO)[number]>> = {
  '.pdf': 'application/pdf',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
}

/** Firma minima del contenuto: l'estensione da sola non basta a dire che tipo di file e'. */
function firmaCoerente(mime: string, c: Buffer): boolean {
  const testa = c.subarray(0, 16).toString('latin1')
  if (mime === 'application/pdf') return testa.startsWith('%PDF-')
  if (mime === 'application/zip')
    return c[0] === 0x50 && c[1] === 0x4b && c[2] === 0x03 && c[3] === 0x04
  if (mime === 'application/xml' || mime === 'text/xml')
    return /^(\uFEFF|\xEF\xBB\xBF)?\s*</.test(c.subarray(0, 64).toString('latin1'))
  return true
}

function documentoNonValido(dettaglio: string): never {
  throw new PacchettoError('DOCUMENTI_NON_VALIDI', dettaglio)
}

/** Legge i file del cliente. Mai un collegamento, mai un file fuori dalle tre cartelle, mai oltre il tetto. */
async function leggiDocumenti(
  cartella: string,
  anno: number,
  avvisi: Contatori<CodiceAvvisoArchivio>
): Promise<DocumentoArchivioPacchetto[]> {
  const out: DocumentoArchivioPacchetto[] = []
  const visti = new Set<string>()
  let radice
  try {
    radice = await readdir(cartella, { withFileTypes: true })
  } catch {
    return documentoNonValido('la cartella dei documenti non esiste')
  }
  for (const voce of radice.sort((a, b) => a.name.localeCompare(b.name))) {
    const tipo = CARTELLE_DOCUMENTI[voce.name]
    if (!voce.isDirectory() || tipo === undefined)
      return documentoNonValido(
        'nella cartella dei documenti sono ammesse solo mud-telematico, ricevute e altro'
      )
    const sub = join(cartella, voce.name)
    const file = (await readdir(sub, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const f of file) {
      const percorso = join(sub, f.name)
      // lstat: un collegamento simbolico potrebbe puntare fuori dalla cartella.
      const info = await lstat(percorso)
      if (!info.isFile()) return documentoNonValido(`${voce.name}: un elemento non e un file`)
      const estensione = f.name.slice(f.name.lastIndexOf('.')).toLowerCase()
      const mime = MIME_PER_ESTENSIONE[estensione]
      if (mime === undefined) return documentoNonValido(`${voce.name}: estensione non ammessa`)
      if (info.size < 1 || info.size > DIMENSIONE_MASSIMA_DOCUMENTO)
        return documentoNonValido(`${voce.name}: dimensione fuori dai limiti (1 byte - 20 MB)`)
      // O_NOFOLLOW: un file sostituito da un collegamento fra lstat e open non si apre.
      let contenuto: Buffer
      try {
        const fd = await open(percorso, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const dopo = await fd.stat()
          if (!dopo.isFile() || dopo.size > DIMENSIONE_MASSIMA_DOCUMENTO)
            return documentoNonValido(`${voce.name}: dimensione fuori dai limiti (1 byte - 20 MB)`)
          contenuto = await fd.readFile()
        } finally {
          await fd.close()
        }
      } catch (e) {
        if (e instanceof PacchettoError) throw e
        return documentoNonValido(`${voce.name}: file non apribile`)
      }
      if (contenuto.length < 1 || contenuto.length > DIMENSIONE_MASSIMA_DOCUMENTO)
        return documentoNonValido(`${voce.name}: dimensione fuori dai limiti (1 byte - 20 MB)`)
      if (!firmaCoerente(mime, contenuto))
        return documentoNonValido(`${voce.name}: il contenuto non corrisponde all estensione`)
      const sha256 = createHash('sha256').update(contenuto).digest('hex')
      if (visti.has(sha256)) {
        avvisi.conta('DOCUMENTI', 'DOCUMENTO_DUPLICATO')
        continue
      }
      visti.add(sha256)
      out.push({
        tipo,
        annoRiferimento: anno,
        nomeFile: f.name,
        mime,
        dimensione: contenuto.length,
        sha256,
        contenutoBase64: contenuto.toString('base64'),
      })
    }
  }
  // Rete di sicurezza: lo stesso validatore del server.
  for (const d of out) validaRecordDocumentoArchivio(d)
  return out
}

/**
 * @param cartellaPacchetto cartella finale, col nome dell'archivio (`.../WW00012022`)
 * @throws PacchettoError `MAPPA_DIVERSA` se ditta o anno della mappa non sono quelli dello staging;
 *   `FILE_ASSENTE` se lo staging non ha nessuna tabella d'archivio; `DOCUMENTI_NON_VALIDI`
 */
export async function preparaArchivio(
  staging: StagingAperto,
  mappa: MappaImport,
  cartellaPacchetto: string,
  opzioni: OpzioniArchivio = {}
): Promise<RapportoArchivio> {
  if (staging.manifest.ditta !== mappa.ditta || staging.manifest.anno !== mappa.anno) {
    throw new PacchettoError(
      'MAPPA_DIVERSA',
      'ditta o anno della mappa non coincidono con quelli dello staging'
    )
  }
  // Un archivio e' un anno PRECEDENTE al taglio: il suo 31/12 non puo' cadere dopo la data di taglio
  // (con taglio al 31/12 l'anno del taglio e' ancora archiviabile). Altrimenti l'anno e' anche nel registro vivo.
  if (`${mappa.anno}-12-31` > mappa.dataTaglio) {
    throw new PacchettoError(
      'MAPPA_DIVERSA',
      'l anno dell archivio non e precedente alla data di taglio della mappa'
    )
  }
  const scarti = new Contatori<CodiceScartoArchivio>()
  const avvisi = new Contatori<CodiceAvvisoArchivio>()
  const nomi = await nomiControparti(staging)
  const generatori: Generatore[] = []
  const aggiungi = async (
    tabella: TabellaArchivio,
    presente: boolean,
    produci: () => Promise<RecordRigaArchivio[]>
  ) => {
    if (!presente) return
    const righe = await produci()
    const fase = FASI_ARCHIVIO.find(f => f.tabella === tabella)?.fase as string
    generatori.push({ tabella, fase, righe })
  }
  await aggiungi('MOVIMENTI', staging.ha('MOVIMENTI'), () =>
    righeCorpo(staging, mappa, 'MOVIMENTI', nomi, scarti, avvisi)
  )
  await aggiungi('FORMULARI', staging.ha('FORMULARI'), () =>
    righeCorpo(staging, mappa, 'FORMULARI', nomi, scarti, avvisi)
  )
  await aggiungi('REN_REGISTRAZIONI', staging.ha('RENregistrazioni'), () =>
    righeRenRegistrazioni(staging, scarti, avvisi)
  )
  await aggiungi(
    'GIACENZE_FINE_ANNO',
    staging.ha('MOVIMENTI') && staging.ha('GIACENZE RIFIUTI'),
    () => righeGiacenzeFineAnno(staging, mappa, scarti, avvisi)
  )
  await aggiungi('MUDAZ', staging.ha('MUDAZ'), () => righeMud(staging, 'MUDAZ', scarti))
  await aggiungi('MUDTERZI', staging.ha('MUDTERZI'), () => righeMud(staging, 'MUDTERZI', scarti))

  const documenti =
    opzioni.documenti !== undefined
      ? await leggiDocumenti(opzioni.documenti, mappa.anno, avvisi)
      : []

  const fasi: FaseDaScrivere[] = [
    ...generatori
      .filter(g => g.righe.length > 0)
      .map(g => ({ ambito: 'ARCHIVIO' as const, fase: g.fase, record: g.righe })),
    ...(documenti.length > 0
      ? [{ ambito: 'ARCHIVIO' as const, fase: FASE_DOCUMENTI, record: documenti }]
      : []),
  ]
  if (fasi.length === 0)
    throw new PacchettoError('FILE_ASSENTE', 'nessuna riga o documento da archiviare')
  const manifest = await scriviPacchetto({
    cartella: cartellaPacchetto,
    archivio: staging.archivio,
    hashStaging: staging.hashManifest,
    mappa,
    fasi,
  })
  const righe: Partial<Record<TabellaArchivio, number>> = {}
  for (const g of generatori) if (g.righe.length > 0) righe[g.tabella] = g.righe.length
  return {
    manifest,
    righe,
    documenti: documenti.length,
    scarti: scarti.elenco(),
    avvisi: avvisi.elenco(),
  }
}
