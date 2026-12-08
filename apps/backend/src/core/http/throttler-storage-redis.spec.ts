import {
  ThrottlerStorageMemoria,
  ThrottlerStorageRedis,
  prefissoLimitatore,
} from './throttler-storage-redis'

const logger = () => ({ warn: jest.fn(), log: jest.fn() })

describe('ThrottlerStorageMemoria (ripiego)', () => {
  let ora: number
  const adesso = () => ora
  beforeEach(() => {
    ora = 1_000_000
  })

  it('conta le richieste nella finestra e blocca oltre il limite', async () => {
    const s = new ThrottlerStorageMemoria(adesso)
    expect((await s.increment('k', 1000, 2, 5000, 'short')).totalHits).toBe(1)
    expect((await s.increment('k', 1000, 2, 5000, 'short')).totalHits).toBe(2)
    const terza = await s.increment('k', 1000, 2, 5000, 'short')
    expect(terza.isBlocked).toBe(true)
    expect(terza.timeToBlockExpire).toBe(5)
    // Dentro il blocco resta bloccato.
    ora += 4000
    expect((await s.increment('k', 1000, 2, 5000, 'short')).isBlocked).toBe(true)
    // Scaduto il blocco il contatore riparte da zero.
    ora += 1500
    const dopo = await s.increment('k', 1000, 2, 5000, 'short')
    expect(dopo.isBlocked).toBe(false)
    expect(dopo.totalHits).toBe(1)
  })

  it('la finestra scade: il contatore riparte', async () => {
    const s = new ThrottlerStorageMemoria(adesso)
    await s.increment('k', 1000, 5, 1000, 'short')
    ora += 1001
    expect((await s.increment('k', 1000, 5, 1000, 'short')).totalHits).toBe(1)
  })

  it('le chiavi scadute vengono eliminate (nessuna crescita illimitata)', async () => {
    const s = new ThrottlerStorageMemoria(adesso)
    for (let i = 0; i < 500; i++) await s.increment(`k${i}`, 1000, 5, 1000, 'short')
    expect(s.dimensione).toBe(500)
    ora += 120_000
    await s.increment('nuova', 1000, 5, 1000, 'short')
    expect(s.dimensione).toBe(1)
  })
})

/** Redis finto: `eval` risponde con un esito programmato o fallisce. */
function redisFinto() {
  const eval_ = jest.fn()
  return { cliente: { eval: eval_ }, eval_ }
}

describe('ThrottlerStorageRedis', () => {
  it('traduce la risposta dello script nel record del throttler (secondi, blocco)', async () => {
    const { cliente, eval_ } = redisFinto()
    eval_.mockResolvedValueOnce([3, 4500, 0, 0]).mockResolvedValueOnce([11, 800, 1, 59_200])
    const s = new ThrottlerStorageRedis(() => cliente, logger())
    expect(await s.increment('abc', 1000, 10, 60_000, 'short')).toEqual({
      totalHits: 3,
      timeToExpire: 5,
      isBlocked: false,
      timeToBlockExpire: 0,
    })
    expect(await s.increment('abc', 1000, 10, 60_000, 'short')).toEqual({
      totalHits: 11,
      timeToExpire: 1,
      isBlocked: true,
      timeToBlockExpire: 60,
    })
    // Le chiavi condividono l'hash tag: stesso slot in un cluster. TTL, limite e blocco passano come argomenti.
    const [, nChiavi, k1, k2, ...argomenti] = eval_.mock.calls[0]
    expect(nChiavi).toBe(2)
    expect(k1).toBe('limitatore:{abc}:hit')
    expect(k2).toBe('limitatore:{abc}:blocco')
    expect(argomenti.map(Number)).toEqual([1000, 10, 60_000])
  })

  it('Redis giu: ripiega sulla memoria, non lancia, logga UNA volta', async () => {
    const { cliente, eval_ } = redisFinto()
    eval_.mockRejectedValue(new Error('ECONNREFUSED'))
    const log = logger()
    const s = new ThrottlerStorageRedis(() => cliente, log)
    const r1 = await s.increment('k', 1000, 2, 5000, 'short')
    const r2 = await s.increment('k', 1000, 2, 5000, 'short')
    const r3 = await s.increment('k', 1000, 2, 5000, 'short')
    expect([r1.totalHits, r2.totalHits]).toEqual([1, 2])
    // Il limite NON cade a «nessun limite»: la terza e' bloccata anche senza Redis.
    expect(r3.isBlocked).toBe(true)
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('dopo un errore non martella Redis: aspetta la pausa e poi riprova', async () => {
    let ora = 0
    const { cliente, eval_ } = redisFinto()
    eval_.mockRejectedValueOnce(new Error('giu')).mockResolvedValue([1, 1000, 0, 0])
    const log = logger()
    const s = new ThrottlerStorageRedis(() => cliente, log, {
      riprovaDopoMs: 5000,
      adesso: () => ora,
    })
    await s.increment('k', 1000, 5, 1000, 'short')
    await s.increment('k', 1000, 5, 1000, 'short')
    expect(eval_).toHaveBeenCalledTimes(1) // nella pausa non chiama Redis
    ora += 5001
    await s.increment('k', 1000, 5, 1000, 'short')
    expect(eval_).toHaveBeenCalledTimes(2)
    expect(log.log).toHaveBeenCalledTimes(1) // ripristino segnalato una volta
  })

  it('se anche il cliente non si crea (eccezione sincrona) ripiega', async () => {
    const s = new ThrottlerStorageRedis(() => {
      throw new Error('config')
    }, logger())
    expect((await s.increment('k', 1000, 5, 1000, 'short')).totalHits).toBe(1)
  })

  it('una risposta malformata di Redis ripiega invece di rispondere 500', async () => {
    const { cliente, eval_ } = redisFinto()
    eval_.mockResolvedValue('boh')
    const s = new ThrottlerStorageRedis(() => cliente, logger())
    expect((await s.increment('k', 1000, 5, 1000, 'short')).totalHits).toBe(1)
  })
})

describe('prefissoLimitatore (namespace delle chiavi Redis)', () => {
  const config = (env: Record<string, string>) => ({ get: (k: string) => env[k] })

  it('in produzione le chiavi non cambiano', () => {
    expect(prefissoLimitatore(config({ NODE_ENV: 'production' }))).toBe('limitatore')
  })

  it("fuori produzione porta l'ambiente, cosi' un Redis locale non mescola i contatori di ambienti diversi", () => {
    expect(prefissoLimitatore(config({ NODE_ENV: 'development' }))).toBe('limitatore:development')
    expect(prefissoLimitatore(config({}))).toBe('limitatore:development')
  })

  it('THROTTLER_REDIS_PREFIX ha la precedenza ovunque', () => {
    expect(
      prefissoLimitatore(config({ NODE_ENV: 'production', THROTTLER_REDIS_PREFIX: 'e2e-7' }))
    ).toBe('limitatore:e2e-7')
  })

  it('il prefisso entra nelle chiavi', async () => {
    const { cliente, eval_ } = redisFinto()
    eval_.mockResolvedValue([1, 1000, 0, 0])
    const s = new ThrottlerStorageRedis(() => cliente, logger(), { prefisso: 'limitatore:e2e' })
    await s.increment('abc', 1000, 5, 1000, 'short')
    expect(eval_.mock.calls[0][2]).toBe('limitatore:e2e:{abc}:hit')
    expect(eval_.mock.calls[0][3]).toBe('limitatore:e2e:{abc}:blocco')
  })
})
