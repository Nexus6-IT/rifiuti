import JSZip from 'jszip'
import { LIMITI_ZIP, leggiZip, type VoceZip } from './leggi-zip'

const MB = 1024 * 1024

// I casi al limite creano e leggono centinaia di voci, e JSZip cede il turno a ogni voce: con la
// macchina carica superano i 30 s predefiniti. Qui si verifica l'esito, non la velocita'.
jest.setTimeout(120_000)

async function zip(voci: [string, string | Buffer][]): Promise<Buffer> {
  const archivio = new JSZip()
  // Con `..` nel nome JSZip scriverebbe anche le cartelle `../`, che in lettura coincidono fra
  // loro: l'archivio ostile da provare ha la sola voce del file.
  for (const [nome, contenuto] of voci) {
    archivio.file(nome, contenuto, { createFolders: !nome.includes('..') })
  }
  // Livello minimo: conta che le voci siano compresse, non quanto. Il massimo costa secondi di CPU.
  return archivio.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 1 },
  })
}

async function ignorati(contenuto: Buffer): Promise<number> {
  const esito = await leggiZip(contenuto)
  if (!esito.ok) throw new Error(esito.motivo)
  return esito.ignorati
}

async function nomiIgnorati(contenuto: Buffer): Promise<string[]> {
  const esito = await leggiZip(contenuto)
  if (!esito.ok) throw new Error(esito.motivo)
  return esito.nomiIgnorati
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
    expect(await voci(archivio)).toEqual([])
    expect(await ignorati(archivio)).toBe(2)
  })

  it('ignora i file di metadati dell’Agenzia delle Entrate, senza badare alle maiuscole', async () => {
    const archivio = await zip([
      ['a.xml', '<a/>'],
      ['a.xml_metaDato.xml', '<m/>'],
      ['cartella/b.xml.p7m_METADATO.XML', '<m/>'],
      ['x/y/c_metadato.xml', '<m/>'],
    ])
    expect(await voci(archivio)).toEqual([letta('a.xml', '<a/>')])
    expect(await ignorati(archivio)).toBe(3)
    expect(await nomiIgnorati(archivio)).toEqual([])
  })

  it('riporta i nomi dei file ignorati, ma non quelli dei metadati', async () => {
    const archivio = await zip([
      ['a.xml', '<a/>'],
      ['cartella/fattura.pdf', 'pdf'],
      ['note.txt', 'note'],
      ['a.xml_metaDato.xml', '<m/>'],
      ['__MACOSX/._a.xml', 'metadati'],
    ])
    expect(await nomiIgnorati(archivio)).toEqual(['fattura.pdf', 'note.txt'])
    expect(await ignorati(archivio)).toBe(4)
  })

  it('i file ignorati non contano fra le 500 fatture e non si decomprimono', async () => {
    const pieno = Buffer.alloc(6 * MB)
    const archivio = await zip([
      ...Array.from({ length: LIMITI_ZIP.file }, (_, i): [string, string] => [`${i}.xml`, '<a/>']),
      ...Array.from({ length: LIMITI_ZIP.file }, (_, i): [string, string] => [
        `${i}.xml_metaDato.xml`,
        '<m/>',
      ]),
      // 20 da 6 MB supererebbero il limite di decompressione, se si aprissero.
      ...Array.from({ length: 20 }, (_, i): [string, Buffer] => [`${i}.pdf`, pieno]),
    ])
    expect(await voci(archivio)).toHaveLength(LIMITI_ZIP.file)
    expect(await ignorati(archivio)).toBe(LIMITI_ZIP.file + 20)
  })

  it('tiene il tetto alle voci anche se sono tutte ignorate', async () => {
    const archivio = await zip(
      Array.from({ length: 3001 }, (_, i): [string, string] => [`${i}.txt`, 'x'])
    )
    expect(await leggiZip(archivio)).toEqual({
      ok: false,
      motivo: 'zip con troppi elementi (più di 3000 fra file e cartelle)',
    })
  })

  it('accetta lo scarico massivo di 500 fatture coi metadati, ricompresso su macOS', async () => {
    const archivio = await zip(
      Array.from({ length: LIMITI_ZIP.file }, (_, i) => [
        `scarico/${i}.xml`,
        `scarico/${i}.xml_metaDato.xml`,
      ])
        .flat()
        .flatMap((nome): [string, string][] => [
          [nome, '<a/>'],
          [`__MACOSX/${nome.replace('/', '/._')}`, 'metadati'],
        ])
    )
    expect(await voci(archivio)).toHaveLength(LIMITI_ZIP.file)
    // Un `__MACOSX` per ogni file e i metadati dell'Agenzia delle Entrate.
    expect(await ignorati(archivio)).toBe(3 * LIMITI_ZIP.file)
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
    for (let i = 0; i < 3001; i++) archivio.folder(`c${i}`)
    expect(await leggiZip(await archivio.generateAsync({ type: 'nodebuffer' }))).toEqual({
      ok: false,
      motivo: 'zip con troppi elementi (più di 3000 fra file e cartelle)',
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

  const CENTRALE = Buffer.from([0x50, 0x4b, 0x01, 0x02])
  const DOPPIONI = { ok: false, motivo: 'zip con più file dallo stesso nome' }
  const ZIP64 = {
    ok: false,
    motivo: 'zip in formato ZIP64, non ammesso: ricrealo come zip normale o carica i file',
  }
  const NON_LEGGIBILE = { ok: false, motivo: 'zip non leggibile' }
  const tre: [string, string][] = [
    ['a.xml', '<a/>'],
    ['b.xml', '<b/>'],
    ['c.xml', '<c/>'],
  ]

  it('rifiuta due voci con lo stesso nome', async () => {
    const archivio = await zip(tre.slice(0, 2))
    // JSZip non sa scrivere doppioni: si rinomina `b.xml` nei due punti in cui compare.
    for (let i = archivio.indexOf('b.xml'); i !== -1; i = archivio.indexOf('b.xml')) {
      archivio.write('a.xml', i)
    }
    expect(await leggiZip(archivio)).toEqual(DOPPIONI)
  })

  it('rifiuta nomi diversi che JSZip riduce allo stesso', async () => {
    const archivio = await zip([
      ['a.xml', '<a/>'],
      ['../a.xml', '<b/>'],
      ['c/../a.xml', '<c/>'],
    ])
    expect(await leggiZip(archivio)).toEqual(DOPPIONI)
  })

  it('rifiuta una directory centrale con una firma alterata', async () => {
    const archivio = await zip(tre)
    const seconda = archivio.indexOf(CENTRALE, archivio.indexOf(CENTRALE) + 4)
    archivio[seconda + 3] = 0x09
    expect(await leggiZip(archivio)).toEqual(NON_LEGGIBILE)
  })

  it.each([
    ['un numero di voci diverso da quello scritto', 2, NON_LEGGIBILE],
    ['i campi che rimandano a ZIP64', 0xffff, ZIP64],
  ])('rifiuta una fine di directory con %s', async (_caso, valore, atteso) => {
    const archivio = await zip(tre)
    const fine = archivio.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    archivio.writeUInt16LE(valore, fine + 10)
    expect(await leggiZip(archivio)).toEqual(atteso)
  })

  it('riconosce uno ZIP64 anche se la fine di directory riporta i valori veri', async () => {
    const archivio = await zip(tre)
    const fine = archivio.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    // Fine ZIP64 (56 byte) e il suo rimando (20 byte), fra la directory e la sua fine.
    const zip64 = Buffer.alloc(76)
    zip64.write('PK\x06\x06', 0, 'latin1')
    zip64.write('PK\x06\x07', 56, 'latin1')
    const contenuto = Buffer.concat([archivio.subarray(0, fine), zip64, archivio.subarray(fine)])
    expect(await leggiZip(contenuto)).toEqual(ZIP64)
  })

  it('legge uno zip con cartelle e commento finale', async () => {
    const archivio = new JSZip()
    archivio.folder('cartella')?.file('a.xml', '<a/>')
    archivio.file('b.xml', '<b/>')
    const contenuto = await archivio.generateAsync({ type: 'nodebuffer', comment: 'fatture' })
    expect(await voci(contenuto)).toEqual([letta('a.xml', '<a/>'), letta('b.xml', '<b/>')])
  })

  it('non conta le voci di uno zip annidato e non compresso', async () => {
    const interno = await zip(tre)
    const esterno = new JSZip()
    esterno.file('interno.zip', interno)
    esterno.file('a.xml', '<a/>')
    const contenuto = await esterno.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
    expect(await voci(contenuto)).toEqual([
      saltata('interno.zip', 'zip annidato non ammesso'),
      letta('a.xml', '<a/>'),
    ])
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

  it.each(['STORE', 'DEFLATE'] as const)(
    'salta una voce %s il cui contenuto non torna col CRC, e legge le altre',
    async compressione => {
      const archivio = new JSZip()
      archivio.file('a.xml', '<importo>100.00</importo>')
      archivio.file('b.xml', '<b/>')
      archivio.file('vuoto.xml', '')
      const contenuto = await archivio.generateAsync({
        type: 'nodebuffer',
        compression: compressione,
      })
      if (compressione === 'STORE') {
        contenuto.write('9', contenuto.indexOf('100.00'))
      } else {
        const centrale = contenuto.indexOf(CENTRALE)
        contenuto.writeUInt32LE((contenuto.readUInt32LE(centrale + 16) ^ 1) >>> 0, centrale + 16)
      }
      expect(await voci(contenuto)).toEqual([
        saltata('a.xml', 'file danneggiato nello zip'),
        letta('b.xml', '<b/>'),
        letta('vuoto.xml', ''),
      ])
    }
  )
})
