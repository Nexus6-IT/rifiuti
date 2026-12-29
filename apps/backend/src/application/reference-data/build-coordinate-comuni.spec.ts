/** Regole dello script una tantum che genera `coordinate-comuni.csv`. Nessuna chiamata di rete. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { perCodiceStorico } = require('../../../prisma/build-coordinate-comuni.js')

const riga = (item: string, sigla?: string, nome = 'Borgo', punto = 'Point(9.1 40.1)') => ({
  item: { value: `http://www.wikidata.org/entity/${item}` },
  istat: { value: '104001' },
  coord: { value: punto },
  nome: { value: nome },
  ...(sigla && { sigla: { value: sigla } }),
})
const comuni = [['104001', 'Borgo', 'SS']]
const scelti = (righe: object[]) =>
  [...perCodiceStorico(righe, comuni)].map(([codice, p]) => [codice, p.item])

describe('build-coordinate-comuni: codici storici', () => {
  it('nome e provincia uguali: accettato, anche se il comune ha avuto altre province', () => {
    expect(scelti([riga('Q5', 'OT'), riga('Q5', 'SS')])).toEqual([['104001', 5]])
  })

  it('stesso nome ma altra provincia, o provincia ignota: scartato', () => {
    expect(scelti([riga('Q5', 'NU')])).toEqual([])
    expect(scelti([riga('Q5')])).toEqual([])
  })

  it('l’omonimo di un’altra provincia non rende ambiguo quello giusto', () => {
    expect(scelti([riga('Q4', 'NU', 'Borgo', 'Point(8 45)'), riga('Q5', 'SS')])).toEqual([
      ['104001', 5],
    ])
  })
})
