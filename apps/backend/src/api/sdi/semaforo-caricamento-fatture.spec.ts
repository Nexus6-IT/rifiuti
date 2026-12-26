/** Il posto unico del caricamento delle fatture ricevute: ordine, attesa, tetto e abbandono. */
import { SemaforoCaricamentoFatture } from './fatture-ricevute-upload'

describe('SemaforoCaricamentoFatture', () => {
  let semaforo: SemaforoCaricamentoFatture

  beforeEach(() => {
    jest.useFakeTimers()
    semaforo = new SemaforoCaricamentoFatture()
  })
  afterEach(() => jest.useRealTimers())

  it('20 in attesa, il successivo è respinto subito senza timer', async () => {
    const libera = (await semaforo.acquisisci())!
    const attese = Array.from({ length: 20 }, () => semaforo.acquisisci())
    expect(semaforo.inAttesa).toBe(20)

    await expect(semaforo.acquisisci()).resolves.toBeNull()
    expect(semaforo.inAttesa).toBe(20)
    expect(jest.getTimerCount()).toBe(20)

    libera()
    await expect(attese[0]).resolves.toEqual(expect.any(Function))
    expect(semaforo.inAttesa).toBe(19)
    jest.advanceTimersByTime(semaforo.attesaMassimaMs)
    await expect(Promise.all(attese.slice(1))).resolves.toEqual(Array(19).fill(null))
  })

  it('chi abbandona esce subito dalla coda, e il posto va al successivo', async () => {
    const libera = (await semaforo.acquisisci())!
    const abbandono = new AbortController()
    const primo = semaforo.acquisisci(abbandono.signal)
    const secondo = semaforo.acquisisci()

    abbandono.abort()
    expect(semaforo.inAttesa).toBe(1)
    await expect(primo).resolves.toBeNull()
    expect(jest.getTimerCount()).toBe(1)

    libera()
    await expect(secondo).resolves.toEqual(expect.any(Function))
    expect(jest.getTimerCount()).toBe(0)
  })

  it('già abbandonato prima di chiedere: non prende il posto', async () => {
    const abbandono = new AbortController()
    abbandono.abort()
    await expect(semaforo.acquisisci(abbandono.signal)).resolves.toBeNull()
    await expect(semaforo.acquisisci()).resolves.toEqual(expect.any(Function))
  })
})
