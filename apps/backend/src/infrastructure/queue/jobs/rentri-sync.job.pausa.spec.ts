import { DelayedError, Job } from 'bullmq'
import { RENTRISyncJobProcessor } from './rentri-sync.job'
import { RINVIO_BASE_MS, RINVIO_JITTER_MS } from '../../rentri/disponibilita/pausa-per-servizio'
import type { StatoEnte } from '../../../domain/rentri/continuita/codici'

/** K7: il processor del sync rimanda i job con l'ente in pausa, senza contarli come tentativo. */
describe('RENTRISyncJobProcessor - pausa per servizio (K7)', () => {
  let syncUseCase: { execute: jest.Mock }
  let disponibilita: { leggiStato: jest.Mock }
  let processor: RENTRISyncJobProcessor

  const logger: any = {
    setContext: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  }

  const jobFinto = () =>
    ({
      id: 'job-k7',
      name: 'rentri-sync',
      data: { type: 'single', firId: 'f1', tenantId: 't1' },
      attemptsMade: 2,
      updateProgress: jest.fn(),
      moveToDelayed: jest.fn().mockResolvedValue(undefined),
      moveToFailed: jest.fn(),
    }) as unknown as Job & { moveToDelayed: jest.Mock }

  const statoFormulari = (stato: StatoEnte, dal: Date | null = null) =>
    disponibilita.leggiStato.mockResolvedValue({ stato, dal })

  beforeEach(() => {
    jest.clearAllMocks()
    syncUseCase = { execute: jest.fn().mockResolvedValue({ success: true }) }
    disponibilita = { leggiStato: jest.fn() }
    processor = new RENTRISyncJobProcessor(
      { get: jest.fn() } as any,
      logger,
      { firSyncDuration: { observe: jest.fn() } } as any,
      syncUseCase as any,
      {} as any,
      { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) } as any,
      disponibilita as any
    )
  })

  it.each<[StatoEnte]>([['NON_DISPONIBILE'], ['IN_RIPRESA']])(
    "%s: il job e' rimandato con ritardo e jitter (DelayedError), il sync non parte, attemptsMade invariato",
    async stato => {
      statoFormulari(stato)
      const job = jobFinto()
      const prima = Date.now()

      const errore = await (processor as any).processJob(job, 'tok').catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(DelayedError)
      expect(syncUseCase.execute).not.toHaveBeenCalled()
      expect(job.moveToDelayed).toHaveBeenCalledTimes(1)
      const [quando, token] = job.moveToDelayed.mock.calls[0]
      expect(token).toBe('tok')
      expect(quando).toBeGreaterThanOrEqual(prima + RINVIO_BASE_MS)
      expect(quando).toBeLessThanOrEqual(Date.now() + RINVIO_BASE_MS + RINVIO_JITTER_MS)
      expect(job.attemptsMade).toBe(2)
      expect(job.moveToFailed).not.toHaveBeenCalled()
    }
  )

  it.each<[StatoEnte]>([['OPERATIVO'], ['LENTO'], ['SCONOSCIUTO']])(
    '%s: il job gira come oggi',
    async stato => {
      statoFormulari(stato, new Date(0))
      const job = jobFinto()
      await (processor as any).processJob(job, 'tok')
      expect(syncUseCase.execute).toHaveBeenCalledTimes(1)
      expect(job.moveToDelayed).not.toHaveBeenCalled()
    }
  )

  it('legge lo stato del servizio FORMULARI', async () => {
    statoFormulari('OPERATIVO')
    await (processor as any).processJob(jobFinto(), 'tok')
    expect(disponibilita.leggiStato).toHaveBeenCalledWith('FORMULARI')
  })

  it("Redis giu' (lettura che rifiuta): il job gira, niente pausa", async () => {
    disponibilita.leggiStato.mockRejectedValue(new Error('redis'))
    await (processor as any).processJob(jobFinto(), 'tok')
    expect(syncUseCase.execute).toHaveBeenCalledTimes(1)
  })
})
