import { distanzeInLineaDAria } from './distanze'

const roma = { lat: 41.9028, lon: 12.4964 }
const milano = { lat: 45.4642, lon: 9.19 }

describe('distanzeInLineaDAria', () => {
  it('Roma - Milano: 477 km, con un km di tolleranza', () => {
    const km = distanzeInLineaDAria.km(roma, milano)
    expect(km).toBeGreaterThan(476)
    expect(km).toBeLessThan(478)
  })

  it('è simmetrica', () => {
    expect(distanzeInLineaDAria.km(roma, milano)).toBe(distanzeInLineaDAria.km(milano, roma))
  })

  it('un punto dista zero da sé stesso', () => {
    expect(distanzeInLineaDAria.km(roma, roma)).toBe(0)
  })

  it('punti agli antipodi: mezza circonferenza, mai NaN', () => {
    const km = distanzeInLineaDAria.km({ lat: 41.9, lon: 12.5 }, { lat: -41.9, lon: -167.5 })
    expect(km).toBeCloseTo(Math.PI * 6371.0088, 3)
  })
})
