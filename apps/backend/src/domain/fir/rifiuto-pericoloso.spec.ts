import { rifiutoPericoloso } from './rifiuto-pericoloso'

describe('rifiutoPericoloso', () => {
  it('riconosce l’asterisco del codice EER, anche nel formato con spazi', () => {
    expect(rifiutoPericoloso({ cerCode: '150110*' })).toBe(true)
    expect(rifiutoPericoloso({ cerCode: '15 01 10*' })).toBe(true)
    expect(rifiutoPericoloso({ cerCode: '15 01 10* ' })).toBe(true)
  })

  it('riconosce le caratteristiche di pericolo HP anche su un codice senza asterisco', () => {
    expect(rifiutoPericoloso({ cerCode: '150106', caratteristichePericolo: 'HP4,HP14' })).toBe(true)
    expect(rifiutoPericoloso({ cerCode: '150106', caratteristichePericolo: 'HP4' })).toBe(true)
  })

  it('un rifiuto non pericoloso resta tale, anche con HP vuote o spazi', () => {
    expect(rifiutoPericoloso({ cerCode: '150106' })).toBe(false)
    expect(rifiutoPericoloso({ cerCode: '150106', caratteristichePericolo: '' })).toBe(false)
    expect(rifiutoPericoloso({ cerCode: '150106', caratteristichePericolo: ' , ' })).toBe(false)
    expect(rifiutoPericoloso({ cerCode: '150106', caratteristichePericolo: null })).toBe(false)
  })
})
