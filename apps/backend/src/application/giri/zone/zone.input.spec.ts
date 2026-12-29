import { giorniInMaschera, mascheraInGiorni, normalizzaZona } from './zone.input'

const base = {
  nome: '  Nord  ',
  giorni: [5, 1, 3, 1],
  codiciIstat: ['058091', '058091'],
  automezziIds: ['a', 'a'],
}

describe('normalizzaZona', () => {
  it('toglie spazi e doppioni e traduce i giorni in maschera', () => {
    expect(normalizzaZona(base)).toEqual({
      ok: true,
      valori: {
        nome: 'Nord',
        giorniSettimana: 21,
        codiciIstat: ['058091'],
        automezziIds: ['a'],
      },
    })
  })

  it.each(['', '   '])('nome vuoto (%p)', nome => {
    expect(normalizzaZona({ ...base, nome })).toEqual({
      ok: false,
      messaggi: ['Indica il nome della zona.'],
    })
  })

  it('nome di al massimo 100 caratteri', () => {
    expect(normalizzaZona({ ...base, nome: 'x'.repeat(100) }).ok).toBe(true)
    expect(normalizzaZona({ ...base, nome: 'x'.repeat(101) }).ok).toBe(false)
  })

  it.each([[[]], [[0]], [[8]], [[1.5]]])('giorni non validi %p', giorni => {
    expect(normalizzaZona({ ...base, giorni }).ok).toBe(false)
  })
})

describe('maschera dei giorni', () => {
  it('bit 0 = lunedì, bit 6 = domenica', () => {
    expect(giorniInMaschera([1, 3, 5])).toBe(21)
    expect(mascheraInGiorni(21)).toEqual([1, 3, 5])
    expect(giorniInMaschera([7])).toBe(64)
    expect(mascheraInGiorni(127)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
})
