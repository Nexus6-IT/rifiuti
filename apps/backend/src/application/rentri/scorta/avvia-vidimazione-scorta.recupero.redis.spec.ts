import Redis from 'ioredis'
import {
  StoreRecuperoVidimazioneRedis,
  TTL_MARCATORE_RECUPERO_S,
  chiaveRecuperoVidimazione,
} from './avvia-vidimazione-scorta.recupero'

/**
 * Marcatore «recupero da fare» della vidimazione su un Redis reale (npm run test:redis). Avvio:
 *   docker run -d --rm --name redis-recupero-test -p 56577:6379 redis:7-alpine
 */
const REDIS_HOST = process.env.RENTRI_RECUPERO_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.RENTRI_RECUPERO_TEST_REDIS_PORT ?? 56577)

describe('StoreRecuperoVidimazioneRedis su Redis reale', () => {
  let redis: Redis
  let store: StoreRecuperoVidimazioneRedis
  const TENANT = `t-recupero-${process.pid}`

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
    store = new StoreRecuperoVidimazioneRedis(() => redis)
  })

  afterAll(async () => {
    await redis.del(chiaveRecuperoVidimazione(TENANT, 'BLK-A'))
    await redis.quit()
  })

  it('salva, rilegge e rimuove il marcatore; il TTL e di almeno 24 ore', async () => {
    const m = {
      inizioLotto: 1_700_000_000_000,
      massimoPrima: 4,
      rimanenti: 2,
      creatoIl: 1_700_000_000_500,
    }
    expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
    await store.aggiungi(TENANT, 'BLK-A', m)
    expect(await store.leggi(TENANT, 'BLK-A')).toEqual(m)
    const ttl = await redis.ttl(chiaveRecuperoVidimazione(TENANT, 'BLK-A'))
    expect(ttl).toBeGreaterThan(24 * 3600)
    expect(ttl).toBeLessThanOrEqual(TTL_MARCATORE_RECUPERO_S)
    await store.rimuovi(TENANT, 'BLK-A')
    expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
  })

  it('massimoPrima null (blocco senza numeri locali) sopravvive al giro', async () => {
    const m = { inizioLotto: 1, massimoPrima: null, rimanenti: 1, creatoIl: 2 }
    await store.aggiungi(TENANT, 'BLK-A', m)
    expect(await store.leggi(TENANT, 'BLK-A')).toEqual(m)
    await store.rimuovi(TENANT, 'BLK-A')
  })

  it('un valore corrotto non e un marcatore', async () => {
    await redis.set(chiaveRecuperoVidimazione(TENANT, 'BLK-A'), JSON.stringify({ a: 1 }), 'EX', 30)
    expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
    await store.rimuovi(TENANT, 'BLK-A')
  })

  it('con Redis irraggiungibile le operazioni lanciano (chi chiama ripiega)', async () => {
    const rotto = new Redis({
      host: '127.0.0.1',
      port: 1,
      maxRetriesPerRequest: 0,
      lazyConnect: true,
      retryStrategy: () => null,
    })
    rotto.on('error', () => undefined)
    const s = new StoreRecuperoVidimazioneRedis(() => rotto)
    await expect(s.leggi(TENANT, 'BLK-A')).rejects.toBeDefined()
    await expect(
      s.aggiungi(TENANT, 'BLK-A', { inizioLotto: 1, massimoPrima: 1, rimanenti: 1, creatoIl: 1 })
    ).rejects.toBeDefined()
    rotto.disconnect()
  })

  describe('R2: unione e consumo atomici', () => {
    const m = (rimanenti: number, extra: Record<string, unknown> = {}) => ({
      inizioLotto: 1_700_000_000_000,
      massimoPrima: 4,
      rimanenti,
      creatoIl: 1_700_000_000_500,
      ...extra,
    })

    afterEach(async () => {
      await store.rimuovi(TENANT, 'BLK-A')
    })

    it('aggiungi unisce: finestra piu larga, minimo dei massimi, limiti sommati, creatoIl piu vecchio', async () => {
      await store.aggiungi(TENANT, 'BLK-A', m(1))
      await store.aggiungi(
        TENANT,
        'BLK-A',
        m(2, { inizioLotto: 1_699_999_000_000, massimoPrima: 2, creatoIl: 1_700_000_900_000 })
      )
      expect(await store.leggi(TENANT, 'BLK-A')).toEqual({
        inizioLotto: 1_699_999_000_000,
        massimoPrima: 2,
        rimanenti: 3,
        creatoIl: 1_700_000_000_500,
      })
    })

    it('un massimoPrima null (blocco vuoto) prevale sull unione', async () => {
      await store.aggiungi(TENANT, 'BLK-A', m(1))
      await store.aggiungi(TENANT, 'BLK-A', m(1, { massimoPrima: null }))
      expect((await store.leggi(TENANT, 'BLK-A'))?.massimoPrima).toBeNull()
    })

    it('venti aggiungi concorrenti non perdono nessun contributo', async () => {
      await Promise.all(Array.from({ length: 20 }, () => store.aggiungi(TENANT, 'BLK-A', m(1))))
      expect((await store.leggi(TENANT, 'BLK-A'))?.rimanenti).toBe(20)
    })

    it('sottrai scala i rimanenti, mantiene il TTL e cancella a zero', async () => {
      await store.aggiungi(TENANT, 'BLK-A', m(3))
      const prima = await redis.ttl(chiaveRecuperoVidimazione(TENANT, 'BLK-A'))
      await store.sottrai(TENANT, 'BLK-A', 1)
      expect((await store.leggi(TENANT, 'BLK-A'))?.rimanenti).toBe(2)
      const dopo = await redis.ttl(chiaveRecuperoVidimazione(TENANT, 'BLK-A'))
      expect(dopo).toBeGreaterThan(prima - 5)
      await store.sottrai(TENANT, 'BLK-A', 5)
      expect(await store.leggi(TENANT, 'BLK-A')).toBeNull()
    })

    it('sottrai su un marcatore assente non lo fa riapparire', async () => {
      await store.sottrai(TENANT, 'BLK-A', 1)
      expect(await redis.exists(chiaveRecuperoVidimazione(TENANT, 'BLK-A'))).toBe(0)
    })

    it('un consumo concorrente a un nuovo aggiungi non perde il nuovo contributo', async () => {
      await store.aggiungi(TENANT, 'BLK-A', m(2))
      // Consumo di 2 (chi ha letto il marcatore vecchio) e, insieme, un nuovo lotto con 1 incerto.
      await Promise.all([store.sottrai(TENANT, 'BLK-A', 2), store.aggiungi(TENANT, 'BLK-A', m(1))])
      const finale = (await store.leggi(TENANT, 'BLK-A'))?.rimanenti ?? 0
      // Ordine A (sottrai poi aggiungi) = 1; ordine B (aggiungi poi sottrai) = 1: mai 0 (perso) ne 3 (risorto).
      expect(finale).toBe(1)
    })
  })
})
