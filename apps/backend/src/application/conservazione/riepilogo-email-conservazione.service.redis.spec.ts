import Redis from 'ioredis'
import {
  chiaveRiepilogoConservazione,
  RiepilogoGiornalieroStoreRedis,
  SCADENZA_CHIAVE_RIEPILOGO_SECONDI,
} from './riepilogo-email-conservazione.service'

/** Chiave «una email per azienda e giorno» su un Redis reale (npm run test:redis). Porta di prova: 56651. */
const REDIS_HOST = process.env.RIEPILOGO_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.RIEPILOGO_TEST_REDIS_PORT ?? 56651)

describe('RiepilogoGiornalieroStoreRedis su Redis reale', () => {
  let redis: Redis
  let store: RiepilogoGiornalieroStoreRedis
  const TENANT = `t-riepilogo-${process.pid}`
  const GIORNO = '2026-12-08'

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
    store = new RiepilogoGiornalieroStoreRedis(() => redis)
  })
  afterAll(async () => {
    await redis.del(
      chiaveRiepilogoConservazione(TENANT, GIORNO),
      chiaveRiepilogoConservazione(TENANT, '2026-12-09')
    )
    await redis.quit()
  })

  it('due acquisizioni concorrenti dello stesso giorno: ne vince una sola; la chiave scade entro 36 ore', async () => {
    const esiti = await Promise.all([
      store.acquisisci(TENANT, GIORNO),
      store.acquisisci(TENANT, GIORNO),
      store.acquisisci(TENANT, GIORNO),
    ])
    expect(esiti.filter(Boolean)).toHaveLength(1)
    const ttl = await redis.ttl(chiaveRiepilogoConservazione(TENANT, GIORNO))
    expect(ttl).toBeGreaterThan(35 * 3600)
    expect(ttl).toBeLessThanOrEqual(SCADENZA_CHIAVE_RIEPILOGO_SECONDI)
  })

  it('un altro giorno e un altra azienda sono chiavi diverse; dopo il rilascio si puo riprendere', async () => {
    expect(await store.acquisisci(TENANT, '2026-12-09')).toBe(true)
    expect(await store.acquisisci(`${TENANT}-altra`, GIORNO)).toBe(true)
    await redis.del(chiaveRiepilogoConservazione(`${TENANT}-altra`, GIORNO))
    await store.rilascia(TENANT, GIORNO)
    expect(await store.acquisisci(TENANT, GIORNO)).toBe(true)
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
    const s = new RiepilogoGiornalieroStoreRedis(() => guasto)
    await expect(s.acquisisci(TENANT, GIORNO)).rejects.toBeDefined()
    await expect(s.rilascia(TENANT, GIORNO)).resolves.toBeUndefined()
    guasto.disconnect()
  })
})
