import { readFileSync } from 'fs'
import { join } from 'path'
import { parseCsv } from './csv.util'

const [intestazione, ...comuni] = parseCsv(
  readFileSync(join(__dirname, '../../../prisma/reference-data/comuni.csv'), 'utf8'),
  ';'
)
const perCodice = new Map(comuni.map(r => [r[0], r]))
const attuali = comuni.filter(r => !r[5])

// Fusioni e incorporazioni fino al 21/02/2026. I codici della Sardegna cambiati nel 2026 non sono
// ancora recepiti. Fonti in prisma/reference-data/LICENZE.md.
const SOSTITUZIONI: Record<string, string> = {
  '005079': '005122',
  '005110': '005122',
  '012009': '012144',
  '012018': '012144',
  '012095': '012144',
  '013199': '013256',
  '013228': '013256',
  '018002': '018026',
  '018082': '018094',
  '024027': '024129',
  '024044': '024128',
  '024071': '024129',
  '024103': '024128',
  '025002': '025075',
  '025070': '025075',
  '028022': '028108',
  '028098': '028108',
  '041032': '041044',
  '041033': '099030',
  '041060': '099031',
}

describe('comuni.csv', () => {
  it('ha la colonna sostituitoDa in fondo, su ogni riga', () => {
    expect(intestazione).toEqual([
      'code',
      'name',
      'provinciaSigla',
      'codiceCatastale',
      'cap',
      'sostituitoDa',
    ])
    expect(comuni.filter(r => r.length !== 6)).toEqual([])
    expect(perCodice.size).toBe(comuni.length)
  })

  it('ogni sostituitoDa esiste e non è a sua volta superato', () => {
    const sbagliati = comuni.filter(r => {
      if (!r[5]) return false
      const successore = perCodice.get(r[5])
      return !successore || !!successore[5]
    })
    expect(sbagliati).toEqual([])
  })

  it('nessuna coppia nome e provincia attuale è doppia', () => {
    const chiavi = attuali.map(r => `${r[1].toLowerCase()}|${r[2]}`)
    expect(chiavi.filter((k, i) => chiavi.indexOf(k) !== i)).toEqual([])
  })

  it('collega ogni codice superato al suo successore', () => {
    expect(Object.fromEntries(comuni.filter(r => r[5]).map(r => [r[0], r[5]]))).toEqual(
      SOSTITUZIONI
    )
  })

  // L'elenco ISTAT al 21/02/2026 ne ha altrettanti, ma con i codici nuovi per la Sardegna.
  it('i comuni attuali sono tanti quanti nell’elenco ISTAT', () => {
    expect(attuali).toHaveLength(7894)
  })

  it('ha i comuni nuovi con codice catastale e CAP', () => {
    const nuovi = ['005122', '012144', '013256', '024128', '024129', '025075', '028108', '081025']
    expect(nuovi.map(c => perCodice.get(c)?.slice(1))).toEqual([
      ['Moransengo-Tonengo', 'AT', 'M434', '14027', ''],
      ['Bardello con Malgesso e Bregano', 'VA', 'M433', '21009', ''],
      ['Uggiate con Ronago', 'CO', 'M435', '22029', ''],
      ['Sovizzo', 'VI', 'M436', '36049', ''],
      // Due CAP nello stesso comune (36020 e 36024): vuoto.
      ['Castegnero Nanto', 'VI', 'M439', '', ''],
      ['Setteville', 'BL', 'M437', '32038', ''],
      ["Santa Caterina d'Este", 'PD', 'M438', '35049', ''],
      ['Misiliscemi', 'TP', 'M432', '91031', ''],
    ])
  })
})
