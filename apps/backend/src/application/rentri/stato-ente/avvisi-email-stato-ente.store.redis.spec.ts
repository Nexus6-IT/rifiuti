import Redis from 'ioredis'
import {
  AvvisiEmailStoreRedis,
  chiaveAvvisoTransizione,
  chiavePromemoriaContinuita,
  SCADENZA_CHIAVE_AVVISO_EMAIL_SECONDI,
} from './avvisi-email-stato-ente.store'

/** Chiave «una email per azienda e chiave» su un Redis reale (npm run test:redis). Porta di prova: 56652. */
const REDIS_HOST = process.env.AVVISI_EMAIL_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.AVVISI_EMAIL_TEST_REDIS_PORT ?? 56652)

describe('AvvisiEmailStoreRedis su Redis reale', () => {
  let redis: Redis
  let store: AvvisiEmailStoreRedis
  const TENANT = `t-avvisi-${process.pid}`
  const chiavi = [
    chiaveAvvisoTransizione(TENANT, 'ev1'),
    chiaveAvvisoTransizione(`${TENANT}-altra`, 'ev1'),
    chiavePromemoriaContinuita(TENANT, 'p1'),
    chiavePromemoriaContinuita(TENANT, 'p2'),
  ]

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
    store = new AvvisiEmailStoreRedis(() => redis)
  })
  afterAll(async () => {
    await redis.del(...chiavi)
    await redis.quit()
  })

  it('formato delle chiavi', () => {
    expect(chiaveAvvisoTransizione('T', 'E')).toBe('rentri:ente-email:T:E')
    expect(chiavePromemoriaContinuita('T', 'P')).toBe('rentri:continuita-email:T:P')
  })

  it('acquisizioni concorrenti della stessa chiave: ne vince una sola; la chiave scade entro 36 ore', async () => {
    const esiti = await Promise.all([
      store.acquisisci(chiavi[0]),
      store.acquisisci(chiavi[0]),
      store.acquisisci(chiavi[0]),
    ])
    expect(esiti.filter(Boolean)).toHaveLength(1)
    const ttl = await redis.ttl(chiavi[0])
    expect(ttl).toBeGreaterThan(35 * 3600)
    expect(ttl).toBeLessThanOrEqual(SCADENZA_CHIAVE_AVVISO_EMAIL_SECONDI)
  })

  it('scadenza personalizzata: il promemoria dura 24 ore', async () => {
    expect(await store.acquisisci(chiavi[3], 24 * 3600)).toBe(true)
    const ttl = await redis.ttl(chiavi[3])
    expect(ttl).toBeGreaterThan(23 * 3600)
    expect(ttl).toBeLessThanOrEqual(24 * 3600)
    await store.rilascia(chiavi[3])
  })

  it('un altra azienda e un altro giorno sono chiavi diverse; dopo il rilascio si puo riprendere', async () => {
    expect(await store.acquisisci(chiavi[1])).toBe(true)
    expect(await store.acquisisci(chiavi[2])).toBe(true)
    expect(await store.acquisisci(chiavi[3])).toBe(true)
    await store.rilascia(chiavi[0])
    expect(await store.acquisisci(chiavi[0])).toBe(true)
  })

  it('Redis irraggiungibile: acquisisci lancia (non si invia), rilascia no', async () => {
    const guasto = new Redis({
      host: '127.0.0.1',
      port: 1,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      lazyConnect: true,
    })
    guasto.on('error', () => undefined)
    const s = new AvvisiEmailStoreRedis(() => guasto, { warn: jest.fn() })
    await expect(s.acquisisci('x')).rejects.toBeDefined()
    await expect(s.rilascia('x')).resolves.toBeUndefined()
    guasto.disconnect()
  })
})
