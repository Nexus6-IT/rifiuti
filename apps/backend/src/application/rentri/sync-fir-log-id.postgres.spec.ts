import { PrismaClient } from '@prisma/client'
import { SyncFIRToRENTRIUseCase } from './sync-fir-to-rentri.use-case'
import { RENTRISyncLogRepository } from '../../infrastructure/persistence/rentri-sync-log.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { partitaIvaUnica } from '../../test-support/anagrafiche-di-test'
import { cancellaAziendeDiProva } from '../../test-support/cancella-azienda-di-prova'

/**
 * `RENTRISyncLog.id` e' una colonna `@db.Uuid`. Il use case di trasmissione generava un id
 * `<Date.now()>-<casuale>`: contro Postgres vero l'insert cadeva con 22P02 e la trasmissione
 * del FIR a RENTRI falliva. Le altre spec del use case usano un repository finto, che accetta
 * qualunque stringa: solo il database vero vede la differenza.
 */
describe('SyncFIRToRENTRIUseCase: id del log di trasmissione su Postgres reale', () => {
  let prisma: PrismaClient
  let tenantId: string
  let firId: string

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

  beforeAll(async () => {
    prisma = new PrismaClient()
    await prisma.$connect()
    const tenant = await prisma.tenant.create({
      data: { partitaIva: partitaIvaUnica(), ragioneSociale: 'Sync Log Uuid SRL', country: 'IT' },
    })
    tenantId = tenant.id
    const user = await prisma.user.create({
      data: {
        tenantId,
        keycloakId: `keycloak-synclog-${Date.now()}`,
        fiscalCode: 'RSSMRA80A01H501U',
        firstName: 'Mario',
        lastName: 'Rossi',
        email: `synclog-${Date.now()}@example.com`,
        role: 'OPERATOR',
      },
    })
    const fir = FIR.create({
      produttoreId: '11111111-1111-4111-8111-111111111111',
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatoreId: '22222222-2222-4222-8222-222222222222',
      destinatarioId: '33333333-3333-4333-8333-333333333333',
      tenantId,
      creatoDaUserId: user.id,
    })
    await new FIRPrismaRepository(prisma as any, prisma as any).save(fir)
    firId = fir.id
  })

  afterAll(async () => {
    if (tenantId) {
      await prisma.rENTRISyncLog.deleteMany({ where: { tenantId } })
      await prisma.fIR.deleteMany({ where: { tenantId } })
      await prisma.user.deleteMany({ where: { tenantId } })
      await cancellaAziendeDiProva(prisma, tenantId)
    }
    await prisma.$disconnect()
  })

  it('il log creato dal use case si scrive davvero e ha un id UUID', async () => {
    const useCase = new SyncFIRToRENTRIUseCase(
      {} as any,
      {} as any,
      new RENTRISyncLogRepository(prisma),
      {} as any,
      { setContext: jest.fn() } as any,
      {} as any
    )
    const fir = { id: firId, tenantId, rentriSyncStatus: { getAttempts: () => 0 } }

    const log = await (useCase as any).createSyncLog(fir, Date.now(), { prova: true })

    expect(log.id).toMatch(UUID)
    const riga = await prisma.rENTRISyncLog.findUnique({ where: { id: log.id } })
    expect(riga).toMatchObject({ firId, tenantId, status: 'PENDING', attempt: 1 })
  })

  it('il repository rifiuta un id nel vecchio formato (documenta il vincolo)', async () => {
    const repo = new RENTRISyncLogRepository(prisma)
    const idVecchio = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    await expect(
      repo.createPending({ id: idVecchio, firId, tenantId, attempt: 1, requestPayload: '{}' })
    ).rejects.toThrow()
  })
})
