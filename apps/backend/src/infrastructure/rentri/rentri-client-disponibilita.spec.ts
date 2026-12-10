import { of, throwError } from 'rxjs'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriCopieClient } from './rentri-copie.client'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'
import { RentriVidimazioneClient } from './rentri-vidimazione.client'
import { RentriRegistriClient } from './rentri-registri.client'
import { RentriAnagraficheClient } from './rentri-anagrafiche.client'
import { RentriCodificheClient } from './codifiche/rentri-codifiche.client'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { conRateLimiterPerTenant } from './rentri-rate-limiter.util'
import { DisponibilitaRentriService } from './disponibilita/disponibilita-rentri.service'
import type { OsservazioneEsito } from './disponibilita/osserva-esito-rentri'
import type { ServizioRentri } from '../../domain/rentri/continuita/codici'
import type { RentriConfig } from './rentri-config'
import type { RedisConfig } from '../cache/redis.config'
import type { MetricsService } from '../../core/metrics/metrics.service'

/**
 * K4: ogni client registra il SUO servizio nel rilevatore passivo, classifica
 * correttamente gli esiti e non cambia il comportamento verso l'ente. Client
 * costruiti direttamente con un HttpService finto (nessuna rete).
 */
describe('Client RENTRI: osservazione per il rilevatore passivo (K4)', () => {
  const T = 'tenant-k4'
  const config = { baseUrl: 'https://ente.test' } as RentriConfig

  function rete(status: number, data: unknown = {}) {
    const risposta = { status, data, headers: {} }
    const stub = jest.fn(() => of(risposta))
    return { get: stub, post: stub, put: stub, delete: stub }
  }
  const logger = {
    setContext: jest.fn(),
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }
  const metrics = new Proxy(
    {},
    { get: () => ({ inc: jest.fn(), observe: jest.fn(), set: jest.fn() }) }
  )
  const auth = { creaAuthorizationHeader: jest.fn(async () => 'Bearer x') }
  const signature = { buildIntegrityHeaders: jest.fn(async () => ({})) }

  function spia() {
    const viste: OsservazioneEsito[] = []
    return { viste, osservatore: { osserva: (o: OsservazioneEsito) => void viste.push(o) } }
  }
  // Il tipo del parametro del costruttore e' il servizio concreto: la spia ne rispetta l'interfaccia.
  const come = (o: unknown) => o as DisponibilitaRentriService

  type Caso = {
    nome: string
    servizio: ServizioRentri
    chiama: (http: ReturnType<typeof rete>, d: DisponibilitaRentriService) => Promise<unknown>
    status: number
  }
  const casi: Caso[] = [
    {
      nome: 'RENTRIApiClient (formulari, polling stato)',
      servizio: 'FORMULARI',
      status: 200,
      chiama: (h, d) =>
        (
          new RENTRIApiClient(
            h as never,
            logger as never,
            metrics as never,
            config,
            auth as never,
            signature as never,
            undefined,
            d
          ) as any
        ).interrogaStatoTransazione(T, 'tx'),
    },
    {
      nome: 'RENTRIApiClient (ca-rentri, authorize-check)',
      servizio: 'CA_RENTRI',
      status: 202,
      chiama: (h, d) =>
        new RENTRIApiClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          signature as never,
          undefined,
          d
        ).verificaAutorizzazioneFirma(T, 'handle'),
    },
    {
      nome: 'RentriCopieClient',
      servizio: 'FORMULARI',
      status: 200,
      chiama: (h, d) =>
        (
          new RentriCopieClient(
            h as never,
            logger as never,
            metrics as never,
            config,
            auth as never,
            signature as never,
            undefined,
            d
          ) as any
        ).interrogaStatoTransazione('tx', T),
    },
    {
      nome: 'RentriXfirClient',
      servizio: 'FORMULARI',
      status: 200,
      chiama: (h, d) =>
        (
          new RentriXfirClient(
            h as never,
            logger as never,
            metrics as never,
            config,
            auth as never,
            signature as never,
            undefined,
            d
          ) as any
        ).interrogaStatoTransazione(T, 'tx'),
    },
    {
      nome: 'RentriTrasmissioniClient',
      servizio: 'FORMULARI',
      status: 202,
      chiama: (h, d) =>
        new RentriTrasmissioniClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          signature as never,
          undefined,
          d
        ).estraiDatiXfir('OP1', 'FIR1', 'eGZpcg==', undefined, T),
    },
    {
      nome: 'RentriVidimazioneClient (POST)',
      servizio: 'VIDIMAZIONE_FORMULARI',
      status: 202,
      chiama: (h, d) =>
        new RentriVidimazioneClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          signature as never,
          undefined,
          d
        ).vidimaFir('BLK1', undefined, T),
    },
    {
      nome: 'RentriVidimazioneClient (GET)',
      servizio: 'VIDIMAZIONE_FORMULARI',
      status: 200,
      chiama: (h, d) =>
        new RentriVidimazioneClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          signature as never,
          undefined,
          d
        ).statoApi(T),
    },
    {
      nome: 'RentriRegistriClient',
      servizio: 'DATI_REGISTRI',
      status: 204,
      chiama: (h, d) =>
        new RentriRegistriClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          signature as never,
          undefined,
          d
        ).ultimaTransazioneId('REG1', T),
    },
    {
      nome: 'RentriAnagraficheClient',
      servizio: 'ANAGRAFICHE',
      status: 200,
      chiama: (h, d) =>
        new RentriAnagraficheClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          undefined,
          undefined,
          d
        ).controlloIscrizione('CF1', T),
    },
    {
      nome: 'RentriCodificheClient',
      servizio: 'CODIFICHE',
      status: 200,
      chiama: (h, d) =>
        new RentriCodificheClient(
          h as never,
          logger as never,
          metrics as never,
          config,
          auth as never,
          d
        ).stato(),
    },
  ]

  it.each(casi)('$nome registra il servizio $servizio', async caso => {
    const { viste, osservatore } = spia()
    await caso.chiama(rete(caso.status), come(osservatore))
    expect(viste.length).toBeGreaterThanOrEqual(1)
    expect(new Set(viste.map(v => v.servizio))).toEqual(new Set([caso.servizio]))
    expect(viste[0].esito).toBe(caso.status)
  })

  it.each(casi)('$nome senza rilevatore si comporta come prima (nessun errore)', async caso => {
    await caso.chiama(rete(caso.status), undefined as never)
  })

  describe('classificazione degli esiti', () => {
    function creaServizio() {
      const registrati: Array<{ classe: string; servizio: string }> = []
      const redis = {
        on: jest.fn(),
        multi: () => {
          const c: any = {}
          let args: any[] = []
          for (const n of ['zadd', 'zremrangebyscore', 'zremrangebyrank', 'pexpire']) {
            c[n] = (...a: any[]) => {
              if (n === 'zadd' && String(a[0]).endsWith(':esiti')) args = a
              return c
            }
          }
          c.exec = async () => {
            registrati.push({
              servizio: args[0],
              classe: String(args[2]).split(':').pop() as string,
            })
            return [[null, 1]]
          }
          return c
        },
      }
      const s = new DisponibilitaRentriService(
        { createClient: () => redis } as unknown as RedisConfig,
        { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
      )
      return { s, registrati }
    }

    it('503 -> INDISPONIBILE, 423 -> PROBLEMA_AZIENDA (non registrato), 200 -> OK', async () => {
      const { s, registrati } = creaServizio()
      await s.onModuleInit()
      await s.osserva({ servizio: 'FORMULARI', tenantId: T, esito: 503, durataMs: 1 })
      await s.osserva({ servizio: 'FORMULARI', tenantId: T, esito: 423, durataMs: 1 })
      await s.osserva({ servizio: 'FORMULARI', tenantId: T, esito: 200, durataMs: 1 })
      expect(registrati.map(r => r.classe)).toEqual(['INDISPONIBILE', 'OK'])
    })
  })

  describe('Redis giu: la chiamata all ente riesce comunque', () => {
    it('conRateLimiterPerTenant con un rilevatore reale su Redis rotto', async () => {
      const redisRotto = {
        on: jest.fn(),
        multi: () => {
          const c: any = new Proxy(
            {},
            {
              get: (_t, n) =>
                n === 'exec' ? () => Promise.reject(new Error('redis giu')) : () => c,
            }
          )
          return c
        },
      }
      const d = new DisponibilitaRentriService(
        { createClient: () => redisRotto } as unknown as RedisConfig,
        { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
      )
      await d.onModuleInit()
      const risposta = { status: 200, data: 'ok' }
      await expect(
        conRateLimiterPerTenant(undefined, metrics as never, T, async () => risposta, {
          servizio: 'FORMULARI',
          osservatore: d,
        })
      ).resolves.toBe(risposta)
      // e l'errore dell'ente resta l'errore dell'ente
      const errore = Object.assign(new Error('503'), { response: { status: 503 } })
      await expect(
        conRateLimiterPerTenant(undefined, metrics as never, T, () => Promise.reject(errore), {
          servizio: 'FORMULARI',
          osservatore: d,
        })
      ).rejects.toBe(errore)
    })

    it('un client con rilevatore rotto continua a funzionare', async () => {
      const rotto = {
        osserva: () => Promise.reject(new Error('giu')),
      } as unknown as DisponibilitaRentriService
      const res = await new RentriCodificheClient(
        rete(200, { ok: 1 }) as never,
        logger as never,
        metrics as never,
        config,
        auth as never,
        rotto
      ).stato()
      expect(res).toEqual({ ok: 1 })
    })
  })

  it('un errore HTTP 503 dell ente e osservato e rilanciato dal client', async () => {
    const { viste, osservatore } = spia()
    const err = Object.assign(new Error('503'), {
      response: { status: 503, data: {}, headers: {} },
    })
    const http = { get: jest.fn(() => throwError(() => err)) }
    await expect(
      new RentriCodificheClient(
        http as never,
        logger as never,
        metrics as never,
        config,
        auth as never,
        come(osservatore)
      ).stato()
    ).rejects.toBe(err)
    expect(viste[0]).toMatchObject({ servizio: 'CODIFICHE', esito: 503 })
  })
})
