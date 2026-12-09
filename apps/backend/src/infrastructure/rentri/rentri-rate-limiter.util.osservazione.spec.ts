import { conRateLimiterPerTenant } from './rentri-rate-limiter.util'
import type { RentriRateLimiterService } from './rentri-rate-limiter.service'
import type { MetricsService } from '../../core/metrics/metrics.service'
import type { OsservazioneEsito } from './disponibilita/osserva-esito-rentri'

/** K4: osservazione sul percorso di produzione, con il limitatore presente. */
describe('conRateLimiterPerTenant: osservazione con limitatore', () => {
  const metrics = {
    rentriRateLimiterWaitSeconds: { observe: jest.fn() },
  } as unknown as MetricsService
  const spia = () => {
    const viste: OsservazioneEsito[] = []
    return { viste, osservatore: { osserva: (o: OsservazioneEsito) => void viste.push(o) } }
  }

  it('la durata esclude l attesa del limitatore e il permesso viene rilasciato', async () => {
    const rilascia = jest.fn(async () => undefined)
    const limitatore = {
      acquisisci: jest.fn(() => new Promise(r => setTimeout(() => r({ rilascia }), 150))),
    } as unknown as RentriRateLimiterService
    const { viste, osservatore } = spia()
    const risposta = { status: 200 }
    await expect(
      conRateLimiterPerTenant(limitatore, metrics, 't1', async () => risposta, {
        servizio: 'FORMULARI',
        osservatore,
      })
    ).resolves.toBe(risposta)
    expect(viste).toHaveLength(1)
    expect(viste[0]).toMatchObject({ servizio: 'FORMULARI', tenantId: 't1', esito: 200 })
    expect(viste[0].durataMs).toBeLessThan(100)
    expect(rilascia).toHaveBeenCalledTimes(1)
  })

  it('acquisisci che rifiuta: nessun esito dell ente registrato, stesso errore', async () => {
    const errore = new Error('timeout limitatore')
    const limitatore = {
      acquisisci: jest.fn(() => Promise.reject(errore)),
    } as unknown as RentriRateLimiterService
    const { viste, osservatore } = spia()
    const azione = jest.fn()
    await expect(
      conRateLimiterPerTenant(limitatore, metrics, 't1', azione, {
        servizio: 'FORMULARI',
        osservatore,
      })
    ).rejects.toBe(errore)
    expect(viste).toHaveLength(0)
    expect(azione).not.toHaveBeenCalled()
  })
})
