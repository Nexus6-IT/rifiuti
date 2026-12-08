import Redis from 'ioredis'
import { LimiteRitentativiXfirRedis, chiaveRitentativoXfir } from './limite-ritentativi-xfir'

/**
 * Suite di INTEGRAZIONE su un Redis reale per il limite dei ritentativi xFIR: la mappa finta della spec
 * unitaria non puo' provare che `SET NX PX` sia atomico fra due istanze ne' che la chiave scada davvero.
 * Esclusa dalla suite unitaria (`jest.config.js`), si lancia con `npm run test:redis`.
 *
 * Redis di test: `bash scripts/test-oracolo-locale.sh` lo avvia da solo; in CI lo avvia
 * `scripts/ci/redis-job.sh`. Stesse variabili della spec del rate limiter RENTRI.
 */
const REDIS_HOST = process.env.RENTRI_RATELIMIT_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.RENTRI_RATELIMIT_TEST_REDIS_PORT ?? 16399)

const logger = { warn: jest.fn() }

const pausa = (ms: number) => new Promise<void>(risolvi => setTimeout(risolvi, ms))

describe('LimiteRitentativiXfirRedis: SET NX PX su Redis reale', () => {
  let redis: Redis
  let contatore = 0

  /** Tenant unico per prova: le prove non si pestano i piedi e non serve ripulire il Redis. */
  const nuovoTenant = () => {
    contatore += 1
    return `limite-xfir-${process.pid}-${contatore}`
  }

  const nuovaIstanza = () => new LimiteRitentativiXfirRedis(() => redis, logger)

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
  })

  afterAll(async () => {
    await redis.quit()
  })

  beforeEach(() => logger.warn.mockClear())

  it('due istanze sullo stesso Redis: una sola ottiene il ritentativo nella pausa', async () => {
    const tenant = nuovoTenant()
    const [a, b] = [nuovaIstanza(), nuovaIstanza()]
    expect(await a.provaAcquisire(tenant, 'fir-1', 60_000)).toBe(true)
    expect(await b.provaAcquisire(tenant, 'fir-1', 60_000)).toBe(false)
    // Un altro FIR dello stesso tenant ha la sua pausa.
    expect(await b.provaAcquisire(tenant, 'fir-2', 60_000)).toBe(true)
  })

  it('in parallelo: fra 10 istanze che corrono insieme ne vince esattamente una', async () => {
    const tenant = nuovoTenant()
    const esiti = await Promise.all(
      Array.from({ length: 10 }, () => nuovaIstanza().provaAcquisire(tenant, 'fir-1', 60_000))
    )
    expect(esiti.filter(Boolean)).toHaveLength(1)
  })

  it('la chiave ha la scadenza richiesta e dopo la pausa si riprova', async () => {
    const tenant = nuovoTenant()
    const limite = nuovaIstanza()
    expect(await limite.provaAcquisire(tenant, 'fir-1', 300)).toBe(true)

    const ttl = await redis.pttl(chiaveRitentativoXfir(tenant, 'fir-1'))
    expect(ttl).toBeGreaterThan(0)
    expect(ttl).toBeLessThanOrEqual(300)

    expect(await limite.provaAcquisire(tenant, 'fir-1', 300)).toBe(false)
    await pausa(450)
    expect(await redis.exists(chiaveRitentativoXfir(tenant, 'fir-1'))).toBe(0)
    expect(await limite.provaAcquisire(tenant, 'fir-1', 300)).toBe(true)
  })

  it("rilascia toglie la chiave e consente subito il ritentativo, anche a un'altra istanza", async () => {
    const tenant = nuovoTenant()
    const [a, b] = [nuovaIstanza(), nuovaIstanza()]
    expect(await a.provaAcquisire(tenant, 'fir-1', 60_000)).toBe(true)
    await a.rilascia(tenant, 'fir-1')
    expect(await redis.exists(chiaveRitentativoXfir(tenant, 'fir-1'))).toBe(0)
    expect(await b.provaAcquisire(tenant, 'fir-1', 60_000)).toBe(true)
  })

  it('una nuova istanza (riavvio) vede la pausa ancora attiva', async () => {
    const tenant = nuovoTenant()
    await nuovaIstanza().provaAcquisire(tenant, 'fir-1', 60_000)
    expect(await nuovaIstanza().provaAcquisire(tenant, 'fir-1', 60_000)).toBe(false)
  })

  it('con Redis irraggiungibile ripiega sulla memoria locale e non lancia', async () => {
    const spento = new Redis({
      host: '127.0.0.1',
      port: 1,
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    })
    spento.on('error', () => undefined)
    const limite = new LimiteRitentativiXfirRedis(() => spento, logger)
    expect(await limite.provaAcquisire('t', 'fir-1', 60_000)).toBe(true)
    expect(await limite.provaAcquisire('t', 'fir-1', 60_000)).toBe(false)
    await expect(limite.rilascia('t', 'fir-1')).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalled()
    spento.disconnect()
  })
})
