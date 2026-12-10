import { Job, UnrecoverableError } from 'bullmq'
import { AuditLoggingProcessor } from './audit-logging.job'
import { TenantContext } from '../../core/context/tenant-context'

/**
 * Il processor audit-logging lavora nel contesto dell'azienda del job
 * (RLS pezzo 2c): `TenantContext` reale, il contesto è catturato nei repository simulati.
 */
describe('AuditLoggingProcessor - contesto azienda', () => {
  let processor: AuditLoggingProcessor
  let roleRepo: { save: jest.Mock }
  let auditRepo: { save: jest.Mock; accodaInCatena: jest.Mock }

  const creaJob = (data: Record<string, unknown>, type = 'role-change') =>
    ({ id: 'job-1', data: { type, data }, attemptsMade: 0 }) as unknown as Job

  const datiRuolo = (tenantId: unknown) => ({
    userId: 'u1',
    tenantId,
    oldRoleId: 'r1',
    newRoleId: 'r2',
    changedBy: 'admin',
    reason: 'test',
  })

  beforeEach(() => {
    delete process.env.CURRENT_TENANT_ID
    roleRepo = { save: jest.fn() }
    auditRepo = { save: jest.fn(), accodaInCatena: jest.fn().mockResolvedValue(undefined) }
    processor = new AuditLoggingProcessor(roleRepo as any, auditRepo as any)
  })

  it('audit-logging: ogni job nel contesto della sua azienda', async () => {
    const visti: Record<string, string | null> = {}
    roleRepo.save.mockImplementation(async (r: any) => {
      await new Promise(res => setTimeout(res, r.tenantId === 'azienda-A' ? 20 : 1))
      visti[r.tenantId] = TenantContext.getStoreTenantId()
    })

    await Promise.all([
      processor.process(creaJob(datiRuolo('azienda-A'))),
      processor.process(creaJob(datiRuolo('azienda-B'))),
    ])

    expect(visti).toEqual({ 'azienda-A': 'azienda-A', 'azienda-B': 'azienda-B' })
  })

  it('audit-logging: il tenantId con spazi arriva normalizzato nello store', async () => {
    let visto: string | null = 'non-chiamato'
    roleRepo.save.mockImplementation(async () => {
      await Promise.resolve()
      visto = TenantContext.getStoreTenantId()
    })

    await processor.process(creaJob(datiRuolo(' azienda-A ')))

    expect(visto).toBe('azienda-A')
  })

  it('audit-logging: anche il permission-check gira nel contesto', async () => {
    let visto: string | null = 'non-chiamato'
    auditRepo.accodaInCatena.mockImplementation(async () => {
      await Promise.resolve()
      visto = TenantContext.getStoreTenantId()
    })

    await processor.process(
      creaJob(
        {
          userId: 'u1',
          tenantId: 'azienda-C',
          actionAttempted: 'read',
          resourceType: 'fir',
          decision: 'ALLOW',
        },
        'permission-check'
      )
    )

    expect(visto).toBe('azienda-C')
  })

  it.each([undefined, '', '   ', null, 42])(
    'audit-logging: job senza tenantId (%p) fallisce in modo definitivo',
    async tenantId => {
      await expect(processor.process(creaJob(datiRuolo(tenantId)))).rejects.toBeInstanceOf(
        UnrecoverableError
      )
      expect(roleRepo.save).not.toHaveBeenCalled()
      expect(auditRepo.save).not.toHaveBeenCalled()
    }
  )

  it('audit-logging: job senza data fallisce in modo definitivo', async () => {
    await expect(
      processor.process({
        id: 'j',
        data: { type: 'role-change' },
        attemptsMade: 0,
      } as unknown as Job)
    ).rejects.toBeInstanceOf(UnrecoverableError)
  })

  describe('permission-check: catena hash', () => {
    const dati = {
      userId: 'u1',
      tenantId: 'azienda-C',
      actionAttempted: 'read',
      resourceType: 'fir',
      decision: 'ALLOW',
      spidFiscalCode: 'RSSMRA80A01H501U',
      sessionId: 's1',
      timestamp: '2026-12-10T10:00:00.000Z',
    }

    it('scrive con accodaInCatena e non con getLatestLog + save', async () => {
      await processor.process(creaJob(dati, 'permission-check'))

      expect(auditRepo.accodaInCatena).toHaveBeenCalledTimes(1)
      expect(auditRepo.accodaInCatena.mock.calls[0][0]).toBe('azienda-C')
      expect(auditRepo.save).not.toHaveBeenCalled()
    })

    it("la riga usa hash precedente e timestamp forniti dal repository; l'accodamento va fuori hash", async () => {
      await processor.process(creaJob(dati, 'permission-check'))

      const [, costruisci, contesto] = auditRepo.accodaInCatena.mock.calls[0]
      const preso = new Date('2026-12-10T10:00:05.000Z')
      const riga = costruisci('hash-precedente', preso)
      expect(riga.previousHash).toBe('hash-precedente')
      expect(riga.timestamp).toEqual(preso)
      expect(contesto).toEqual({ richiestoIl: '2026-12-10T10:00:00.000Z' })
    })

    it('un errore del repository con tentativi esauriti non rilancia; con tentativi residui si', async () => {
      auditRepo.accodaInCatena.mockRejectedValue(new Error('db giu'))
      await expect(processor.process(creaJob(dati, 'permission-check'))).rejects.toThrow('db giu')

      const esaurito = { id: 'j', data: { type: 'permission-check', data: dati }, attemptsMade: 3 }
      await expect(processor.process(esaurito as unknown as Job)).resolves.toBeUndefined()
    })
  })
})
