import { normalizzaComune } from './comune-normalizzato'

describe('normalizzaComune', () => {
  it.each([
    ['Sant’Agata  di Puglia', "SANT'AGATA DI PUGLIA"],
    ['Sant`Agata di Puglia', " Sant'Agata di Puglia "],
    ["Citta' di Castello", 'Città di Castello'],
    ['Reggio nell’Emilia', "REGGIO NELL'EMILIA"],
    ['Presicce-Acquarica', 'Presicce - Acquarica'],
    ['Citt\u0061\u0300 di Castello', 'Citt\u00e0 di Castello'],
  ])('«%s» e «%s» sono lo stesso comune', (a, b) => {
    expect(normalizzaComune(a)).toBe(normalizzaComune(b))
  })

  it('forma esatta: minuscole, senza accenti ne apostrofi, trattini come spazi', () => {
    expect(normalizzaComune("  SANT'Agàta-di   Puglia ")).toBe('santagata di puglia')
  })

  it('comuni diversi restano diversi', () => {
    expect(normalizzaComune('San Severo')).not.toBe(normalizzaComune('San Severino'))
  })
})
