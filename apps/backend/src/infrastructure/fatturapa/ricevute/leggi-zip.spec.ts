import JSZip from 'jszip'
import { LIMITI_ZIP, leggiZip, type VoceZip } from './leggi-zip'

const MB = 1024 * 1024

async function zip(voci: [string, string | Buffer][]): Promise<Buffer> {
  const archivio = new JSZip()
  for (const [nome, contenuto] of voci) archivio.file(nome, contenuto)
  return archivio.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

async function voci(contenuto: Buffer): Promise<VoceZip[]> {
  const esito = await leggiZip(contenuto)
  if (!esito.ok) throw new Error(esito.motivo)
  return esito.voci
}

const saltata = (nome: string, motivo: string): VoceZip => ({ nome, contenuto: null, motivo })
const letta = (nome: string, contenuto: string): VoceZip => ({
  nome,
  contenuto: Buffer.from(contenuto),
  motivo: null,
})

describe('leggiZip', () => {
  it('legge i file alla radice e a un livello di cartella', async () => {
    const archivio = await zip([
      ['a.xml', '<a/>'],
      ['cartella/b.xml.p7m', 'busta'],
    ])
    expect(await voci(archivio)).toEqual([letta('a.xml', '<a/>'), letta('b.xml.p7m', 'busta')])
  })

  it('salta un file in una cartella annidata oltre un livello', async () => {
    expect(await voci(await zip([['x/y/c.xml', '<c/>']]))).toEqual([
      saltata('c.xml', 'cartella annidata oltre un livello'),
    ])
  })

  it('ignora i metadati di macOS e i file che non sono fatture', async () => {
    const archivio = await zip([
      ['__MACOSX/._a.xml', 'metadati'],
      ['note.txt', 'note'],
    ])
    expect(await voci(archivio)).toEqual([
      saltata('._a.xml', 'ignorato'),
      saltata('note.txt', 'ignorato'),
    ])
  })

  it('salta uno zip dentro lo zip', async () => {
    const interno = await zip([['a.xml', '<a/>']])
    expect(await voci(await zip([['interno.zip', interno]]))).toEqual([
      saltata('interno.zip', 'zip annidato non ammesso'),
    ])
  })

  it.each([
    ['../../etc/passwd.xml', 'passwd.xml'],
    ['/etc/passwd.xml', 'passwd.xml'],
    ['..\\..\\passwd.xml', 'passwd.xml'],
    ['cartella/fattura "1".xml', 'fattura _1_.xml'],
  ])('ripulisce il nome ostile %j', async (originale, nome) => {
    expect(await voci(await zip([[originale, '<a/>']]))).toEqual([letta(nome, '<a/>')])
  })

  it('valuta la profondità sul nome originale, non su quello ripulito da JSZip', async () => {
    expect(await voci(await zip([['x/y/../z.xml', '<a/>']]))).toEqual([
      saltata('z.xml', 'cartella annidata oltre un livello'),
    ])
  })

  it('rifiuta più di 500 file, senza contare le cartelle', async () => {
    const file = (n: number): [string, string][] =>
      Array.from({ length: n }, (_, i) => [`c${i}/${i}.xml`, '<a/>'])
    expect(await voci(await zip(file(LIMITI_ZIP.file)))).toHaveLength(500)
    expect(await leggiZip(await zip(file(501)))).toEqual({
      ok: false,
      motivo: 'zip con più di 500 file',
    })
  })

  it('rifiuta un numero illimitato di cartelle vuote', async () => {
    const archivio = new JSZip()
    for (let i = 0; i < 2001; i++) archivio.folder(`c${i}`)
    expect(await leggiZip(await archivio.generateAsync({ type: 'nodebuffer' }))).toEqual({
      ok: false,
      motivo: 'zip con più di 500 file',
    })
  })

  it('salta un file che si decomprime oltre 5 MB', async () => {
    const archivio = await zip([
      ['grande.xml', Buffer.alloc(6 * MB)],
      ['a.xml', '<a/>'],
    ])
    expect(await voci(archivio)).toEqual([
      saltata('grande.xml', 'file oltre 5 MB'),
      letta('a.xml', '<a/>'),
    ])
  })

  it('misura i byte decompressi, non la dimensione dichiarata', async () => {
    const archivio = await zip([['grande.xml', Buffer.alloc(6 * MB)]])
    // Dimensione decompressa falsa (10 byte) nella directory centrale.
    const centrale = archivio.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    archivio.writeUInt32LE(10, centrale + 24)
    expect(await voci(archivio)).toEqual([saltata('grande.xml', 'file oltre 5 MB')])
  })

  it('rifiuta uno zip che si decomprime oltre 100 MB', async () => {
    const pieno = Buffer.alloc(LIMITI_ZIP.perFile)
    const archivio = await zip(Array.from({ length: 21 }, (_, i) => [`${i}.xml`, pieno]))
    expect(await leggiZip(archivio)).toEqual({
      ok: false,
      motivo: 'zip oltre il limite di decompressione',
    })
  })

  it('rifiuta uno zip oltre 50 MB', async () => {
    expect(await leggiZip(Buffer.alloc(LIMITI_ZIP.dimensione + 1))).toEqual({
      ok: false,
      motivo: 'zip oltre 50 MB',
    })
  })

  it('rifiuta un archivio corrotto', async () => {
    const corrotto = Buffer.from('PK\x03\x04 non è uno zip')
    expect(await leggiZip(corrotto)).toEqual({ ok: false, motivo: 'zip non leggibile' })
  })

  it('salta una voce con i dati compressi corrotti', async () => {
    const archivio = await zip([['a.xml', 'x'.repeat(1000)]])
    archivio.fill(0xff, 30 + 'a.xml'.length, 30 + 'a.xml'.length + 4)
    expect(await voci(archivio)).toEqual([saltata('a.xml', 'file non leggibile')])
  })
})
