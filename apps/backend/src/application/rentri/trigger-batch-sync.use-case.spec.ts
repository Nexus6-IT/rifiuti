import { TriggerBatchSyncUseCase } from './trigger-batch-sync.use-case'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { UnitaMisura } from '../../domain/fir/value-objects/quantita'

/**
 * TriggerBatchSyncUseCase: un FIR non leggibile ha il suo motivo (non «not found»), e un FIR in
 * proposta IBRIDA (SYNCED) non si riaccoda.
 */
describe('TriggerBatchSyncUseCase', () => {
  const TENANT = 'tenant-1'
  let repo: { findByIds: jest.Mock }
  let coda: { addBatchJob: jest.Mock }
  let useCase: TriggerBatchSyncUseCase

  const nuovoFir = (): FIR =>
    FIR.create({
      produttoreId: 'p',
      rifiuto: { cerCode: '150101', quantita: 10, unitaMisura: UnitaMisura.KG },
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
    })

  beforeEach(() => {
    repo = { findByIds: jest.fn() }
    coda = { addBatchJob: jest.fn().mockResolvedValue('job-1') }
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
    useCase = new (TriggerBatchSyncUseCase as any)(repo, coda, logger)
  })

  it('motiva un FIR non leggibile con «FIR non leggibile», non con «not found»', async () => {
    const buono = nuovoFir()
    repo.findByIds.mockImplementation(async (_ids: string[], _t: string, opz: any) => {
      opz.onNonLeggibile('fir-rotto')
      return [buono]
    })

    const esito = await useCase.execute({ firIds: [buono.id, 'fir-rotto'], tenantId: TENANT })

    const rotto = esito.skippedReasons.find(r => r.firId === 'fir-rotto')
    expect(rotto?.reason).toContain('FIR non leggibile')
    expect(rotto?.reason).not.toContain('not found')
  })

  it('un id assente resta «not found or unauthorized»', async () => {
    repo.findByIds.mockResolvedValue([])
    const esito = await useCase.execute({ firIds: ['manca'], tenantId: TENANT })
    expect(esito.skippedReasons[0].reason).toBe('FIR not found or unauthorized')
  })

  it('un FIR in proposta IBRIDA (SYNCED) non si riaccoda', async () => {
    const fir = nuovoFir()
    jest.spyOn(fir, 'canSyncToRENTRI').mockReturnValue(false)
    repo.findByIds.mockResolvedValue([fir])
    const esito = await useCase.execute({ firIds: [fir.id], tenantId: TENANT })
    expect(esito.queuedCount).toBe(0)
    expect(coda.addBatchJob).not.toHaveBeenCalled()
  })
})
