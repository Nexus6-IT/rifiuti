import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { mappaValida } from '../test-support/migrazione/mappa-di-prova'
import { scriviStagingArchivioProva } from '../test-support/migrazione/staging-archivio-di-prova'
import { eseguiCli } from './migrazione-prepara'

/** I11: `migrazione:prepara --archivio [--documenti <cartella>]` (fixture sintetiche). */
describe('migrazione:prepara --archivio', () => {
  let radice: string
  let staging: string
  let mappaFile: string
  let docs: string
  const seme = 7_300_000 + (Date.now() % 100_000)

  beforeEach(async () => {
    radice = await mkdtemp(join(tmpdir(), 'cli-arch-'))
    staging = (await scriviStagingArchivioProva(radice, seme)).cartella
    mappaFile = join(radice, 'mappa.json')
    await writeFile(
      mappaFile,
      JSON.stringify({
        ...mappaValida(),
        dataTaglio: '2026-12-31',
        registri: [],
        unitaLocali: [],
        causali: [],
      })
    )
    docs = join(radice, 'docs')
    await mkdir(join(docs, 'mud-telematico'), { recursive: true })
    await writeFile(join(docs, 'mud-telematico', 'mud.xml'), '<mud>sintetico</mud>')
  })
  afterEach(() => rm(radice, { recursive: true, force: true }))

  async function lancia(argv: string[]) {
    const righe: string[] = []
    const codice = await eseguiCli(argv, {
      scrivi: m => righe.push(m),
      errore: m => righe.push(`ERR ${m}`),
    })
    return { codice, righe }
  }

  it('scrive il pacchetto d archivio e riassume righe, scarti e documenti', async () => {
    const { codice, righe } = await lancia([
      staging,
      '--archivio',
      '--mappa',
      mappaFile,
      '--destinazione',
      join(radice, 'out'),
      '--documenti',
      docs,
    ])
    expect(codice).toBe(0)
    expect(righe).toContain('ARCHIVIO/movimenti: 8 righe')
    expect(righe).toContain('ARCHIVIO/formulari: 16 righe')
    expect(righe).toContain('ARCHIVIO/documenti: 1 righe')
    expect(righe).toContain('scarto RENregistrazioni CHIAVE_DUPLICATA: 1')
    // nessun valore dei record nel rapporto
    expect(righe.join('\n')).not.toMatch(/PRODUTTORE|SINTETIC/)
    const m = JSON.parse(await readFile(join(radice, 'out', 'WW00012026', 'manifest.json'), 'utf8'))
    expect(m.file.every((f: { ambito: string }) => f.ambito === 'ARCHIVIO')).toBe(true)
  })

  it('--documenti senza --archivio e un uso errato', async () => {
    const { codice } = await lancia([
      staging,
      '--mappa',
      mappaFile,
      '--destinazione',
      join(radice, 'out'),
      '--documenti',
      docs,
    ])
    expect(codice).toBe(64)
  })

  it('una cartella di documenti non valida e rifiutata (2) e non lascia il pacchetto', async () => {
    await writeFile(join(docs, 'radice.pdf'), 'x')
    const { codice, righe } = await lancia([
      staging,
      '--archivio',
      '--mappa',
      mappaFile,
      '--destinazione',
      join(radice, 'out'),
      '--documenti',
      docs,
    ])
    expect(codice).toBe(2)
    expect(righe.some(l => l.startsWith('ERR rifiutato'))).toBe(true)
  })

  it('un pacchetto gia presente non si sovrascrive senza --forza', async () => {
    const base = [
      staging,
      '--archivio',
      '--mappa',
      mappaFile,
      '--destinazione',
      join(radice, 'out'),
    ]
    expect((await lancia(base)).codice).toBe(0)
    expect((await lancia(base)).codice).toBe(1)
    expect((await lancia([...base, '--forza'])).codice).toBe(0)
  })
})
