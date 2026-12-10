/**
 * Gli avvisi in app di conservazione (C9), copie RENTRI, errore d'invio SDI e sonda SDI non vanno agli utenti
 * disabilitati (H5): se l'unico ADMIN e' disabilitato il ramo «nessun ADMIN» deve scattare, non l'avviso a lui.
 */
import { AvvisiConservazioneService } from './conservazione/avvisi-conservazione.service'
import { AvvisoCopieRentri } from './rentri/aggiorna-copie-rentri.avviso'
import { ElaboraInvioSdiService } from './sdi/elabora-invio-sdi.service'
import { SondaSdiService } from './sdi/sonda-sdi.service'

const T = '11111111-2222-4333-8444-555555555555'

describe('avvisi in app: destinatari attivi', () => {
  it('conservazione C9: ADMIN e SUPER_ADMIN con disabilitatoIl NULL', async () => {
    const findMany = jest.fn().mockResolvedValue([])
    const tx: any = {
      $executeRaw: jest.fn(),
      $queryRaw: jest.fn().mockResolvedValue([{ ambiente: 'TEST', data_inizio: null }]),
      user: { findMany },
    }
    const prisma: any = { $transaction: async (fn: any) => await fn(tx) }
    const esclusioni: any = { leggi: jest.fn().mockResolvedValue(null) }
    const service = new AvvisiConservazioneService(prisma, esclusioni)
    await service.giroAzienda(T, new Date('2026-12-10T10:00:00Z'))
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: T, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
      })
    )
  })

  it('copie RENTRI: ADMIN con disabilitatoIl NULL', async () => {
    const findMany = jest.fn().mockResolvedValue([])
    const tx: any = {
      $executeRaw: jest.fn(),
      firCopiaRentri: { count: jest.fn().mockResolvedValue(1) },
      firCopiaCartaceaRentri: { count: jest.fn().mockResolvedValue(0) },
      notification: { findFirst: jest.fn().mockResolvedValue(null) },
      user: { findMany },
    }
    const prisma: any = { $transaction: async (fn: any) => await fn(tx) }
    const vista: any = {
      leggi: jest.fn().mockResolvedValue([]),
      leggiFirma: jest.fn().mockResolvedValue(null),
      salvaFirma: jest.fn(),
    }
    const a = new AvvisoCopieRentri(prisma, vista, { warn: jest.fn() })
    expect(await a.valuta(T)).toBe(0)
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: T, role: 'ADMIN', disabilitatoIl: null } })
    )
  })

  it("errore d'invio SDI: ADMIN e SUPER_ADMIN con disabilitatoIl NULL", async () => {
    const findMany = jest.fn().mockResolvedValue([])
    const prisma: any = { user: { findMany } }
    const service = new ElaboraInvioSdiService(prisma, {} as any, {} as any)
    await (service as any).avvisaAdmin(T, { id: 't1', documentoId: 'd1', nomeFile: 'f.xml' }, 'X')
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: T, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
      })
    )
  })

  it('sonda SDI: ADMIN e SUPER_ADMIN con disabilitatoIl NULL', async () => {
    const findMany = jest.fn().mockResolvedValue([])
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: 't1',
          documentoId: 'd1',
          stato: 'SCARTATA',
          nomeFile: 'f.xml',
          errore: null,
          codiciErrore: null,
        },
      ]),
      user: { findMany },
    }
    const service = new SondaSdiService(prisma)
    await service.giroAzienda(T, new Date('2026-12-10T10:00:00Z'))
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: T, role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabilitatoIl: null },
      })
    )
  })
})
