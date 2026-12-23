/**
 * Gli avvisi in app RENTRI (stato dell'ente, riallineamento) vanno agli ADMIN e SUPER_ADMIN ATTIVI dell'azienda
 * (H5): mai a un utente disabilitato, e gli stessi due ruoli per entrambi (scelta del 10/12).
 */
import { AvvisiStatoEnteService } from './stato-ente/avvisi-stato-ente.service'
import { AvvisiRiallineamentoService } from './continuita/riallineamento/avvisi-riallineamento.service'

const T = '11111111-2222-4333-8444-555555555555'

describe('avvisi RENTRI: destinatari attivi', () => {
  it('promemoria di continuita: ADMIN e SUPER_ADMIN con disabilitatoIl NULL', async () => {
    const findMany = jest.fn().mockResolvedValue([])
    const prisma: any = { user: { findMany }, notification: { findMany, createMany: jest.fn() } }
    const sistema: any = {
      rentriContinuitaPeriodo: {
        findMany: jest.fn().mockResolvedValue([{ id: 'p1', tenantId: T, apertoIl: new Date(0) }]),
      },
    }
    const service = new AvvisiStatoEnteService(sistema, prisma, {} as any, {} as any)
    await service.promemoriaContinuita(new Date('2026-12-10T10:00:00Z'))
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: T, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
      })
    )
  })

  it('avviso di nascita dell elenco di riallineamento: ADMIN e SUPER_ADMIN attivi', async () => {
    const userFindMany = jest.fn().mockResolvedValue([])
    const tx: any = { $executeRaw: jest.fn(), user: { findMany: userFindMany } }
    const prisma: any = { $transaction: async (fn: any) => await fn(tx) }
    const service = new AvvisiRiallineamentoService(prisma, {} as any, {} as any)
    await service.nascitaElenco(T, 'periodo-1', 2)
    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: T, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
      })
    )
  })
})
