import { LimitatoreUnSecondo } from './limitatore-un-secondo'

describe('LimitatoreUnSecondo', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('tre chiamate subito partono a 0, 1000 e 2000 ms', async () => {
    const limitatore = new LimitatoreUnSecondo()
    const inizio = Date.now()
    const partenze: number[] = []
    const tutte = Promise.all(
      [1, 2, 3].map(n =>
        limitatore.esegui(async () => {
          partenze.push(Date.now() - inizio)
          return n
        })
      )
    )
    await jest.advanceTimersByTimeAsync(999)
    expect(partenze).toEqual([0])
    await jest.advanceTimersByTimeAsync(2000)
    expect(partenze).toEqual([0, 1000, 2000])
    await expect(tutte).resolves.toEqual([1, 2, 3])
  })

  it('una chiamata fallita non ferma la coda e conta comunque per la distanza', async () => {
    const limitatore = new LimitatoreUnSecondo()
    const inizio = Date.now()
    const fallita = limitatore.esegui(async () => {
      throw new Error('rete')
    })
    const esito = expect(fallita).rejects.toThrow('rete')
    const dopo = limitatore.esegui(async () => Date.now() - inizio)
    await jest.advanceTimersByTimeAsync(1000)
    await esito
    await expect(dopo).resolves.toBe(1000)
  })

  it('dopo una pausa la chiamata parte subito', async () => {
    const limitatore = new LimitatoreUnSecondo()
    await limitatore.esegui(async () => undefined)
    await jest.advanceTimersByTimeAsync(5000)
    const inizio = Date.now()
    await expect(limitatore.esegui(async () => Date.now() - inizio)).resolves.toBe(0)
  })
})
