/**
 * Consultazione ed esportazione dell'archivio degli anni precedenti (I11 T4-T5) contro Postgres reale,
 * COME `wasteflow_app` dentro il contesto dell'azienda. Archivio sintetico caricato dal pacchetto di prova.
 */
import { PrismaClient } from '@prisma/client'
import { createHash } from 'crypto'
import JSZip from 'jszip'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { urlComeRuolo } from '../../../infrastructure/database/client-come-ruolo'

const urlProprietario =
  process.env.DATABASE_URL ??
  'postgresql://wasteflow:wasteflow_ci@127.0.0.1:55438/wasteflow_ci?schema=public'
process.env.DATABASE_URL = urlComeRuolo(
  'wasteflow_app',
  process.env.DB_APP_PASSWORD ?? 'wasteflow_app_dev',
  urlProprietario
)

import { eseguiCli } from '../../../cli/migrazione-carica'
import {
  PrismaService,
  creaPrismaServiceApplicativo,
} from '../../../infrastructure/persistence/prisma.service'
import { partitaIvaUnica } from '../../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../../test-support/cancella-azienda-di-prova'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import { scriviStagingArchivioProva } from '../../../test-support/migrazione/staging-archivio-di-prova'
import { CaricaPacchettoService } from '../caricamento/carica-pacchetto.service'
import { LottiImportService } from '../caricamento/lotti-import.service'
import { apriPacchetto } from '../pacchetto/lettore-pacchetto'
import { validaMappa } from '../pacchetto/mappa-import'
import { preparaArchivio } from '../pacchetto/prepara-archivio'
import { apriStaging } from '../staging/lettore-staging'
import { ArchivioImportatoService, ESPORTAZIONE_MASSIMA_RIGHE } from './archivio-importato.service'

describe('ArchivioImportatoService — Postgres reale, ruolo wasteflow_app', () => {
  const owner = new PrismaClient({ datasourceUrl: urlProprietario })
  let app: PrismaService
  let servizio: ArchivioImportatoService
  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }
  const tenantCreati: string[] = []
  let radice: string
  let t1: string
  let t2: string
  let archivioId: string
  const seme = 7_500_000 + (Date.now() % 40_000)
  const xml = Buffer.from('<mud>consultazione sintetica</mud>')

  async function azienda(nome: string): Promise<string> {
    const t = await owner.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: nome, country: 'IT' },
    })
    tenantCreati.push(t.id)
    return t.id
  }

  beforeAll(async () => {
    app = creaPrismaServiceApplicativo()
    await app.onModuleInit()
    servizio = new ArchivioImportatoService(app)
    radice = await mkdtemp(join(tmpdir(), 'arch-svc-'))
    t1 = await azienda('Archivio Uno SRL')
    t2 = await azienda('Archivio Due SRL')
    const sub = await mkdtemp(join(radice, 'st-'))
    const st = await scriviStagingArchivioProva(sub, seme)
    const mappa = validaMappa({
      ...mappaValida(),
      dataTaglio: '2026-12-31',
      tenantId: t1,
      registri: [],
      unitaLocali: [],
      causali: [],
      agganci: [],
    })
    const docs = join(sub, 'docs')
    await mkdir(join(docs, 'mud-telematico'), { recursive: true })
    await writeFile(join(docs, 'mud-telematico', 'mud-2026.xml'), xml)
    const cartella = join(await mkdtemp(join(radice, 'pk-')), 'WW00012026')
    await preparaArchivio(await apriStaging(st.cartella), mappa, cartella, { documenti: docs })
    const p = await apriPacchetto(cartella)
    const carica = new CaricaPacchettoService(app, new LottiImportService(app, logger), logger)
    const out: string[] = []
    const codice = await eseguiCli(
      ['--tenant', t1, '--pacchetto', p.cartella, '--ambito', 'ARCHIVIO'],
      { scrivi: m => out.push(m), errore: m => out.push(m) },
      carica
    )
    expect(codice).toBe(0)
    archivioId = (await owner.archivioImportato.findFirstOrThrow({ where: { tenantId: t1 } })).id
  })
  afterAll(async () => {
    await cancellaAziendeDiProva(owner, tenantCreati)
    await app.onModuleDestroy()
    await owner.$disconnect()
    await rm(radice, { recursive: true, force: true })
  })

  it('elenca gli anni con i conteggi per tabella e i documenti; un altra azienda non vede nulla', async () => {
    const anni = await servizio.elencaAnni(t1)
    expect(anni).toHaveLength(1)
    expect(anni[0]).toMatchObject({
      id: archivioId,
      archivio: 'WW00012026',
      anno: 2026,
      documenti: 1,
    })
    expect(anni[0].righe).toMatchObject({
      MOVIMENTI: 8,
      FORMULARI: 16,
      REN_REGISTRAZIONI: 2,
      GIACENZE_FINE_ANNO: 5,
      MUDAZ: 2,
      MUDTERZI: 1,
    })
    expect(await servizio.elencaAnni(t2)).toEqual([])
  })

  it('cerca per CER (anche senza spazi), data, protocollo e controparte, con paginazione e totale', async () => {
    const tutte = await servizio.cerca(t1, archivioId, { tabella: 'MOVIMENTI' })
    expect(tutte).toMatchObject({ totale: 8, pagina: 1, dimensione: 50 })
    expect(tutte.righe).toHaveLength(8)
    // ordine per data, poi protocollo
    const date = tutte.righe.map(r => r.data)
    expect([...date].sort()).toEqual(date)

    const cer = await servizio.cerca(t1, archivioId, { tabella: 'MOVIMENTI', cer: '150101' })
    expect(cer.righe.length).toBeGreaterThan(0)
    for (const r of cer.righe) expect(r.cer).toBe('15 01 01')
    expect(
      (await servizio.cerca(t1, archivioId, { tabella: 'MOVIMENTI', cer: '15 01 01' })).totale
    ).toBe(cer.totale)

    const periodo = await servizio.cerca(t1, archivioId, {
      tabella: 'MOVIMENTI',
      da: '2026-05-01',
      a: '2026-05-31',
    })
    expect(periodo.righe.map(r => r.cod).sort()).toEqual(['2', '7', '8'])

    const prot = await servizio.cerca(t1, archivioId, { tabella: 'MOVIMENTI', protocollo: '12' })
    expect(prot.righe.map(r => r.cod)).toEqual(['1'])

    const controparte = await servizio.cerca(t1, archivioId, {
      tabella: 'FORMULARI',
      controparte: 'produttore uno',
    })
    expect(controparte.totale).toBeGreaterThan(0)
    // i caratteri jolly non sono jolly
    expect(
      (await servizio.cerca(t1, archivioId, { tabella: 'FORMULARI', controparte: '%' })).totale
    ).toBe(0)

    const pagina2 = await servizio.cerca(t1, archivioId, {
      tabella: 'FORMULARI',
      pagina: 2,
      dimensione: 5,
    })
    expect(pagina2).toMatchObject({ totale: 16, pagina: 2, dimensione: 5 })
    expect(pagina2.righe).toHaveLength(5)
    // la dimensione ha un tetto
    expect(
      (await servizio.cerca(t1, archivioId, { tabella: 'FORMULARI', dimensione: 5000 })).dimensione
    ).toBe(200)
  })

  it('la riga non porta il contenuto decodificato; il dettaglio si', async () => {
    const lista = await servizio.cerca(t1, archivioId, { tabella: 'MUDAZ' })
    expect(JSON.stringify(lista.righe)).not.toContain('ANAGRAFICA SINTETICA')
    const dett = await servizio.dettaglio(t1, lista.righe[0].id)
    expect(JSON.stringify(dett.dati)).toContain('ANAGRAFICA SINTETICA')
    expect(dett).toMatchObject({ tabella: 'MUDAZ' })
  })

  it('archivio o riga di un altra azienda: non trovati', async () => {
    await expect(servizio.cerca(t2, archivioId, { tabella: 'MOVIMENTI' })).rejects.toMatchObject({
      status: 404,
    })
    const riga = await owner.rigaArchivioImportato.findFirstOrThrow({ where: { tenantId: t1 } })
    await expect(servizio.dettaglio(t2, riga.id)).rejects.toMatchObject({ status: 404 })
    await expect(servizio.documenti(t2, archivioId)).rejects.toMatchObject({ status: 404 })
  })

  it('tabella non ammessa: 400', async () => {
    await expect(
      servizio.cerca(t1, archivioId, { tabella: 'utenti' as never })
    ).rejects.toMatchObject({ status: 400 })
  })

  it('documenti: elenco senza byte e download con i byte originali e l impronta verificata', async () => {
    const elenco = await servizio.documenti(t1, archivioId)
    expect(elenco).toHaveLength(1)
    expect(elenco[0]).toMatchObject({
      tipo: 'MUD_TELEMATICO',
      nomeFile: 'mud-2026.xml',
      dimensione: xml.length,
      sha256: createHash('sha256').update(xml).digest('hex'),
    })
    expect(JSON.stringify(elenco)).not.toContain('consultazione sintetica')
    const f = await servizio.scaricaDocumento(t1, elenco[0].id)
    expect(f.contenuto.equals(xml)).toBe(true)
    expect(f.mime).toBe('application/xml')
    await expect(servizio.scaricaDocumento(t2, elenco[0].id)).rejects.toMatchObject({ status: 404 })
  })

  it('pacchetto d archivio: CSV per tabella, PDF del registro, documenti e manifest con le impronte', async () => {
    const z = await servizio.esportaPacchetto(t1, archivioId)
    expect(z.nomeFile).toBe('archivio-WW00012026.zip')
    const zip = await JSZip.loadAsync(z.contenuto)
    const nomi = Object.keys(zip.files)
      .filter(n => !zip.files[n].dir)
      .sort()
    expect(nomi).toEqual(
      expect.arrayContaining([
        'manifest.json',
        'csv/movimenti.csv',
        'csv/formulari.csv',
        'csv/ren-registrazioni.csv',
        'csv/giacenze-fine-anno.csv',
        'csv/mudaz.csv',
        'csv/mudterzi.csv',
        'registro/registro-2026-parte-01.pdf',
        'documenti/mud-telematico/mud-2026.xml',
      ])
    )
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'))
    expect(manifest).toMatchObject({
      formato: 'wasteflow-archivio/1',
      archivio: 'WW00012026',
      anno: 2026,
      separatoreCsv: ';',
      azienda: { ragioneSociale: 'Archivio Uno SRL' },
    })
    expect(manifest.hashPacchetto).toMatch(/^[0-9a-f]{64}$/)
    // ogni file del pacchetto e nel manifest con la sua impronta e dimensione, e viceversa
    expect(manifest.file.map((f: { percorso: string }) => f.percorso).sort()).toEqual(
      nomi.filter(n => n !== 'manifest.json')
    )
    for (const f of manifest.file) {
      const byte = await zip.file(f.percorso)!.async('nodebuffer')
      expect(createHash('sha256').update(byte).digest('hex')).toBe(f.sha256)
      expect(byte.length).toBe(f.byte)
    }
    const csv = (await zip.file('csv/movimenti.csv')!.async('string')).replace(/^\uFEFF/, '')
    const righe = csv.trim().split('\r\n')
    expect(righe).toHaveLength(9)
    expect(righe[0].split(';').slice(0, 9)).toEqual([
      'tabella',
      'cod',
      'data',
      'protocollo',
      'registro',
      'cer',
      'causale',
      'quantita_kg',
      'controparte',
    ])
    expect(righe[0]).toContain(';NETTO') // le colonne grezze del gestionale restano
    const pdf = await zip.file('registro/registro-2026-parte-01.pdf')!.async('nodebuffer')
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    const doc = await zip.file('documenti/mud-telematico/mud-2026.xml')!.async('nodebuffer')
    expect(doc.equals(xml)).toBe(true)
    // l'impronta del file e del pacchetto restano quelle dell'archivio caricato
    const caricato = await owner.archivioImportato.findUniqueOrThrow({ where: { id: archivioId } })
    expect(manifest.hashPacchetto).toBe(caricato.hashPacchetto)
  })

  /** Archivio sintetico con `n` movimenti (generate_series dal proprietario: veloce, nessun pacchetto). */
  async function archivioGrande(n: number): Promise<{ tenantId: string; archivioId: string }> {
    const tenantId = await azienda('Archivio Grande SRL')
    const lotto = await owner.lottoImport.create({
      data: {
        tenantId,
        importSource: 'LEGACY',
        archivio: 'WW00012021',
        ambito: 'ARCHIVIO',
        formatoStaging: 'wasteflow-pacchetto/1',
        hashStaging: 'c'.repeat(64),
      },
    })
    const a = await owner.archivioImportato.create({
      data: {
        tenantId,
        lottoImportId: lotto.id,
        archivio: 'WW00012021',
        anno: 2021,
        hashPacchetto: 'c'.repeat(64),
      },
    })
    await owner.$executeRaw`
      INSERT INTO "righe_archivio_importato" ("tenant_id", "archivio_id", "tabella", "cod", "data",
        "protocollo", "cer", "quantita_kg", "dati")
      SELECT ${tenantId}::uuid, ${a.id}::uuid, 'MOVIMENTI', lpad(g::text, 6, '0'),
        DATE '2021-01-01' + (g % 300), g::text, '15 01 01', g, jsonb_build_object('campi', jsonb_build_object('COD', g::text))
      FROM generate_series(1, ${n}::int) g`
    return { tenantId, archivioId: a.id }
  }

  it('oltre il tetto: 413 con un messaggio chiaro, senza costruire nulla', async () => {
    const { tenantId, archivioId } = await archivioGrande(ESPORTAZIONE_MASSIMA_RIGHE + 1)
    await expect(servizio.esportaPacchetto(tenantId, archivioId)).rejects.toMatchObject({
      status: 413,
      message: expect.stringContaining('50000 righe'),
    })
  })

  it('oltre il tetto in byte dei dati: 413 anche con poche righe', async () => {
    const { tenantId, archivioId } = await archivioGrande(100)
    const prima = servizio.tettoByteDati
    servizio.tettoByteDati = 1000
    try {
      await expect(servizio.esportaPacchetto(tenantId, archivioId)).rejects.toMatchObject({
        status: 413,
        message: expect.stringContaining('MB di dati'),
      })
    } finally {
      servizio.tettoByteDati = prima
    }
  })

  it('un anno di piu lotti di lettura: nessuna riga persa o doppia, parti PDF da 1000', async () => {
    const { tenantId, archivioId } = await archivioGrande(4500)
    const z = await servizio.esportaPacchetto(tenantId, archivioId)
    const zip = await JSZip.loadAsync(z.contenuto)
    const csv = (await zip.file('csv/movimenti.csv')!.async('string')).replace(/^\uFEFF/, '')
    const righe = csv.trim().split('\r\n')
    expect(righe).toHaveLength(4501)
    const cod = righe.slice(1).map(r => r.split(';')[1])
    expect(new Set(cod).size).toBe(4500)
    expect(cod).toEqual([...cod].sort()) // ordine keyset su cod
    const pdf = Object.keys(zip.files)
      .filter(n => n.startsWith('registro/') && n.endsWith('.pdf'))
      .sort()
    expect(pdf).toHaveLength(5)
    expect(pdf[0]).toBe('registro/registro-2021-parte-01.pdf')
  }, 60_000)

  it('le letture sono brevi: nessuna transazione resta aperta durante l esportazione', async () => {
    const { tenantId, archivioId } = await archivioGrande(2500)
    const aperte: number[] = []
    const sonda = setInterval(() => {
      void owner.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_stat_activity
          WHERE usename = 'wasteflow_app' AND state = 'idle in transaction'
            AND now() - xact_start > interval '5 seconds'`.then(r => aperte.push(Number(r[0].n)))
    }, 200)
    try {
      await servizio.esportaPacchetto(tenantId, archivioId)
    } finally {
      clearInterval(sonda)
    }
    expect(Math.max(0, ...aperte)).toBe(0)
  }, 60_000)

  it('sola lettura: il servizio non scrive e l esportazione non lascia tracce nel database', async () => {
    const sorgente = await readFile(join(__dirname, 'archivio-importato.service.ts'), 'utf8')
    const senzaCommenti = sorgente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    // (`.update(` di createHash non e una scrittura: si cercano le scritture sui modelli)
    expect(senzaCommenti).not.toMatch(
      /\b(tx|prisma)\.\w+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/
    )
    expect(senzaCommenti).not.toMatch(/\$executeRaw|INSERT\s|UPDATE\s|DELETE\s/i)
    const prima = await owner.rigaArchivioImportato.count({ where: { tenantId: t1 } })
    await servizio.esportaPacchetto(t1, archivioId)
    expect(await owner.rigaArchivioImportato.count({ where: { tenantId: t1 } })).toBe(prima)
  })
})
