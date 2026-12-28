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

  it('copre almeno il 99% dei comuni', () => {
    expect(codici.length / codiciComuni.length).toBeGreaterThanOrEqual(0.99)
  })
})
