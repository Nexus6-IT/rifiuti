import Redis from 'ioredis'
import {
  chiaveGiriIncompleti,
  TTL_FIRMA_AVVISO_S,
  chiaveFirmaAvviso,
  TTL_VISTA_SENZA_FIR_S,
  VistaSenzaFirLocaleRedis,
  chiaveVistaSenzaFirLocale,
} from './aggiorna-copie-rentri.avviso'

/** Vista delle copie senza FIR locale su un Redis reale (npm run test:redis). Porta di prova: 56601. */
const REDIS_HOST = process.env.RENTRI_AVVISO_TEST_REDIS_HOST ?? '127.0.0.1'
const REDIS_PORT = Number(process.env.RENTRI_AVVISO_TEST_REDIS_PORT ?? 56601)

describe('VistaSenzaFirLocaleRedis su Redis reale', () => {
  let redis: Redis
  let vista: VistaSenzaFirLocaleRedis
  const TENANT = `t-avviso-${process.pid}`

  beforeAll(async () => {
    redis = new Redis({ host: REDIS_HOST, port: REDIS_PORT, maxRetriesPerRequest: 1 })
    await redis.ping()
    vista = new VistaSenzaFirLocaleRedis(() => redis)
  })

  afterAll(async () => {
    await redis.del(
      chiaveVistaSenzaFirLocale(TENANT),
      chiaveFirmaAvviso(TENANT),
      chiaveGiriIncompleti(TENANT)
    )
    await redis.quit()
  })

  it('salva, rilegge e sostituisce; la chiave scade da sola entro 7 giorni', async () => {
    expect(await vista.leggi(TENANT)).toBeNull()
    const copie = [{ numeroFir: 'X1', identificativoEnte: 'e1', ruolo: 'PRODUTTORE' as const }]
    await vista.salva(TENANT, copie)
    expect(await vista.leggi(TENANT)).toEqual(copie)
    const ttl = await redis.ttl(chiaveVistaSenzaFirLocale(TENANT))
    expect(ttl).toBeGreaterThan(6 * 24 * 3600)
    expect(ttl).toBeLessThanOrEqual(TTL_VISTA_SENZA_FIR_S)
    await vista.salva(TENANT, [])
    expect(await vista.leggi(TENANT)).toEqual([])
  })

  it('la firma dell ultimo avviso sopravvive alla vista e scade dopo piu di 30 giorni', async () => {
    expect(await vista.leggiFirma(TENANT)).toBeNull()
    await vista.salvaFirma(TENANT, 'copie-rentri:1.2.3')
    expect(await vista.leggiFirma(TENANT)).toBe('copie-rentri:1.2.3')
    const ttl = await redis.ttl(chiaveFirmaAvviso(TENANT))
    expect(ttl).toBeGreaterThan(30 * 24 * 3600)
    expect(ttl).toBeLessThanOrEqual(TTL_FIRMA_AVVISO_S)
  })

  it('il contatore dei giri incompleti conta, scade da solo e si azzera', async () => {
    await vista.azzeraGiriIncompleti(TENANT)
    expect(await vista.incrementaGiriIncompleti(TENANT)).toBe(1)
    expect(await vista.incrementaGiriIncompleti(TENANT)).toBe(2)
    expect(await redis.ttl(chiaveGiriIncompleti(TENANT))).toBeGreaterThan(0)
    await vista.azzeraGiriIncompleti(TENANT)
    expect(await vista.incrementaGiriIncompleti(TENANT)).toBe(1)
  })

  it('con Redis irraggiungibile la vista lancia (nessuna memoria locale al suo posto)', async () => {
    const giu = new Redis({
      host: REDIS_HOST,
      port: 56699,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      lazyConnect: true,
      retryStrategy: () => null,
    })
    giu.on('error', () => undefined)
    const v = new VistaSenzaFirLocaleRedis(() => giu)
    await expect(v.leggi(TENANT)).rejects.toBeDefined()
    await expect(v.salva(TENANT, [])).rejects.toBeDefined()
    giu.disconnect()
  })
})
