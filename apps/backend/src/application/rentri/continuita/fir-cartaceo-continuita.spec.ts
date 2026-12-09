/**
 * K6b (Q2): un FIR emesso in continuita' resta cartaceo per sempre. A periodo CHIUSO (nessun periodo aperto, nessun
 * servizio di continuita') i percorsi che creano il formulario digitale lo rifiutano o non accodano nulla; gli
 * adempimenti dovuti per un cartaceo restano permessi.
 */
import { FIR } from '../../../domain/fir/aggregates/fir.aggregate'
import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'
import { FirCartaceoContinuitaError } from '../../../domain/fir/guardia-invio-rentri'
import { SyncFIRToRENTRIUseCase } from '../sync-fir-to-rentri.use-case'
import { TrasmettiFIRSecondoModalitaUseCase } from '../trasmetti-fir-secondo-modalita.use-case'
import { TriggerBatchSyncUseCase } from '../trigger-batch-sync.use-case'

const TENANT = 'tenant-1'

function firCartaceo(cartaceo = true): FIR {
  const fir = FIR.create({
    produttoreId: 'produttore-1',
    tenantId: TENANT,
    rifiuto: { cerCode: '13 02 05*', quantita: 120, unitaMisura: UnitaMisura.KG },
    trasportatoreId: 'trasportatore-1',
    destinatarioId: 'destinatario-1',
  })
  fir.emetti('FIR-2026-000001', {
    firmatario: 'Mario Rossi',
    timestamp: new Date(),
    certificato: 'firma',
    userId: 'user-1',
    documentHash: 'h1',
    certificateHash: 'h2',
  } as any)
  if (cartaceo) Object.assign(fir, { _continuitaPeriodoId: 'periodo-chiuso' })
  return fir
}

const logger = () => ({
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
})

describe('K6b: FIR cartaceo di continuita, periodo chiuso', () => {
  it('SyncFIRToRENTRI: FirCartaceoContinuitaError prima di costruire il corpo, zero chiamate al client', async () => {
    const fir = firCartaceo()
    const repo = {
      findById: jest.fn().mockResolvedValue(fir),
      save: jest.fn(),
      prenotaTrasmissioneRentri: jest.fn().mockResolvedValue(true),
    }
    const client = { creaFormulario: jest.fn(), attendiEsito: jest.fn() }
    const costruisci = { costruisci: jest.fn() }
    const syncLog = { createPending: jest.fn(), save: jest.fn() }
    const useCase = new SyncFIRToRENTRIUseCase(
      repo as any,
      client as any,
      syncLog as any,
      { publish: jest.fn() } as any,
      logger() as any,
      costruisci as any
    )
    await expect(useCase.execute(fir.id, TENANT)).rejects.toBeInstanceOf(FirCartaceoContinuitaError)
    expect(client.creaFormulario).not.toHaveBeenCalled()
    expect(costruisci.costruisci).not.toHaveBeenCalled()
    expect(repo.prenotaTrasmissioneRentri).not.toHaveBeenCalled()
    expect(repo.save).not.toHaveBeenCalled()
  })

  describe('TrasmettiFIRSecondoModalita (nessun job)', () => {
    const costruisci = (fir: FIR, modalita: string, certificato = true) => {
      const coda = { addSyncJob: jest.fn().mockResolvedValue('job') }
      const repo = { findById: jest.fn().mockResolvedValue(fir), save: jest.fn() }
      const useCase = new TrasmettiFIRSecondoModalitaUseCase(
        {
          getForTenant: jest
            .fn()
            .mockResolvedValue({ modalitaLegame: modalita, certificatoConfigurato: certificato }),
        } as any,
        coda as any,
        repo as any,
        logger() as any,
        { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) } as any
      )
      return { useCase, coda, repo }
    }

    it.each(['AUTOMATICA', 'IBRIDA'])(
      '%s: motivo FIR_CARTACEO_CONTINUITA, niente in coda, niente esito scritto',
      async modalita => {
        const fir = firCartaceo()
        const { useCase, coda, repo } = costruisci(fir, modalita)
        const esito = await useCase.eseguiSeAutomatica({ firId: fir.id, tenantId: TENANT })
        expect(esito).toEqual({ avviata: false, motivo: 'FIR_CARTACEO_CONTINUITA' })
        expect(coda.addSyncJob).not.toHaveBeenCalled()
        expect(repo.save).not.toHaveBeenCalled()
      }
    )

    it('MANUALE: nulla in coda come sempre (motivo MANUALE)', async () => {
      const fir = firCartaceo()
      const { useCase, coda } = costruisci(fir, 'MANUALE')
      const esito = await useCase.eseguiSeAutomatica({ firId: fir.id, tenantId: TENANT })
      expect(esito).toEqual({ avviata: false, motivo: 'MANUALE' })
      expect(coda.addSyncJob).not.toHaveBeenCalled()
    })

    it('AUTOMATICA senza certificato: nessun esito «certificato mancante» scritto sul cartaceo', async () => {
      const fir = firCartaceo()
      const { useCase, repo } = costruisci(fir, 'AUTOMATICA', false)
      const esito = await useCase.eseguiSeAutomatica({ firId: fir.id, tenantId: TENANT })
      expect(esito.motivo).toBe('FIR_CARTACEO_CONTINUITA')
      expect(repo.save).not.toHaveBeenCalled()
    })

    it('un FIR ordinario si accoda come sempre', async () => {
      const fir = firCartaceo(false)
      const { useCase, coda } = costruisci(fir, 'AUTOMATICA')
      const esito = await useCase.eseguiSeAutomatica({ firId: fir.id, tenantId: TENANT })
      expect(esito.avviata).toBe(true)
      expect(coda.addSyncJob).toHaveBeenCalledTimes(1)
    })
  })

  it('TriggerBatchSync: il cartaceo e saltato con un motivo chiaro, gli altri si accodano', async () => {
    const ordinari = [firCartaceo(false), firCartaceo(false)]
    const cartaceo = firCartaceo()
    const firs = [ordinari[0], cartaceo, ordinari[1]]
    const coda = { addBatchJob: jest.fn().mockResolvedValue('batch-1') }
    const useCase = new TriggerBatchSyncUseCase(
      { findByIds: jest.fn().mockResolvedValue(firs) } as any,
      coda as any,
      logger() as any
    )
    const esito = await useCase.execute({ firIds: firs.map(f => f.id), tenantId: TENANT })
    expect(esito.queuedCount).toBe(2)
    expect(esito.skippedReasons).toEqual([
      expect.objectContaining({
        firId: cartaceo.id,
        reason: expect.stringContaining('continuità'),
      }),
    ])
    expect(coda.addBatchJob.mock.calls[0][0].firIds).not.toContain(cartaceo.id)
  })
})
