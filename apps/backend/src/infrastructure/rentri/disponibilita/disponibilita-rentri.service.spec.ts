import { Logger } from '@nestjs/common'
import type { RedisConfig } from '../../cache/redis.config'
import type { MetricsService } from '../../../core/metrics/metrics.service'
import { DisponibilitaRentriService } from './disponibilita-rentri.service'

/** Redis finto che registra i comandi di ogni multi() e puo' essere fatto cadere. */
function redisFinto(opzioni: { giu?: boolean } = {}) {
  const comandi: string[] = []
  const catena: Record<string, unknown> = {}
  for (const nome of [
    'zadd',
    'zremrangebyscore',
    'zremrangebyrank',
    'pexpire',
    'zrangebyscore',
    'zcount',
  ]) {
    catena[nome] = (...args: unknown[]) => {
      comandi.push(`${nome}:${String(args[0])}`)
      return catena
    }
  }
  catena.exec = () =>
    opzioni.giu ? Promise.reject(new Error('ECONNREFUSED redis')) : Promise.resolve([[null, 1]])
  return {
    comandi,
    client: {
      on: jest.fn(),
      multi: () => catena,
      hgetall: () => (opzioni.giu ? Promise.reject(new Error('redis giu')) : Promise.resolve({})),
      hset: () => (opzioni.giu ? Promise.reject(new Error('redis giu')) : Promise.resolve(1)),
    },
  }
}

async function crea(opzioni: { giu?: boolean } = {}) {
  const redis = redisFinto(opzioni)
  const inc = jest.fn()
  const metrics = { rentriApiErrors: { inc } } as unknown as MetricsService
  const service = new DisponibilitaRentriService(
    { createClient: () => redis.client } as unknown as RedisConfig,
    metrics
  )
  await service.onModuleInit()
  return { service, redis, inc }
}

describe('DisponibilitaRentriService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it('scriviStato accetta `precedente` e lo passa allo store', async () => {
    const { service } = await crea()
    const store = (service as unknown as { store: { scriviStato: jest.Mock } }).store
    store.scriviStato = jest.fn().mockResolvedValue(undefined)
    const da = new Date()
    await service.scriviStato('FORMULARI', 'OPERATIVO', da, 'IN_RIPRESA')
    expect(store.scriviStato).toHaveBeenCalledWith('FORMULARI', 'OPERATIVO', da, 'IN_RIPRESA')
  })

  it('osserva un 503: scrive esiti e aziende (INDISPONIBILE)', async () => {
    const { service, redis, inc } = await crea()
    await service.osserva({ servizio: 'FORMULARI', tenantId: 't1', esito: 503, durataMs: 10 })
    expect(redis.comandi).toContain('zadd:rentri:disp:{FORMULARI}:esiti')
    expect(redis.comandi).toContain('zadd:rentri:disp:{FORMULARI}:az')
    expect(inc).not.toHaveBeenCalled()
  })

  it('un 200 veloce non tocca l insieme delle aziende', async () => {
    const { service, redis } = await crea()
    await service.osserva({ servizio: 'FORMULARI', tenantId: 't1', esito: 200, durataMs: 10 })
    expect(redis.comandi).not.toContain('zadd:rentri:disp:{FORMULARI}:az')
  })

  it('423 (problema dell azienda) non scrive nulla', async () => {
    const { service, redis } = await crea()
    await service.osserva({ servizio: 'CA_RENTRI', tenantId: 't1', esito: 423, durataMs: 10 })
    expect(redis.comandi).toEqual([])
  })

  it('Redis giu: osserva NON rifiuta, conta la metrica e logga una volta sola', async () => {
    const { service, inc } = await crea({ giu: true })
    await expect(
      service.osserva({ servizio: 'FORMULARI', tenantId: 't1', esito: 200, durataMs: 1 })
    ).resolves.toBeUndefined()
    await service.osserva({ servizio: 'FORMULARI', tenantId: 't1', esito: 200, durataMs: 1 })
    expect(inc).toHaveBeenCalledTimes(2)
    expect(inc).toHaveBeenCalledWith({
      endpoint: 'disponibilita',
      error_type: 'OSSERVAZIONE_REDIS',
    })
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1)
  })

  it('leggiStato con Redis giu da SCONOSCIUTO; finestra e scriviStato propagano', async () => {
    const { service } = await crea({ giu: true })
    await expect(service.leggiStato('FORMULARI')).resolves.toEqual({
      stato: 'SCONOSCIUTO',
      dal: null,
    })
    await expect(service.finestra('FORMULARI')).rejects.toThrow()
    await expect(service.scriviStato('FORMULARI', 'OPERATIVO', new Date())).rejects.toThrow()
  })

  it('senza stato scritto la lettura da SCONOSCIUTO senza data', async () => {
    const { service } = await crea()
    await expect(service.leggiStato('CODIFICHE')).resolves.toEqual({
      stato: 'SCONOSCIUTO',
      dal: null,
    })
  })

  it('un valore di soglia non valido avvisa col Logger Nest, una volta sola', async () => {
    const { service } = await crea()
    process.env.RENTRI_CONTINUITA_FINESTRA_S = 'abc'
    try {
      await service.osserva({ servizio: 'FORMULARI', tenantId: 't', esito: 200, durataMs: 1 })
      await service.osserva({ servizio: 'FORMULARI', tenantId: 't', esito: 200, durataMs: 1 })
    } finally {
      delete process.env.RENTRI_CONTINUITA_FINESTRA_S
    }
    expect(Logger.prototype.warn).toHaveBeenCalledTimes(1)
  })

  it('Redis muto: leggiStato risponde SCONOSCIUTO entro il timeout; finestra e scriviStato falliscono esplicitamente', async () => {
    const redis = redisFinto()
    const mai = () => new Promise<never>(() => undefined)
    redis.client.hgetall = mai
    redis.client.hset = mai
    const catena = redis.client.multi() as unknown as { exec: () => Promise<unknown> }
    catena.exec = mai
    const service = new DisponibilitaRentriService(
      { createClient: () => redis.client } as unknown as RedisConfig,
      { rentriApiErrors: { inc: jest.fn() } } as unknown as MetricsService
    )
    await service.onModuleInit()
    const t0 = Date.now()
    await expect(service.leggiStato('FORMULARI')).resolves.toEqual({
      stato: 'SCONOSCIUTO',
      dal: null,
    })
    await expect(service.finestra('FORMULARI')).rejects.toThrow(/non ha risposto/)
    await expect(service.scriviStato('FORMULARI', 'OPERATIVO', new Date())).rejects.toThrow(
      /non ha risposto/
    )
    await expect(
      service.osserva({ servizio: 'FORMULARI', tenantId: 't', esito: 503, durataMs: 1 })
    ).resolves.toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(3000)
  })

  it('tenant vuoto e piattaforma: esito in finestra ma non nelle aziende distinte', async () => {
    const { service, redis } = await crea()
    for (const tenantId of ['', 'piattaforma', 't1']) {
      await service.osserva({ servizio: 'FORMULARI', tenantId, esito: 503, durataMs: 1 })
    }
    expect(redis.comandi.filter(c => c === 'zadd:rentri:disp:{FORMULARI}:esiti')).toHaveLength(3)
    expect(redis.comandi.filter(c => c === 'zadd:rentri:disp:{FORMULARI}:az')).toHaveLength(1)
  })
})
