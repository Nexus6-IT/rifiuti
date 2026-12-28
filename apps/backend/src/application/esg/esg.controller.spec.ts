import { ForbiddenException } from '@nestjs/common'
import { EsgController } from './esg.controller'

/**
 * EsgController riceveva già l'azienda attiva dal `CurrentUser` di `auth/decorators` (il valore
 * selezionato, non quello del token): questi test sono una guardia contro regressioni, non la
 * prova di un difetto trovato.
 */
describe('EsgController — azienda selezionata', () => {
  const req = { tenantId: 'B', user: { id: 'u1', tenantId: 'A', role: 'ADMIN' } }
  let service: { getEnvironmentalReport: jest.Mock }
  let controller: EsgController

  beforeEach(() => {
    service = { getEnvironmentalReport: jest.fn().mockResolvedValue({}) }
    controller = new EsgController(service as any)
  })

  it("report: usa l'azienda selezionata (non quella del token)", async () => {
    await controller.getReport(req, '2026-01-01', '2026-02-01')

    expect(service.getEnvironmentalReport).toHaveBeenCalledWith('B', {
      startDate: new Date('2025-12-31T23:00:00.000Z'),
      endDate: new Date('2026-02-01T22:59:59.999Z'),
    })
  })

  it("periodo: giorni di Roma, con l'ultimo giorno compreso anche con l'ora legale", async () => {
    await controller.getReport(req, '2026-07-01', '2026-07-31')

    expect(service.getEnvironmentalReport).toHaveBeenCalledWith('B', {
      startDate: new Date('2026-06-30T22:00:00.000Z'),
      endDate: new Date('2026-07-31T21:59:59.999Z'),
    })
  })

  it('senza azienda determinabile: 403, nessuna lettura', async () => {
    await expect(controller.getReport({ user: { id: 'u1' } })).rejects.toBeInstanceOf(
      ForbiddenException
    )
    expect(service.getEnvironmentalReport).not.toHaveBeenCalled()
  })
})
