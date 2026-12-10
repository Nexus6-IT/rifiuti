import Redis from 'ioredis'
import type { RedisConfig } from '../../../infrastructure/cache/redis.config'
import type { MetricsService } from '../../../core/metrics/metrics.service'
import { DisponibilitaRentriService } from '../../../infrastructure/rentri/disponibilita/disponibilita-rentri.service'
import type { EventoStatoEnte, NuovoEventoStatoEnte } from './eventi-stato-ente.repository'
import { StatoEnteRedis } from './stato-ente.redis'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

/**
 * Suite su un Redis REALE (`npm run test:redis`, esclusa dalla suite unitaria).
 * Variabili DEDICATE (CI: passo `test:redis` di `.gitea/workflows/ci.yml`):
 *   STATO_ENTE_TEST_REDIS_HOST / STATO_ENTE_TEST_REDIS_PORT
 * Locale: `docker run -d --rm --name redis-k5 -p 56851:6379 redis:7-alpine`.
 */
const HOST = process.env.STATO_ENTE_TEST_REDIS_HOST ?? '127.0.0.1'
const PORTA = Number(process.env.STATO_ENTE_TEST_REDIS_PORT ?? 56851)

describe('Stato ente su Redis reale', () => {
  const aperti: Redis[] = []
  const nuovoClient = () => {
    const r = new Redis({ host: HOST, port: PORTA, maxRetriesPerRequest: 1 })
    aperti.push(r)
    return r
  }
  const config = () => ({ createClient: nuovoClient }) as unknown as RedisConfig
  let admin: Redis

  async function pulisci() {
    const chiavi = [
      ...(await admin.keys('rentri:sonda:*')),
      ...(await admin.keys('rentri:stato-ente:*')),
      ...(await admin.keys('rentri:disp:*')),
    ]
    if (chiavi.length) await admin.del(...chiavi)
  }

  beforeAll(async () => {
    admin = nuovoClient()
    await admin.ping()
  })
  beforeEach(pulisci)
  afterAll(async () => {
    await pulisci()
    await Promise.all(aperti.map(r => r.quit().catch(() => undefined)))
  })

  async function store(): Promise<StatoEnteRedis> {
    const s = new StatoEnteRedis(config())
    await s.onModuleInit()
    return s
  }

  describe('lock', () => {
    it('un solo titolare alla volta, rilascio solo col proprio token', async () => {
      const a = await store()
      const b = await store()
      const ta = await a.acquisisciLock('valutazione', 5000)
      expect(ta).not.toBeNull()
      expect(await b.acquisisciLock('valutazione', 5000)).toBeNull()
      await b.rilasciaLock('valutazione', 'token-altrui')
      expect(await b.acquisisciLock('valutazione', 5000)).toBeNull()
      await a.rilasciaLock('valutazione', ta as string)
      expect(await b.acquisisciLock('valutazione', 5000)).not.toBeNull()
    })

    it('scade da solo', async () => {
      const a = await store()
      await a.acquisisciLock('sonda', 100)
      await new Promise(r => setTimeout(r, 250))
      expect(await a.acquisisciLock('sonda', 5000)).not.toBeNull()
    })
  })

  describe('stato del rilevatore letto dallo store di K5', () => {
    it('nessuno stato -> null; dopo scriviStato di K4 -> stato e data', async () => {
      const s = await store()
      expect(await s.leggiStatoGrezzo('FORMULARI')).toBeNull()
      const disp = new DisponibilitaRentriService(config(), {
        rentriApiErrors: { inc: jest.fn() },
      } as unknown as MetricsService)
      await disp.onModuleInit()
      const dal = new Date('2026-12-09T10:00:00.000Z')
      await disp.scriviStato('FORMULARI', 'IN_RIPRESA', dal, 'NON_DISPONIBILE')
      expect(await s.leggiStatoGrezzo('FORMULARI')).toEqual({ stato: 'IN_RIPRESA', dal })
      await disp.onModuleDestroy()
    })

    it('Redis che non risponde: l errore si propaga (non e «nessuno stato»)', async () => {
      const morto = new Redis({
        host: HOST,
        port: 1,
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      })
      aperti.push(morto)
      const s = new StatoEnteRedis({ createClient: () => morto } as unknown as RedisConfig)
      await s.onModuleInit()
      await expect(s.leggiStatoGrezzo('FORMULARI')).rejects.toBeDefined()
    })
  })

  describe('sonda', () => {
    const T = 1_800_000_000_000

    it('contatori consecutivi e testi dell ente', async () => {
      const s = await store()
      expect((await s.leggiSonda('FORMULARI')).ultimoEsito).toBeNull()
      await s.registraSonda('FORMULARI', { esito: 'FALLITA', ora: T, warnings: [], planned: [] })
      await s.registraSonda('FORMULARI', {
        esito: 'FALLITA',
        ora: T + 1,
        warnings: [],
        planned: [],
      })
      expect(await s.leggiSonda('FORMULARI')).toMatchObject({
        fallitiConsecutivi: 2,
        okConsecutivi: 0,
        ultimaValidaMs: T + 1,
        ultimoEsito: 'FALLITA',
      })
      await s.registraSonda('FORMULARI', {
        esito: 'OK',
        ora: T + 2,
        warnings: [],
        planned: ['Sabato'],
      })
      await s.registraSonda('FORMULARI', {
        esito: 'OK',
        ora: T + 3,
        warnings: [],
        planned: ['Sabato'],
      })
      expect(await s.leggiSonda('FORMULARI')).toMatchObject({
        fallitiConsecutivi: 0,
        okConsecutivi: 2,
        planned: ['Sabato'],
      })
      await s.registraSonda('FORMULARI', {
        esito: 'LENTA',
        ora: T + 4,
        warnings: ['w'],
        planned: [],
      })
      expect(await s.leggiSonda('FORMULARI')).toMatchObject({
        okConsecutivi: 0,
        warning: true,
        warnings: ['w'],
      })
    })

    it('NON_VALUTABILE azzera i contatori senza toccare l ultima sonda valida', async () => {
      const s = await store()
      await s.registraSonda('CODIFICHE', { esito: 'FALLITA', ora: T, warnings: [], planned: [] })
      await s.registraSonda('CODIFICHE', {
        esito: 'NON_VALUTABILE',
        ora: T + 5,
        warnings: [],
        planned: [],
      })
      expect(await s.leggiSonda('CODIFICHE')).toMatchObject({
        fallitiConsecutivi: 0,
        ultimaValidaMs: T,
        ultimoEsito: 'NON_VALUTABILE',
        ultimoEsitoMs: T + 5,
      })
    })

    it('la chiave scade da sola (TTL impostato)', async () => {
      const s = await store()
      await s.registraSonda('ANAGRAFICHE', { esito: 'OK', ora: T, warnings: [], planned: [] })
      const ttl = await admin.ttl(StatoEnteRedis.chiaveSonda('ANAGRAFICHE'))
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(3600)
    })
  })

  describe('due istanze del giro di valutazione', () => {
    it('un solo evento per transizione e un solo avviso (lock Redis)', async () => {
      const eventi: EventoStatoEnte[] = []
      const repo: any = {
        ultimoPerServizio: async (servizio: string) =>
          [...eventi].reverse().find(e => e.servizio === servizio) ?? null,
        // Inserimento lento: allarga la finestra di corsa.
        inserisci: async (n: NuovoEventoStatoEnte) => {
          await new Promise(r => setTimeout(r, 150))
          const ultimoStato = [...eventi].reverse().find(x => x.servizio === n.servizio)?.statoA
          if ((ultimoStato ?? 'SCONOSCIUTO') !== n.statoDa) return null
          const e = {
            id: `ev-${eventi.length}`,
            messaggioEnte: null,
            dichiaratoDa: null,
            ...n,
          } as EventoStatoEnte
          eventi.push(e)
          return e
        },
      }
      const avvisi: any = {
        avvisaNonDisponibile: jest.fn(async () => ({ aziende: 1, avvisiCreati: 1 })),
        promemoriaContinuita: jest.fn(async () => ({ aziende: 0, avvisiCreati: 0 })),
      }
      const metrics = { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
      const crea = async () => {
        const disp = new DisponibilitaRentriService(config(), metrics)
        await disp.onModuleInit()
        const redis = await store()
        return { disp, svc: new StatoEnteRentriService(disp, redis, repo, avvisi, {} as any) }
      }
      const a = await crea()
      const b = await crea()

      // Traffico reale osservato: 8 INDISPONIBILE da due aziende su FORMULARI.
      for (let i = 0; i < 8; i++) {
        await a.disp.osserva({
          servizio: 'FORMULARI',
          tenantId: i % 2 ? 'az-1' : 'az-2',
          esito: 503,
          durataMs: 20,
        })
      }

      const [ra, rb] = await Promise.all([a.svc.valuta(), b.svc.valuta()])
      expect([ra, rb].filter(r => r !== null)).toHaveLength(1)
      const giu = eventi.filter(e => e.servizio === 'FORMULARI' && e.statoA === 'NON_DISPONIBILE')
      expect(giu).toHaveLength(1)
      expect(giu[0]).toMatchObject({ statoDa: 'SCONOSCIUTO', fonte: 'PASSIVO' })
      expect(avvisi.avvisaNonDisponibile).toHaveBeenCalledTimes(1)
      expect((await a.disp.leggiStato('FORMULARI')).stato).toBe('NON_DISPONIBILE')

      // Un giro successivo non ripete nulla.
      await b.svc.valuta()
      expect(eventi.filter(e => e.statoA === 'NON_DISPONIBILE')).toHaveLength(1)
      await a.disp.onModuleDestroy()
      await b.disp.onModuleDestroy()
    })
  })
})
