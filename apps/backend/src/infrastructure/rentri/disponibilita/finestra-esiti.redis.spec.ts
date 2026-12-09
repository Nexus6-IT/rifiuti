import Redis from 'ioredis'
import { FinestraEsitiRedis } from './finestra-esiti.redis'
import { DisponibilitaRentriService } from './disponibilita-rentri.service'
import type { RedisConfig } from '../../cache/redis.config'
import type { MetricsService } from '../../../core/metrics/metrics.service'

/**
 * Suite su un Redis REALE (`npm run test:redis`, esclusa dalla suite unitaria).
 * Variabili DEDICATE (CI: passo `test:redis` di `.gitea/workflows/ci.yml`):
 *   DISPONIBILITA_TEST_REDIS_HOST / DISPONIBILITA_TEST_REDIS_PORT
 * Locale: `docker run -d --rm --name redis-k4 -p 56821:6379 redis:7-alpine`.
 */
const HOST = process.env.DISPONIBILITA_TEST_REDIS_HOST ?? '127.0.0.1'
const PORTA = Number(process.env.DISPONIBILITA_TEST_REDIS_PORT ?? 56821)

describe('Rilevatore passivo su Redis reale', () => {
  let redis: Redis
  let store: FinestraEsitiRedis
  let n = 0
  const FINESTRA_S = 300

  /** Un servizio per test non e' possibile (enum chiuso): si ripulisce prima di ogni test. */
  beforeAll(async () => {
    redis = new Redis({ host: HOST, port: PORTA, maxRetriesPerRequest: 1 })
    await redis.ping()
    store = new FinestraEsitiRedis(redis)
  })
  beforeEach(async () => {
    n += 1
    const chiavi = await redis.keys('rentri:disp:*')
    if (chiavi.length) await redis.del(...chiavi)
  })
  afterAll(async () => {
    const chiavi = await redis.keys('rentri:disp:*')
    if (chiavi.length) await redis.del(...chiavi)
    await redis.quit()
  })

  const T0 = 1_800_000_000_000

  it('conta totali, ok, lenti, indisponibili e okConsecutivi', async () => {
    const seq: Array<['OK' | 'LENTO' | 'CONGESTIONE' | 'INDISPONIBILE', number]> = [
      ['OK', 1],
      ['INDISPONIBILE', 2],
      ['LENTO', 3],
      ['OK', 4],
      ['OK', 5],
    ]
    for (const [classe, dt] of seq) {
      await store.registra(
        { servizio: 'FORMULARI', tenantId: `t${n}`, classe, ora: T0 + dt * 1000 },
        FINESTRA_S
      )
    }
    const f = await store.leggi('FORMULARI', T0 + 10_000, FINESTRA_S)
    expect(f).toMatchObject({
      totale: 5,
      ok: 3,
      lenti: 1,
      indisponibili: 1,
      okConsecutivi: 2,
      aziendeConIndisponibili: 1,
    })
    expect(f.ultimoIndisponibileIl?.getTime()).toBe(T0 + 2000)
  })

  it('due tenant distinti sono contati due volte, lo stesso tenant una volta', async () => {
    for (const tenant of ['a', 'a', 'a', 'b']) {
      await store.registra(
        { servizio: 'CA_RENTRI', tenantId: tenant, classe: 'INDISPONIBILE', ora: T0 },
        FINESTRA_S
      )
    }
    const f = await store.leggi('CA_RENTRI', T0 + 1000, FINESTRA_S)
    expect(f.indisponibili).toBe(4)
    expect(f.aziendeConIndisponibili).toBe(2)
  })

  it('pilota con e senza contesto: tenant vuoto e piattaforma non gonfiano le aziende', async () => {
    const svc = new DisponibilitaRentriService(
      { createClient: () => redis } as unknown as RedisConfig,
      { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
    )
    await svc.onModuleInit()
    for (const tenantId of ['pilota', '', 'piattaforma', 'pilota']) {
      await svc.osserva({ servizio: 'FORMULARI', tenantId, esito: 503, durataMs: 1 })
    }
    const f = await svc.finestra('FORMULARI')
    expect(f.indisponibili).toBe(4)
    expect(f.aziendeConIndisponibili).toBe(1)
  })

  it('la finestra scade: esiti piu vecchi di finestraS non contano', async () => {
    await store.registra(
      { servizio: 'FORMULARI', tenantId: 'a', classe: 'INDISPONIBILE', ora: T0 },
      FINESTRA_S
    )
    await store.registra(
      { servizio: 'FORMULARI', tenantId: 'b', classe: 'OK', ora: T0 + 400_000 },
      FINESTRA_S
    )
    const f = await store.leggi('FORMULARI', T0 + 400_000, FINESTRA_S)
    expect(f.totale).toBe(1)
    expect(f.indisponibili).toBe(0)
    expect(f.aziendeConIndisponibili).toBe(0)
    expect(f.ultimoIndisponibileIl).toBeNull()
  })

  it('i servizi sono indipendenti', async () => {
    await store.registra(
      { servizio: 'FORMULARI', tenantId: 'a', classe: 'OK', ora: T0 },
      FINESTRA_S
    )
    const f = await store.leggi('DATI_REGISTRI', T0, FINESTRA_S)
    expect(f.totale).toBe(0)
  })

  it('le chiavi hanno un TTL (pulizia dei servizi inattivi)', async () => {
    await store.registra(
      { servizio: 'FORMULARI', tenantId: 'a', classe: 'INDISPONIBILE', ora: T0 },
      FINESTRA_S
    )
    expect(await redis.pttl(FinestraEsitiRedis.chiaveEsiti('FORMULARI'))).toBeGreaterThan(0)
    expect(await redis.pttl(FinestraEsitiRedis.chiaveAziende('FORMULARI'))).toBeGreaterThan(0)
  })

  it('stato: `precedente` opzionale, restituito se presente; assente (o non valido) non compare', async () => {
    const dal = new Date(T0)
    await store.scriviStato('FORMULARI', 'OPERATIVO', dal, 'IN_RIPRESA')
    expect(await store.leggiStato('FORMULARI')).toEqual({
      stato: 'OPERATIVO',
      dal,
      precedente: 'IN_RIPRESA',
    })
    // riscrittura senza precedente: il vecchio non resta attaccato
    await store.scriviStato('FORMULARI', 'LENTO', dal)
    expect(await store.leggiStato('FORMULARI')).toStrictEqual({ stato: 'LENTO', dal })
    await redis.hset(FinestraEsitiRedis.chiaveStato('FORMULARI'), {
      stato: 'OPERATIVO',
      dal: dal.toISOString(),
      precedente: 'BOH',
    })
    expect(await store.leggiStato('FORMULARI')).toStrictEqual({ stato: 'OPERATIVO', dal })
  })

  it('stato: senza scrittura SCONOSCIUTO, poi scrivi/leggi, e valore corrotto -> SCONOSCIUTO', async () => {
    expect(await store.leggiStato('FORMULARI')).toEqual({ stato: 'SCONOSCIUTO', dal: null })
    const dal = new Date(T0)
    await store.scriviStato('FORMULARI', 'NON_DISPONIBILE', dal)
    expect(await store.leggiStato('FORMULARI')).toEqual({ stato: 'NON_DISPONIBILE', dal })
    await redis.hset(FinestraEsitiRedis.chiaveStato('FORMULARI'), { stato: 'BOH', dal: 'x' })
    expect(await store.leggiStato('FORMULARI')).toEqual({ stato: 'SCONOSCIUTO', dal: null })
  })

  it('end to end col servizio: 503 reali osservati e letti da finestra()', async () => {
    const service = new DisponibilitaRentriService(
      { createClient: () => redis } as unknown as RedisConfig,
      { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
    )
    await service.onModuleInit()
    await service.osserva({ servizio: 'FORMULARI', tenantId: 'x', esito: 503, durataMs: 5 })
    await service.osserva({ servizio: 'FORMULARI', tenantId: 'y', esito: 'TIMEOUT', durataMs: 5 })
    await service.osserva({ servizio: 'FORMULARI', tenantId: 'z', esito: 423, durataMs: 5 })
    const f = await service.finestra('FORMULARI')
    expect(f.totale).toBe(2)
    expect(f.aziendeConIndisponibili).toBe(2)
    await service.scriviStato('FORMULARI', 'LENTO', new Date(T0))
    expect((await service.leggiStato('FORMULARI')).stato).toBe('LENTO')
  })
})
