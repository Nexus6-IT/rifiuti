import { readFileSync } from 'fs'
import { join } from 'path'
import { parseCsv } from './csv.util'

const leggi = (file: string) =>
  parseCsv(readFileSync(join(__dirname, '../../../prisma/reference-data', file), 'utf8'), ';')

describe('coordinate-comuni.csv', () => {
  const [intestazione, ...coordinate] = leggi('coordinate-comuni.csv')
  const codiciComuni = leggi('comuni.csv')
    .slice(1)
    .map(r => r[0])
  const codici = coordinate.map(r => r[0])

  it('ha l’intestazione attesa e coordinate con 6 decimali', () => {
    expect(intestazione).toEqual(['code', 'lat', 'lon'])
    const malformate = coordinate.filter(
      r => r.length !== 3 || !/^\d+\.\d{6}$/.test(r[1]) || !/^\d+\.\d{6}$/.test(r[2])
    )
    expect(malformate).toEqual([])
  })

  it('usa solo codici di comuni.csv, senza ripetizioni', () => {
    const noti = new Set(codiciComuni)
    expect(codici.filter(c => !noti.has(c))).toEqual([])
    expect(new Set(codici).size).toBe(codici.length)
  })

  it('sta dentro i limiti dell’Italia', () => {
    const fuori = coordinate.filter(
      ([, lat, lon]) => !(+lat >= 35.4 && +lat <= 47.1 && +lon >= 6.6 && +lon <= 18.6)
    )
    expect(fuori).toEqual([])
  })

  it('copre ogni comune di comuni.csv', () => {
    const coperti = new Set(codici)
    expect(codiciComuni.filter(c => !coperti.has(c))).toEqual([])
  })

  // Elenco ISTAT: Montecopiolo e Sassofeltrio sono in provincia di Rimini dal 17/06/2021. I codici
  // precedenti restano: ci sono sedi, zone e anagrafiche che li usano.
  it('ha i comuni passati a Rimini con il codice di oggi, senza togliere quello precedente', () => {
    const comuni = new Map(leggi('comuni.csv').map(r => [r[0], [r[1], r[2]]]))
    expect(comuni.get('099030')).toEqual(['Montecopiolo', 'RN'])
    expect(comuni.get('099031')).toEqual(['Sassofeltrio', 'RN'])
    expect(comuni.get('041033')).toEqual(['Montecopiolo', 'PU'])
    expect(comuni.get('041060')).toEqual(['Sassofeltrio', 'PU'])
  })

  // Dal 06/12/2021 i due comuni hanno un CAP della provincia di Rimini: lo usano i tracciati.
  it('i codici di Rimini hanno il CAP di oggi, quelli precedenti restano com’erano', () => {
    const cap = new Map(leggi('comuni.csv').map(r => [r[0], r[4]]))
    expect(['099030', '099031', '041033', '041060'].map(c => cap.get(c))).toEqual([
      '47868',
      '47869',
      '61014',
      '61013',
    ])
  })
})
