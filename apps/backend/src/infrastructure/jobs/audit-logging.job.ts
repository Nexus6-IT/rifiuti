import { Processor, WorkerHost } from '@nestjs/bullmq'
import { Logger, Inject } from '@nestjs/common'
import { Job, UnrecoverableError } from 'bullmq'
import { RoleChangeHistoryRepository } from '../../domain/identity-access/role-change-history.repository.interface'
import { RoleChangeHistory } from '../../domain/identity-access/role-change-history.entity'
import { PermissionAuditLogRepository } from '../../domain/identity-access/permission-audit-log.repository.interface'
import { PermissionAuditLog } from '../../domain/identity-access/permission-audit-log.entity'
import { TenantContext } from '../../core/context/tenant-context'

/**
 * AuditLoggingProcessor
 * T148: Asynchronous audit event logging via BullMQ
 *
 * Requirements from plan.md:
 * - <1ms overhead for command handlers
 * - Async processing in background
 * - Retry failed audit logs (max 3 retries)
 * - Log failures but don't block operations
 *
 * Job Types:
 * - 'role-change': Log role assignment/revocation to RoleChangeHistory
 * - 'permission-check': Log permission checks to PermissionAuditLog (future)
 */
@Processor('audit-logging', {
  // Fino a 10 job in parallelo. Per la catena hash di una stessa azienda `accodaInCatena` li serializza
  // con un lock advisory: i job in attesa tengono comunque una connessione del pool. Non misurato
  // come problema (tabella vuota in produzione); se compaiono errori `P2024` (pool esaurito)
  // abbassare la concurrency.
  concurrency: 10,
})
export class AuditLoggingProcessor extends WorkerHost {
  private readonly logger = new Logger(AuditLoggingProcessor.name)

  constructor(
    @Inject('RoleChangeHistoryRepository')
    private readonly roleChangeHistoryRepository: RoleChangeHistoryRepository,
    @Inject('PermissionAuditLogRepository')
    private readonly auditLogRepository: PermissionAuditLogRepository
  ) {
    super()
  }

  async process(job: Job): Promise<void> {
    const { type, data } = job.data ?? {}
    const tenantId = data?.tenantId

    // Un job senza azienda non può lavorare in un contesto: fallisce in modo
    // definitivo (UnrecoverableError: BullMQ non lo ritenta) prima di toccare il
    // database. Un retry non può far comparire un tenantId che non c'è. Guard
    // volutamente duplicato in rentri-sync.job.ts: i due worker hanno logger
    // diversi e un helper condiviso non risparmierebbe nulla.
    if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
      this.logger.error(
        `Job audit-logging senza azienda: fallimento definitivo (jobId=${job.id}, type=${type}, attemptsMade=${job.attemptsMade})`
      )
      throw new UnrecoverableError('Job audit-logging senza azienda (tenantId mancante)')
    }

    // Il lavoro gira nel contesto dell'azienda del job: da qui il PrismaService
    // imposta `app.tenant_id` per ogni operazione (RLS). `await` dentro il
    // callback: le PrismaPromise sono lazy e vanno risolte nel contesto.
    await TenantContext.run({ tenantId: tenantId.trim() }, async () => {
      switch (type) {
        case 'role-change':
          await this.processRoleChange(job, data)
          break
        case 'permission-check':
          await this.processPermissionCheck(job, data)
          break
        default:
          this.logger.warn(`Unknown audit log type: ${type}`)
      }
    })
  }

  /**
   * Process role change audit event
   */
  private async processRoleChange(job: Job, data: any): Promise<void> {
    try {
      const roleChange = RoleChangeHistory.create({
        userId: data.userId,
        tenantId: data.tenantId,
        oldRoleId: data.oldRoleId,
        newRoleId: data.newRoleId,
        changedBy: data.changedBy,
        reason: data.reason,
        timestamp: data.timestamp ? new Date(data.timestamp) : new Date(),
        effectiveDate: data.effectiveDate ? new Date(data.effectiveDate) : new Date(),
        metadata: data.metadata,
      })

      await this.roleChangeHistoryRepository.save(roleChange)

      this.logger.debug(
        `[AUDIT] Logged role change for user ${data.userId}: ${data.oldRoleId} → ${data.newRoleId}`
      )
    } catch (error) {
      this.logger.error(`Failed to process role change audit: ${error.message}`, error.stack)

      // Retry failed jobs (BullMQ will handle retry logic)
      if (job.attemptsMade < 3) {
        throw error // Will trigger retry
      }

      // After 3 retries, log and discard
      this.logger.error(
        `Discarding role change audit after 3 failed attempts: ${JSON.stringify(data)}`
      )
    }
  }

  /**
   * Process permission check audit event
   * T149: Log all permission checks (granted AND denied)
   */
  private async processPermissionCheck(job: Job, data: any): Promise<void> {
    try {
      if (!data.spidFiscalCode || !data.sessionId) {
        this.logger.warn(
          `[AUDIT] Codice fiscale o sessione mancanti nel controllo permessi: riga salvata con valore vuoto (azione=${data.actionAttempted})`
        )
      }

      // Catena hash per azienda: lettura dell'ultimo anello, timestamp e inserimento stanno in una
      // sola transaction sotto lock per azienda (worker concorrenti e piu' istanze non biforcano
      // la catena). L'istante dell'accodamento non e' piu' il timestamp della riga: va in
      // `contextAttributes.richiestoIl`, fuori dall'hash.
      await this.auditLogRepository.accodaInCatena(
        data.tenantId,
        (previousHash, timestamp) =>
          PermissionAuditLog.create({
            userId: data.userId,
            tenantId: data.tenantId,
            actionAttempted: data.actionAttempted,
            // Colonne NOT NULL (resource_type, spid_fiscal_code, session_id): un valore mancante non
            // deve far scartare la riga dopo i tentativi, quindi si normalizza qui (e l'hash lo copre).
            resourceType: data.resourceType ?? 'unknown',
            resourceId: data.resourceId,
            decision: data.decision,
            reason: data.reason,
            spidFiscalCode: data.spidFiscalCode ?? '',
            sessionId: data.sessionId ?? '',
            ipAddress: data.ipAddress,
            userAgent: data.userAgent,
            timestamp,
            previousHash,
          }),
        data.timestamp ? { richiestoIl: new Date(data.timestamp).toISOString() } : undefined
      )

      this.logger.debug(
        `[AUDIT] Logged permission check: user=${data.userId}, action=${data.actionAttempted}, decision=${data.decision}`
      )
    } catch (error) {
      this.logger.error(`Failed to process permission check audit: ${error.message}`, error.stack)

      // Retry failed jobs (BullMQ will handle retry logic)
      if (job.attemptsMade < 3) {
        throw error // Will trigger retry
      }

      // After 3 retries, log and discard
      this.logger.error(
        `Discarding permission check audit after 3 failed attempts: ${JSON.stringify(data)}`
      )
    }
  }
}
