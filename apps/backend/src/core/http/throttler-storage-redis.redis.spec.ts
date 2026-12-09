import { Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import Redis from 'ioredis'
import { ThrottlerStorageRedis, creaThrottlerStorage } from './throttler-storage-redis'

/**
 * INTEGRAZIONE su un Redis reale per lo store del limitatore: lo script Lua, la scadenza delle chiavi e la
 * condivisione fra istanze non si provano con un cliente finto. Esclusa dalla suite unitaria; si lancia con
 * `npm run test:redis`. Stesse variabili della spec del rate limiter RENTRI (CI le esporta gia').
 */
const REDIS_HOST = process.env.RENTRI_RATELIMIT_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.RENTRI_RATELIMIT_TEST_REDIS_PORT ?? 16399)

const logger = { warn: jest.fn(), log: jest.fn() }
const pausa = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

describe('ThrottlerStorageRedis: Redis reale', () => {
  let redis: Redis
  let n = 0
  const chiave = () => `t-${process.pid}-${++n}`
  const istanza = () => new ThrottlerStorageRedis(() => redis, logger)

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
  })
  afterAll(async () => {
    await redis.quit()
  })
  beforeEach(() => {
    logger.warn.mockClear()
  })

  it('due istanze condividono i contatori', async () => {
    const k = chiave()
    const [a, b] = [istanza(), istanza()]
    expect((await a.increment(k, 60_000, 3, 60_000, 'short')).totalHits).toBe(1)
    expect((await b.increment(k, 60_000, 3, 60_000, 'short')).totalHits).toBe(2)
    expect((await a.increment(k, 60_000, 3, 60_000, 'short')).totalHits).toBe(3)
    const quarta = await b.increment(k, 60_000, 3, 60_000, 'short')
    expect(quarta.isBlocked).toBe(true)
    expect(quarta.timeToBlockExpire).toBeGreaterThan(0)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('in parallelo: con limite 5, esattamente 5 passano su 20 richieste', async () => {
    const k = chiave()
    const esiti = await Promise.all(
      Array.from({ length: 20 }, () => istanza().increment(k, 60_000, 5, 60_000, 'short'))
    )
    expect(esiti.filter(r => !r.isBlocked)).toHaveLength(5)
  })

  it('le chiavi hanno una scadenza e spariscono (nessuna chiave eterna)', async () => {
    const k = chiave()
    await istanza().increment(k, 400, 1, 400, 'short')
    await istanza().increment(k, 400, 1, 400, 'short') // supera il limite: crea anche il blocco
    const chiavi = [`limitatore:{${k}}:hit`, `limitatore:{${k}}:blocco`]
    const pttl = await redis.pttl(`limitatore:{${k}}:blocco`)
    expect(pttl).toBeGreaterThan(0)
    expect(pttl).toBeLessThanOrEqual(400)
    await pausa(600)
    expect(await redis.exists(...chiavi)).toBe(0)
  })

  it('la finestra scade: il contatore riparte', async () => {
    const k = chiave()
    const s = istanza()
    await s.increment(k, 300, 5, 300, 'short')
    expect((await s.increment(k, 300, 5, 300, 'short')).totalHits).toBe(2)
    await pausa(450)
    expect((await s.increment(k, 300, 5, 300, 'short')).totalHits).toBe(1)
  })

  it('dopo il blocco il contatore riparte da zero', async () => {
    const k = chiave()
    const s = istanza()
    await s.increment(k, 60_000, 1, 300, 'short')
    expect((await s.increment(k, 60_000, 1, 300, 'short')).isBlocked).toBe(true)
    expect((await s.increment(k, 60_000, 1, 300, 'short')).isBlocked).toBe(true)
    await pausa(450)
    const dopo = await s.increment(k, 60_000, 1, 300, 'short')
    expect(dopo.isBlocked).toBe(false)
    expect(dopo.totalHits).toBe(1)
  })

  it('Redis irraggiungibile: ripiega in memoria, il limite resta e non lancia', async () => {
    const morto = new Redis({
      host: REDIS_HOST,
      port: 56699,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
    })
    morto.on('error', () => undefined)
    const s = new ThrottlerStorageRedis(() => morto, logger)
    const k = chiave()
    await s.increment(k, 60_000, 1, 60_000, 'short')
    expect((await s.increment(k, 60_000, 1, 60_000, 'short')).isBlocked).toBe(true)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    morto.disconnect()
  })

  it("avvio: il PRIMO colpo usa gia' Redis (nessun ripiego, nessun warning spurio)", async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const prefisso = `e2e-${process.pid}-${Date.now()}`
    const config = new ConfigService({
      REDIS_HOST,
      REDIS_PORT: String(REDIS_PORT),
      THROTTLER_REDIS_PREFIX: prefisso,
    })
    const s = creaThrottlerStorage(config)
    try {
      const r = await s.increment('primo', 60_000, 5, 60_000, 'short')
      expect(r.totalHits).toBe(1)
      expect(await redis.exists(`limitatore:${prefisso}:{primo}:hit`)).toBe(1)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      await s.onApplicationShutdown()
      await redis.del(`limitatore:${prefisso}:{primo}:hit`)
    }
  })
})
