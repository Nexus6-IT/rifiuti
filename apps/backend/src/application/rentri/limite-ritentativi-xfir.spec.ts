import {
  LimiteRitentativiXfirInMemoria,
  LimiteRitentativiXfirRedis,
  chiaveRitentativoXfir,
} from './limite-ritentativi-xfir'

/** Redis finto: solo SET ... PX ... NX e DEL, con scadenza su orologio controllabile. */
class RedisFinto {
  readonly dati = new Map<string, number>()
  adesso = 1_000
  errore: Error | null = null
  async set(chiave: string, _v: string, _px: 'PX', ms: number, _nx: 'NX'): Promise<'OK' | null> {
    if (this.errore) throw this.errore
    const scade = this.dati.get(chiave)
    if (scade !== undefined && scade > this.adesso) return null
    this.dati.set(chiave, this.adesso + ms)
    return 'OK'
  }
  async del(chiave: string): Promise<number> {
    if (this.errore) throw this.errore
    return this.dati.delete(chiave) ? 1 : 0
  }
}

const logger: any = { setContext: jest.fn(), warn: jest.fn(), debug: jest.fn() }

describe('chiaveRitentativoXfir', () => {
  it('ha il formato rentri:xfir-ritentativo:{tenant}:{fir}', () => {
    expect(chiaveRitentativoXfir('t-1', 'fir-1')).toBe('rentri:xfir-ritentativo:t-1:fir-1')
  })
})

describe('LimiteRitentativiXfirRedis', () => {
  it('due istanze sullo stesso Redis non ritentano due volte nella pausa', async () => {
    const redis = new RedisFinto()
    const a = new LimiteRitentativiXfirRedis(async () => redis as any, logger)
    const b = new LimiteRitentativiXfirRedis(async () => redis as any, logger)
    expect(await a.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
    expect(await b.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(false)
    expect(await b.provaAcquisire('t-1', 'fir-2', 60_000)).toBe(true)
  })

  it('dopo un riavvio (nuova istanza) la pausa resta; dopo la pausa si riprova', async () => {
    const redis = new RedisFinto()
    await new LimiteRitentativiXfirRedis(async () => redis as any, logger).provaAcquisire(
      't-1',
      'fir-1',
      60_000
    )
    const riavviata = new LimiteRitentativiXfirRedis(async () => redis as any, logger)
    expect(await riavviata.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(false)
    redis.adesso += 61_000
    expect(await riavviata.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
  })

  it('rilascia cancella la voce', async () => {
    const redis = new RedisFinto()
    const l = new LimiteRitentativiXfirRedis(async () => redis as any, logger)
    await l.provaAcquisire('t-1', 'fir-1', 60_000)
    await l.rilascia('t-1', 'fir-1')
    expect(redis.dati.size).toBe(0)
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
  })

  it('con Redis giu si ripiega sulla mappa in memoria (e lo si logga)', async () => {
    const redis = new RedisFinto()
    redis.errore = new Error('ECONNREFUSED')
    const l = new LimiteRitentativiXfirRedis(async () => redis as any, logger)
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(false)
    await expect(l.rilascia('t-1', 'fir-1')).resolves.toBeUndefined()
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
    expect(logger.warn).toHaveBeenCalled()
  })

  it('con Redis giu l avviso non si ripete a ogni giro (al massimo uno al minuto)', async () => {
    const redis = new RedisFinto()
    redis.errore = new Error('ECONNREFUSED')
    const warn = jest.fn()
    const l = new LimiteRitentativiXfirRedis(async () => redis as any, { warn } as any)
    await l.provaAcquisire('t-1', 'a', 60_000)
    await l.rilascia('t-1', 'a')
    await l.provaAcquisire('t-1', 'b', 60_000)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('anche se non si riesce nemmeno a ottenere il client si ripiega', async () => {
    const l = new LimiteRitentativiXfirRedis(async () => {
      throw new Error('niente client')
    }, logger)
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(true)
    expect(await l.provaAcquisire('t-1', 'fir-1', 60_000)).toBe(false)
  })
})

describe('LimiteRitentativiXfirInMemoria', () => {
  it('la mappa non cresce: rilascia toglie la voce, le scadute si potano', async () => {
    jest.useFakeTimers()
    try {
      const l = new LimiteRitentativiXfirInMemoria()
      await l.provaAcquisire('t-1', 'a', 1_000)
      await l.provaAcquisire('t-1', 'b', 1_000)
      expect(l.dimensione).toBe(2)
      await l.rilascia('t-1', 'a')
      expect(l.dimensione).toBe(1)
      jest.advanceTimersByTime(2_000)
      await l.provaAcquisire('t-1', 'c', 1_000)
      expect(l.dimensione).toBe(1)
    } finally {
      jest.useRealTimers()
    }
  })
})
