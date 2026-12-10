import { Injectable } from '@nestjs/common'
import { LoggerService } from '../../core/logger/logger.service'
import { FIR, FIRStato } from '../../domain/fir/aggregates/fir.aggregate'
import { IFIRRepository } from '../../domain/fir/repositories/fir-repository.interface'
import { RENTRISyncQueue } from '../../infrastructure/queue/rentri-sync.queue'

/**
 * Trigger Batch Sync Use Case
 *
 * Queues multiple FIRs for RENTRI synchronization in batch.
 * Useful for:
 * - Manual bulk sync operations
 * - Retry failed syncs
 * - Scheduled batch processing
 */
@Injectable()
export class TriggerBatchSyncUseCase {
  constructor(
    // Interfaccia di dominio: iniettata via useFactory in RentriSyncModule
    // (v. commento gemello in SyncFIRToRENTRIUseCase).
    private readonly firRepository: IFIRRepository,
    private readonly rentriSyncQueue: RENTRISyncQueue,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('TriggerBatchSyncUseCase')
  }

  /**
   * Trigger batch sync for multiple FIRs
   */
  async execute(params: {
    firIds: string[]
    tenantId: string
    priority?: 'low' | 'normal' | 'high'
  }): Promise<BatchSyncResult> {
    const { firIds, tenantId, priority = 'normal' } = params

    this.logger.info(`Triggering batch sync for ${firIds.length} FIRs`, {
      tenantId,
      firCount: firIds.length,
      priority,
    })

    const results = {
      totalCount: firIds.length,
      queuedCount: 0,
      skippedCount: 0,
      skippedReasons: [] as Array<{ firId: string; reason: string }>,
      batchJobId: null as string | null,
    }

    // Validate all FIRs exist and belong to tenant
    const nonLeggibili = new Set<string>()
    const firs = await this.firRepository.findByIds(firIds, tenantId, {
      onNonLeggibile: id => nonLeggibili.add(id),
    })

    if (firs.length !== firIds.length) {
      const foundIds = firs.map((f: FIR) => f.id)
      const missingIds = firIds.filter(id => !foundIds.includes(id))

      for (const missingId of missingIds) {
        results.skippedCount++
        results.skippedReasons.push({
          firId: missingId,
          reason: nonLeggibili.has(missingId)
            ? "FIR non leggibile: segnalato all'assistenza"
            : 'FIR not found or unauthorized',
        })
      }
    }

    // Filter FIRs that can be synced
    const syncableFIRs: FIR[] = []
    for (const fir of firs) {
      if (fir.canSyncToRENTRI()) {
        syncableFIRs.push(fir)
      } else {
        results.skippedCount++
        results.skippedReasons.push({
          firId: fir.id,
          reason: this.getSkipReason(fir),
        })
      }
    }

    // Queue sync jobs
    if (syncableFIRs.length > 0) {
      const batchJobId = await this.rentriSyncQueue.addBatchJob({
        firIds: syncableFIRs.map((f: FIR) => f.id),
        tenantId,
        priority,
      })

      results.queuedCount = syncableFIRs.length
      results.batchJobId = batchJobId

      this.logger.info(`Batch sync queued`, {
        batchJobId,
        queuedCount: results.queuedCount,
        skippedCount: results.skippedCount,
      })
    }

    return results
  }

  /**
   * Get reason why FIR was skipped
   */
  private getSkipReason(fir: FIR): string {
    if (fir.bloccatoInvio) {
      return 'FIR importato: invio a RENTRI bloccato fino alla riconciliazione'
    }

    if (fir.continuitaPeriodoId) {
      return 'FIR emesso in continuità RENTRI: cartaceo, non si trasmette in digitale'
    }

    const statoEmesso =
      fir.stato === FIRStato.EMESSO ||
      fir.stato === FIRStato.IN_TRANSITO ||
      fir.stato === FIRStato.CONSEGNATO

    if (!statoEmesso) {
      return `Non ancora emesso (stato: ${fir.stato})`
    }

    if (fir.rentriNumeroFir) {
      return 'Already synced'
    }

    if (fir.rentriSyncStatus.getStatus() === 'SYNCED') {
      return 'Already synced'
    }

    if (fir.rentriSyncStatus.getStatus() === 'PERMANENTLY_FAILED') {
      return 'Permanently failed - manual intervention required'
    }

    return 'Cannot sync'
  }
}

export interface BatchSyncResult {
  totalCount: number
  queuedCount: number
  skippedCount: number
  skippedReasons: Array<{ firId: string; reason: string }>
  batchJobId: string | null
}
