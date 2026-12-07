import { BACKOFF_MINUTI, MAX_TENTATIVI, prossimoTentativo } from './backoff'

const MIN = 60_000

describe('prossimoTentativo', () => {
  it('backoff 1, 5, 15, 60, 240 minuti', () => {
    expect(BACKOFF_MINUTI).toEqual([1, 5, 15, 60, 240])
    expect([1, 2, 3, 4, 5].map(n => prossimoTentativo(n))).toEqual([
      { esaurito: false, ritardoMs: 1 * MIN },
      { esaurito: false, ritardoMs: 5 * MIN },
      { esaurito: false, ritardoMs: 15 * MIN },
      { esaurito: false, ritardoMs: 60 * MIN },
      { esaurito: false, ritardoMs: 240 * MIN },
    ])
  })

  it('massimo 5 tentativi: oltre si e esauriti', () => {
    expect(MAX_TENTATIVI).toBe(5)
    expect(prossimoTentativo(6)).toEqual({ esaurito: true })
    expect(prossimoTentativo(50)).toEqual({ esaurito: true })
  })

  it('ritentaDopoMs piu lungo vince, piu corto no', () => {
    expect(prossimoTentativo(1, 10 * MIN)).toEqual({ esaurito: false, ritardoMs: 10 * MIN })
    expect(prossimoTentativo(3, 2 * MIN)).toEqual({ esaurito: false, ritardoMs: 15 * MIN })
    expect(prossimoTentativo(2, 0)).toEqual({ esaurito: false, ritardoMs: 5 * MIN })
  })

  it.each([0, -1, 1.5, NaN])('rifiuta tentativi non validi (%s)', n => {
    expect(() => prossimoTentativo(n)).toThrow()
  })
})
