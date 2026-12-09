import { Injectable, OnModuleInit, Optional } from '@nestjs/common'
import { Worker, Job, UnrecoverableError, DelayedError } from 'bullmq'
import { ConfigService } from '@nestjs/config'
import { LoggerService } from '../../../core/logger/logger.service'
import { MetricsService } from '../../../core/metrics/metrics.service'
import { SyncFIRToRENTRIUseCase } from '../../../application/rentri/sync-fir-to-rentri.use-case'
import { RENTRISyncQueue } from '../rentri-sync.queue'
import { ModuliAttiviService } from '../../../application/admin/moduli-attivi.service'
import { MODULO_NON_ATTIVO } from '../../../core/context/modulo-non-attivo-errore'
import { TenantContext } from '../../../core/context/tenant-context'
import { FirBloccatoAllInvioError } from '../../../domain/fir/guardia-invio-rentri'
import { DisponibilitaRentriService } from '../../rentri/disponibilita/disponibilita-rentri.service'
import { pausaPerServizio, ritardoRinvioMs } from '../../rentri/disponibilita/pausa-per-servizio'

/**
 * RENTRI Sync Job Processor
 *
 * BullMQ worker that processes RENTRI sync jobs.
 * Executes the SyncFIRToRENTRIUseCase for each job.
 *
 * Job Types:
 * - sync-fir: Single FIR synchronization
 * - sync-batch: Batch FIR synchronization
 *
 * Retry Strategy:
 * - Configured in queue: 5 attempts with exponential backoff
 * - Base delay: 60 seconds
 * - Backoff multiplier: 2^attempt
 * - Max backoff: Capped at use case level (60 minutes)
 *
 * Error Handling:
 * - Validation errors: Not retried (permanent failure)
 * - API errors: Retried with backoff
 * - Timeout errors: Retried with backoff
 */
@Injectable()
export class RENTRISyncJobProcessor implements OnModuleInit {
  private worker: Worker

  constructor(
    private readonly configService: ConfigService,
    private readonly logger: LoggerService,
    private readonly metrics: MetricsService,
    private readonly syncFIRUseCase: SyncFIRToRENTRIUseCase,
    private readonly rentriSyncQueue: RENTRISyncQueue,
    private readonly moduli: ModuliAttiviService,
    // K7: stato dell'ente per servizio. Opzionale: senza, nessuna pausa (comportamento di prima).
    @Optional() private readonly disponibilita?: DisponibilitaRentriService
  ) {
    this.logger.setContext('RENTRISyncJobProcessor')
  }

  /**
   * Initialize BullMQ worker on module init
   */
  async onModuleInit() {
    const redisHost = this.configService.get<string>('REDIS_HOST') || 'localhost'
    const redisPort = this.configService.get<number>('REDIS_PORT') || 6379
    const redisPassword = this.configService.get<string>('REDIS_PASSWORD')

    this.worker = new Worker(
      'rentri-sync',
      async (job: Job, token?: string) => this.processJob(job, token),
      {
        connection: {
          host: redisHost,
          port: redisPort,
          password: redisPassword,
        },
        concurrency: this.configService.get<number>('RENTRI_SYNC_CONCURRENCY') || 5,
        limiter: {
          max: 10, // Max 10 jobs per interval
          duration: 1000, // 1 second interval
        },
      }
    )

    // Setup event listeners
    this.setupEventListeners()

    this.logger.info('RENTRI sync job processor initialized', {
      redisHost,
      redisPort,
      concurrency: 5,
    })
  }

  /**
   * Process a job
   */
  private async processJob(job: Job, token?: string): Promise<any> {
    const { type, firId, firIds, tenantId, correlationId } = job.data

    this.logger.info('Processing RENTRI sync job', {
      jobId: job.id,
      type,
      firId,
      firIds,
      tenantId,
      correlationId,
      attemptsMade: job.attemptsMade,
    })

    // Un job senza azienda non può lavorare in un contesto: fallisce in modo
    // definitivo (UnrecoverableError: BullMQ non lo ritenta) prima di toccare
    // il database. Un retry non può far comparire un tenantId che non c'è.
    if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
      this.logger.error(
        'Job RENTRI sync senza azienda: fallimento definitivo',
        new Error('tenantId mancante nel job'),
        { jobId: job.id, type, attemptsMade: job.attemptsMade }
      )
      throw new UnrecoverableError('Job RENTRI sync senza azienda (tenantId mancante)')
    }

    // Il modulo puo' essere stato tolto dopo l'accodamento (o fra un retry e l'altro): un job gia'
    // in coda non deve parlare con RENTRI e non si ripete. Un errore del database qui e' normale.
    const moduli = await this.moduli.moduliAttivi(tenantId.trim())
    if (!moduli.includes('rentri')) {
      this.logger.warn('Job RENTRI sync scartato: modulo rentri non attivo', {
        jobId: job.id,
        type,
        tenantId,
      })
      throw new UnrecoverableError(
        `${MODULO_NON_ATTIVO}: il modulo rentri non e' attivo per l'azienda del job`
      )
    }

    // K7: con il servizio dei formulari in pausa (ente NON_DISPONIBILE o IN_RIPRESA) il job non parla con
    // l'ente: si rimanda con ritardo e jitter. `moveToDelayed` + `DelayedError` e' l'API di BullMQ 5 per
    // spostare il job in `delayed` senza passare da un fallimento: `attemptsMade` non cambia, quindi il
    // job non consuma i suoi 5 tentativi. Gli altri stati (OPERATIVO, LENTO, SCONOSCIUTO) non cambiano nulla.
    const pausa = await pausaPerServizio(this.disponibilita, 'FORMULARI')
    if (pausa.inPausa) {
      const ritardoMs = ritardoRinvioMs()
      this.logger.info('Job RENTRI sync rimandato: ente in pausa', {
        jobId: job.id,
        type,
        tenantId,
        stato: pausa.stato,
        ritardoMs,
        attemptsMade: job.attemptsMade,
      })
      await job.moveToDelayed(Date.now() + ritardoMs, token)
      throw new DelayedError()
    }

    try {
      // Il lavoro gira nel contesto dell'azienda del job: da qui il PrismaService
      // imposta `app.tenant_id` per ogni operazione (RLS). `await` dentro il
      // callback: le PrismaPromise sono lazy e vanno risolte nel contesto.
      return await TenantContext.run({ tenantId: tenantId.trim() }, async () => {
        if (type === 'single') {
          return await this.processSingleSync(job)
        } else if (type === 'batch') {
          return await this.processBatchSync(job)
        } else {
          throw new Error(`Unknown job type: ${type}`)
        }
      })
    } catch (error: any) {
      this.logger.error('Job processing failed', error, {
        jobId: job.id,
        type,
        firId,
        tenantId,
        attemptsMade: job.attemptsMade,
      })

      // Increment failure metric
      // TODO: rentriSyncJobsFailed metric doesn't exist in MetricsService
      // this.metrics.rentriSyncJobsFailed.inc({
      //   tenant_id: tenantId,
      //   job_type: type,
      // });

      // Fase 3 (D4): un job per un FIR importato (coda sporca) e' un rifiuto definitivo, senza POST
      // e senza nuovi tentativi: BullMQ non lo ritenta.
      if (error instanceof FirBloccatoAllInvioError) {
        throw new UnrecoverableError(error.message)
      }

      // Check if this is a validation error (should not retry)
      if (this.isValidationError(error)) {
        this.logger.warn('Validation error - marking job as failed without retry', {
          jobId: job.id,
          error: error.message,
        })

        // Move job to failed queue without retry
        await job.moveToFailed(new Error(`Validation error: ${error.message}`), '0', false)
        return
      }

      // For other errors, let BullMQ handle retry with exponential backoff
      throw error
    }
  }

  /**
   * Process single FIR sync
   */
  private async processSingleSync(job: Job): Promise<SyncJobResult> {
    // Un eventuale `confermaNuovaTrasmissione` rimasto nel data di un job
    // vecchio si ignora: la riapertura si consuma nel controller, mai qui, così
    // un retry non può riaprire una trasmissione ferma per verifica.
    const { firId, tenantId, correlationId, richiedeConferma } = job.data
    const startTime = Date.now()

    try {
      // Update job progress
      await job.updateProgress(10)

      // Execute sync use case. `richiedeConferma` (modalità IBRIDA, v.
      // TrasmettiFIRSecondoModalitaUseCase) passa un'opzione esplicita in
      // più solo quando serve: i job esistenti (trigger manuale/batch, senza
      // il campo) mantengono l'invocazione a 3 argomenti.
      const result = richiedeConferma
        ? await this.syncFIRUseCase.execute(firId, tenantId, correlationId, { richiedeConferma })
        : await this.syncFIRUseCase.execute(firId, tenantId, correlationId)

      const duration = Date.now() - startTime

      // Il use case non rilancia mai per un errore RENTRI (rete/timeout,
      // 403/429/423/5xx dal client): restituisce sempre un risultato con
      // `willRetry` esplicito. Un fallimento retry-abile (willRetry: true —
      // es. tentativi di resilienza del client esauriti su un errore
      // transitorio) deve però far ritentare anche il JOB con il backoff
      // esponenziale della coda (v. RENTRISyncQueue): per questo si rilancia
      // qui, così il catch di processJob lo tratta come errore "da BullMQ".
      // Un fallimento definitivo (willRetry: false — es. 403, o esito
      // negativo della transazione) NON viene rilanciato: il job si
      // considera concluso, senza nuovi tentativi.
      // Un altro job possiede la prenotazione della trasmissione: qui non è
      // stato fatto nulla e non c'è nulla da ritentare (ci pensa l'altro job o,
      // se si è interrotto, la ripresa periodica delle trasmissioni sospese).
      if (result.giaInCorso === true) {
        this.logger.info('Trasmissione RENTRI già in corso su un altro job, nessuna azione', {
          jobId: job.id,
          firId,
          tenantId,
        })
        return {
          jobId: job.id as string,
          type: 'single',
          success: false,
          firId,
          duration,
        }
      }

      if (!result.success && result.willRetry) {
        // Il catch sottostante registra già la metrica di durata e logga
        // l'errore prima di rilanciare verso BullMQ.
        throw new Error(result.error || 'RENTRI sync fallita, in attesa di un nuovo tentativo')
      }

      await job.updateProgress(100)

      // Record success metric using firSyncDuration
      this.metrics.firSyncDuration.observe({ tenant_id: tenantId }, duration / 1000)

      this.logger.info('Single FIR sync completed', {
        jobId: job.id,
        firId,
        tenantId,
        success: result.success,
        protocolNumber: result.protocolNumber,
        duration,
      })

      return {
        jobId: job.id as string,
        type: 'single',
        success: result.success,
        firId,
        protocolNumber: result.protocolNumber,
        duration,
      }
    } catch (error: any) {
      const duration = Date.now() - startTime

      this.metrics.firSyncDuration.observe({ tenant_id: tenantId }, duration / 1000)

      throw error
    }
  }

  /**
   * Process batch FIR sync
   */
  private async processBatchSync(job: Job): Promise<SyncJobResult> {
    const { firIds, tenantId, correlationId } = job.data
    const startTime = Date.now()

    const results: Array<{ firId: string; success: boolean; error?: string }> = []
    const total = firIds.length
    let successCount = 0
    let failureCount = 0

    this.logger.info('Starting batch sync', {
      jobId: job.id,
      totalFIRs: total,
      tenantId,
    })

    try {
      for (let i = 0; i < firIds.length; i++) {
        const firId = firIds[i]

        // Update progress
        const progress = Math.floor(((i + 1) / total) * 100)
        await job.updateProgress(progress)

        try {
          const result = await this.syncFIRUseCase.execute(firId, tenantId, correlationId)

          results.push({
            firId,
            success: result.success,
          })

          if (result.success) {
            successCount++
          } else {
            failureCount++
          }

          this.logger.info('Batch item processed', {
            jobId: job.id,
            firId,
            success: result.success,
            progress: `${i + 1}/${total}`,
          })
        } catch (error: any) {
          failureCount++
          results.push({
            firId,
            success: false,
            error: error.message,
          })

          this.logger.error('Batch item failed', error, {
            jobId: job.id,
            firId,
            progress: `${i + 1}/${total}`,
          })

          // Continue with next FIR even if one fails
        }
      }

      const duration = Date.now() - startTime

      // Record batch metric
      // TODO: rentriSyncBatchCompleted metric doesn't exist in MetricsService
      // this.metrics.rentriSyncBatchCompleted.inc({
      //   tenant_id: tenantId,
      // });

      this.logger.info('Batch sync completed', {
        jobId: job.id,
        tenantId,
        total,
        successCount,
        failureCount,
        duration,
      })

      return {
        jobId: job.id as string,
        type: 'batch',
        success: failureCount === 0,
        total,
        successCount,
        failureCount,
        results,
        duration,
      }
    } catch (error: any) {
      const duration = Date.now() - startTime

      this.logger.error('Batch sync failed', error, {
        jobId: job.id,
        tenantId,
        total,
        processed: results.length,
        duration,
      })

      throw error
    }
  }

  /**
   * Check if error is a validation error (should not retry)
   */
  private isValidationError(error: any): boolean {
    const validationErrorMessages = [
      'RENTRI_SYNC_REQUIRES_COMPLETED_FIR',
      'ALREADY_SYNCED_TO_RENTRI',
      'BUSINESS_RULE_VIOLATION',
      'VALIDATION_ERROR',
    ]

    return validationErrorMessages.some(
      msg => error.message?.includes(msg) || error.code?.includes(msg)
    )
  }

  /**
   * Setup worker event listeners
   */
  private setupEventListeners(): void {
    this.worker.on('completed', (job: Job, result: any) => {
      this.logger.info('Job completed', {
        jobId: job.id,
        type: job.data.type,
        tenantId: job.data.tenantId,
        result,
      })

      // Record completion metric
      // TODO: rentriSyncJobsCompleted metric doesn't exist in MetricsService
      // this.metrics.rentriSyncJobsCompleted.inc({
      //   tenant_id: job.data.tenantId,
      //   job_type: job.data.type,
      // });
    })

    this.worker.on('failed', (job: Job | undefined, error: Error) => {
      if (!job) {
        this.logger.error('Job failed without job data', error)
        return
      }

      this.logger.error('Job failed', error, {
        jobId: job.id,
        type: job.data.type,
        tenantId: job.data.tenantId,
        attemptsMade: job.attemptsMade,
        failedReason: job.failedReason,
      })

      // Metric already recorded in processJob
    })

    this.worker.on('active', (job: Job) => {
      this.logger.debug('Job started', {
        jobId: job.id,
        type: job.data.type,
        tenantId: job.data.tenantId,
      })

      // Record active job metric
      // TODO: rentriSyncActiveJobs metric doesn't exist in MetricsService
      // this.metrics.rentriSyncActiveJobs.set(
      //   { tenant_id: job.data.tenantId },
      //   1,
      // );
    })

    this.worker.on('stalled', (jobId: string) => {
      this.logger.warn('Job stalled', { jobId })
    })

    this.worker.on('error', (error: Error) => {
      this.logger.error('Worker error', error)
    })
  }

  /**
   * Graceful shutdown
   */
  async onModuleDestroy() {
    if (this.worker) {
      await this.worker.close()
      this.logger.info('RENTRI sync worker closed')
    }
  }
}

/**
 * Job Result Interface
 */
export interface SyncJobResult {
  jobId: string
  type: 'single' | 'batch'
  success: boolean
  firId?: string
  protocolNumber?: string
  total?: number
  successCount?: number
  failureCount?: number
  results?: Array<{ firId: string; success: boolean; error?: string }>
  duration: number
}
