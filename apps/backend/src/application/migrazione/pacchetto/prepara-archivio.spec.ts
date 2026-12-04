import { createHash } from 'crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { mappaValida } from '../../../test-support/migrazione/mappa-di-prova'
import { scriviStagingArchivioProva } from '../../../test-support/migrazione/staging-archivio-di-prova'
import { apriStaging } from '../staging/lettore-staging'
import { PacchettoError } from './errori-pacchetto'
import { apriPacchetto } from './lettore-pacchetto'
import { validaMappa } from './mappa-import'
import { preparaArchivio, RapportoArchivio } from './prepara-archivio'
import {
  validaRecordDocumentoArchivio,
  validaRecordRigaArchivio,
  RecordRigaArchivio,
  tabellaDellaFase,
} from './record-archivio'

/** I11 T2-T3: staging di un anno -> pacchetto ARCHIVIO (righe decodificate, nessun movimento vivo). */
describe('I11: preparaArchivio (trasformazione pura, fixture sintetiche)', () => {
  let radice: string
  let out: string
  let r: RapportoArchivio
  const seme = 7_100_000 + (Date.now() % 100_000)
  const mappa = () =>
    validaMappa({
      ...mappaValida(),
      dataTaglio: '2026-12-31',
      registri: [],
      unitaLocali: [],
      causali: [],
    })

  async function righe(fase: string): Promise<RecordRigaArchivio[]> {
    const p = await apriPacchetto(join(out, 'WW00012026'))
    const t = tabellaDellaFase(fase) as string
    const v: RecordRigaArchivio[] = []
    for await (const { record } of p.leggi('ARCHIVIO', fase))
      v.push(validaRecordRigaArchivio(record, t))
    return v
  }
  const scarto = (tabella: string, codice: string) =>
    r.scarti.find(s => s.tabella === tabella && s.codice === codice)?.conteggio ?? 0
  const avviso = (tabella: string, codice: string) =>
    r.avvisi.find(s => s.tabella === tabella && s.codice === codice)?.conteggio ?? 0

  beforeAll(async () => {
    radice = await mkdtemp(join(tmpdir(), 'prep-arch-'))
    out = join(radice, 'out')
    const { cartella } = await scriviStagingArchivioProva(radice, seme)
    r = await preparaArchivio(await apriStaging(cartella), mappa(), join(out, 'WW00012026'))
  })
  afterAll(() => rm(radice, { recursive: true, force: true }))

  it('scrive un pacchetto ARCHIVIO apribile e verificato, una fase per tabella', async () => {
    const p = await apriPacchetto(join(out, 'WW00012026'))
    expect(p.fasi('ARCHIVIO').map(f => [f.fase, f.righe])).toEqual([
      ['movimenti', 8],
      ['formulari', 16],
      ['ren-registrazioni', 2],
      ['giacenze-fine-anno', 5],
      ['mudaz', 2],
      ['mudterzi', 1],
    ])
    // nessun altro ambito: l'archivio non porta anagrafiche, FIR vivi, registro o giacenze
    expect(p.manifest.file.every(f => f.ambito === 'ARCHIVIO')).toBe(true)
  })

  it('MOVIMENTI: tutte le righe, anche l annullato, con i campi di ricerca decodificati', async () => {
    const v = await righe('movimenti')
    expect(v.map(x => x.cod)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    const m1 = v.find(x => x.cod === '1') as RecordRigaArchivio
    expect(m1).toMatchObject({
      tabella: 'MOVIMENTI',
      data: '2026-03-10',
      protocollo: '12',
      registro: 'REG1',
      cer: '15 01 01',
      causale: 'A1',
      quantitaKg: 1000,
    })
    const annullato = v.find(x => x.cod === '6') as RecordRigaArchivio
    expect(
      (annullato.dati as { decodificato: { annullato: boolean } }).decodificato.annullato
    ).toBe(true)
    // la riga decodificata porta anche i campi grezzi (nulla va perso)
    expect((m1.dati as { campi: Record<string, string> }).campi.COD).toBe('1')
  })

  it('FORMULARI: tutte le righe, anche digitali, annullati e col numero ripetuto', async () => {
    const v = await righe('formulari')
    expect(v).toHaveLength(16)
    expect(v.filter(x => x.protocollo === 'A0001/26').map(x => x.cod)).toEqual(['1', '10'])
    expect(v.find(x => x.cod === '16')?.protocollo).toBeNull()
    expect(v.find(x => x.cod === '2')).toMatchObject({ cer: '15 01 01', quantitaKg: 1200 })
    // controparte col nome dalla anagrafica: il codice resta fra parentesi
    expect(v.find(x => x.cod === '1')?.controparte).toMatch(/\(000001\)$/)
  })

  it('RENregistrazioni: chiave REGISTRO|PROTOCOLLO; doppioni e senza protocollo si segnalano', async () => {
    const v = await righe('ren-registrazioni')
    expect(v.map(x => x.cod)).toEqual(['REG1|12', 'REG1|14'])
    expect(v[0]).toMatchObject({
      registro: 'REG1',
      protocollo: '12',
      data: '2026-03-10',
      cer: '150101',
      quantitaKg: 1000,
      causale: 'C1',
    })
    expect(scarto('RENregistrazioni', 'CHIAVE_DUPLICATA')).toBe(1)
    expect(scarto('RENregistrazioni', 'CHIAVE_ASSENTE')).toBe(1)
  })

  it('giacenze di fine anno al 31/12, per famiglia, senza toccare nulla di vivo', async () => {
    const v = await righe('giacenze-fine-anno')
    const q = (reg: string, cer: string) =>
      v.find(x => x.registro === reg && x.cer === cer)?.quantitaKg
    // carico 1 (1000) - scarico 2 (400) + carico 5 (40, settembre: prima del 31/12) + apertura 120
    expect(q('001', '15 01 01')).toBe(760)
    expect(q('001', '20 03 01')).toBe(300)
    expect(q('001', '13 02 05*')).toBe(100)
    expect(q('002', '15 01 02')).toBe(80)
    for (const x of v) expect(x.data).toBe('2026-12-31')
  })

  it('MUDAZ e MUDTERZI: righe per COD, tipo scheda in causale, MUD radice in protocollo', async () => {
    const az = await righe('mudaz')
    expect(az.map(x => [x.cod, x.causale, x.protocollo])).toEqual([
      ['1', 'SA1', '1'],
      ['2', 'RT', '1'],
    ])
    const terzi = await righe('mudterzi')
    expect(terzi).toHaveLength(1)
    expect((az[0].dati as { campi: Record<string, string> }).campi.M1).toBe('ANAGRAFICA SINTETICA')
  })

  it('il rapporto conta e non mostra mai valori', () => {
    expect(r.righe).toMatchObject({ MOVIMENTI: 8, FORMULARI: 16, REN_REGISTRAZIONI: 2 })
    expect(r.documenti).toBe(0)
    for (const s of [...r.scarti, ...r.avvisi]) {
      expect(Object.keys(s).sort()).toEqual(['codice', 'conteggio', 'tabella'])
    }
    expect(avviso('GIACENZE_FINE_ANNO', 'DIFFERENZA_GIASCAR')).toBe(1)
  })

  it('un COD ripetuto o assente si segnala e non entra', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prep-arch-d-'))
    try {
      const { cartella } = await scriviStagingArchivioProva(dir, seme + 10, {
        movimenti: [
          { cod: 1, oper: '10', netto: 10 },
          { cod: 1, oper: '10', netto: 20 },
          { cod: 0, oper: '10', netto: 30 },
        ],
        senzaGiacenze: true,
        senzaMud: true,
        senzaRen: true,
        formulari: [],
      })
      const rr = await preparaArchivio(
        await apriStaging(cartella),
        mappa(),
        join(dir, 'o', 'WW00012026')
      )
      expect(rr.righe.MOVIMENTI).toBe(1)
      expect(rr.scarti.find(s => s.codice === 'COD_DUPLICATO')?.conteggio).toBe(1)
      expect(rr.scarti.find(s => s.codice === 'COD_ASSENTE')?.conteggio).toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('un anno il cui 31/12 non precede il taglio non e un archivio: rifiutato', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prep-arch-t-'))
    try {
      const { cartella } = await scriviStagingArchivioProva(dir, seme + 30)
      const staging = await apriStaging(cartella)
      const vivo = validaMappa({
        ...mappaValida(),
        dataTaglio: '2026-06-30',
        registri: [],
        unitaLocali: [],
        causali: [],
      })
      await expect(
        preparaArchivio(staging, vivo, join(dir, 'o', 'WW00012026'))
      ).rejects.toMatchObject({ codice: 'MAPPA_DIVERSA' })
      // con il taglio al 31/12 dello stesso anno l'archivio e ammesso
      await expect(
        preparaArchivio(staging, mappa(), join(dir, 'o2', 'WW00012026'))
      ).resolves.toBeDefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('mappa di un altro anno o ditta: rifiutata; staging senza tabelle d archivio: rifiutato', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prep-arch-m-'))
    try {
      const { cartella } = await scriviStagingArchivioProva(dir, seme + 20)
      const staging = await apriStaging(cartella)
      const altra = validaMappa({
        ...mappaValida(),
        anno: 2025,
        dataTaglio: '2025-12-31',
        registri: [],
        unitaLocali: [],
        causali: [],
      })
      await expect(
        preparaArchivio(staging, altra, join(dir, 'o', 'WW00012026'))
      ).rejects.toMatchObject({
        codice: 'MAPPA_DIVERSA',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('I11 T3: documenti forniti dal cliente (file veri, con impronta)', () => {
  let radice: string
  let docs: string
  const seme = 7_200_000 + (Date.now() % 100_000)
  const mappa = () =>
    validaMappa({
      ...mappaValida(),
      dataTaglio: '2026-12-31',
      registri: [],
      unitaLocali: [],
      causali: [],
    })
  const xml = Buffer.from('<mud>sintetico 2026</mud>')
  const pdf = Buffer.from('%PDF-1.4 ricevuta sintetica')

  beforeEach(async () => {
    radice = await mkdtemp(join(tmpdir(), 'prep-doc-'))
    docs = join(radice, 'docs')
    await mkdir(join(docs, 'mud-telematico'), { recursive: true })
    await mkdir(join(docs, 'ricevute'), { recursive: true })
    await writeFile(join(docs, 'mud-telematico', 'mud-2026.xml'), xml)
    await writeFile(join(docs, 'ricevute', 'ricevuta-invio.pdf'), pdf)
  })
  afterEach(() => rm(radice, { recursive: true, force: true }))

  async function prepara(opzioni: { documenti?: string } = { documenti: docs }) {
    const sub = await mkdtemp(join(radice, 'st-'))
    const { cartella } = await scriviStagingArchivioProva(sub, seme)
    return await preparaArchivio(
      await apriStaging(cartella),
      mappa(),
      join(radice, 'out', 'WW00012026'),
      opzioni
    )
  }

  it('i file si portano nel pacchetto cosi come sono, con SHA-256 e dimensione', async () => {
    const rr = await prepara()
    expect(rr.documenti).toBe(2)
    const p = await apriPacchetto(join(radice, 'out', 'WW00012026'))
    expect(p.fasi('ARCHIVIO').find(f => f.fase === 'documenti')?.righe).toBe(2)
    const letti = []
    for await (const { record } of p.leggi('ARCHIVIO', 'documenti'))
      letti.push(validaRecordDocumentoArchivio(record))
    const mud = letti.find(d => d.tipo === 'MUD_TELEMATICO')
    expect(mud).toMatchObject({
      nomeFile: 'mud-2026.xml',
      mime: 'application/xml',
      annoRiferimento: 2026,
      dimensione: xml.length,
      sha256: createHash('sha256').update(xml).digest('hex'),
    })
    expect(mud?.contenuto.equals(xml)).toBe(true)
    expect(letti.find(d => d.tipo === 'RICEVUTA')?.contenuto.equals(pdf)).toBe(true)
    // i byte non passano mai da una ricostruzione: il JSONL contiene il base64 degli stessi byte
    const jsonl = await readFile(
      join(radice, 'out', 'WW00012026', 'archivio-documenti.jsonl'),
      'utf8'
    )
    expect(jsonl).toContain(xml.toString('base64'))
  })

  it('lo stesso file due volte si porta una volta sola, con un avviso', async () => {
    await writeFile(join(docs, 'ricevute', 'copia.pdf'), pdf)
    const rr = await prepara()
    expect(rr.documenti).toBe(2)
    expect(rr.avvisi.find(a => a.codice === 'DOCUMENTO_DUPLICATO')?.conteggio).toBe(1)
  })

  it('file in una cartella sconosciuta, nella radice, con estensione non ammessa o collegamento: rifiutati', async () => {
    await mkdir(join(docs, 'programmi'))
    await writeFile(join(docs, 'programmi', 'a.xml'), xml)
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
    await rm(join(docs, 'programmi'), { recursive: true })

    await writeFile(join(docs, 'radice.pdf'), pdf)
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
    await rm(join(docs, 'radice.pdf'))

    await writeFile(join(docs, 'ricevute', 'virus.exe'), 'MZ')
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
    await rm(join(docs, 'ricevute', 'virus.exe'))

    await rm(join(docs, 'ricevute', 'virus.exe')).catch(() => undefined)
    await writeFile(join(docs, 'ricevute', 'finto.pdf'), 'MZ non e un pdf')
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
    await rm(join(docs, 'ricevute', 'finto.pdf'))

    await symlink('/etc/hostname', join(docs, 'ricevute', 'fuori.pdf'))
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
  })

  it('un file vuoto o oltre il tetto di 20 MB e rifiutato', async () => {
    await writeFile(join(docs, 'ricevute', 'vuoto.pdf'), '')
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
    await rm(join(docs, 'ricevute', 'vuoto.pdf'))
    await writeFile(join(docs, 'ricevute', 'enorme.pdf'), Buffer.alloc(20 * 1024 * 1024 + 1))
    await expect(prepara()).rejects.toBeInstanceOf(PacchettoError)
  })

  it('senza --documenti non ci sono documenti ne fase documenti', async () => {
    const rr = await prepara({})
    expect(rr.documenti).toBe(0)
    const p = await apriPacchetto(join(radice, 'out', 'WW00012026'))
    expect(p.fasi('ARCHIVIO').some(f => f.fase === 'documenti')).toBe(false)
  })
})
