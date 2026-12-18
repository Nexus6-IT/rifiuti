import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { HttpModule } from '@nestjs/axios'
import { AuthModule } from '../../../auth/auth.module'
import { RuoloEffettivoModule } from '../../../api/me/ruolo-effettivo.module'
import { RentriStatoEnteController } from '../../../api/rentri/rentri-stato-ente.controller'
import { RedisConfig } from '../../../infrastructure/cache/redis.config'
import { RentriSondaEnteJob } from '../../../infrastructure/jobs/rentri-sonda-ente.job'
import { BullModule } from '@nestjs/bullmq'
import { AUDIT_QUEUE_JOB_OPTIONS } from '../../../infrastructure/jobs/audit-queue.options'
import { PrismaModule } from '../../../infrastructure/persistence/prisma.module'
import { RentriModule } from '../../../infrastructure/rentri/rentri.module'
import { RentriStatusClient } from '../../../infrastructure/rentri/rentri-status.client'
import { ModuliAttiviModule } from '../../admin/moduli-attivi.module'
import { LoggerModule } from '../../../core/logger/logger.module'
import { TemplateService } from '../../../infrastructure/email/template.service'
import { DestinatariAdminAziendaService } from '../../notifications/destinatari-admin-azienda'
import { NotificationsModule } from '../../notifications/notifications.module'
import { AvvisiEmailStatoEnteService } from './avvisi-email-stato-ente.service'
import {
  AVVISI_EMAIL_STATO_ENTE_STORE,
  AvvisiEmailStoreProvider,
} from './avvisi-email-stato-ente.store'
import { AvvisiStatoEnteService } from './avvisi-stato-ente.service'
import { DichiaraDisservizioUseCase } from './dichiara-disservizio.use-case'
import { EventiStatoEnteRepository } from './eventi-stato-ente.repository'
import { StatoEnteRedis } from './stato-ente.redis'
import { StatoEnteRentriService } from './stato-ente-rentri.service'

/**
 * Stato dell'ente RENTRI (K5): sonda, valutazione, storico, avvisi, dichiarazione del SUPER_ADMIN.
 * Il job e' solo provider (nessun export): cosi' i suoi `@Cron` non si registrano due volte.
 * `RentriModule` da' il rilevatore passivo (K4), l'autenticazione e la configurazione.
 */
@Module({
  imports: [
    ConfigModule,
    HttpModule,
    PrismaModule,
    RentriModule,
    ModuliAttiviModule,
    LoggerModule,
    // `EmailService` (esportato) per gli avvisi email del disservizio: stessa istanza, stesso SMTP.
    NotificationsModule,
    AuthModule,
    RuoloEffettivoModule,
    // Audit generale delle dichiarazioni del SUPER_ADMIN: stesso job `permission-check` degli altri audit.
    BullModule.registerQueue({ name: 'audit-logging', defaultJobOptions: AUDIT_QUEUE_JOB_OPTIONS }),
  ],
  controllers: [RentriStatoEnteController],
  providers: [
    RedisConfig,
    StatoEnteRedis,
    RentriStatusClient,
    EventiStatoEnteRepository,
    TemplateService,
    DestinatariAdminAziendaService,
    { provide: AVVISI_EMAIL_STATO_ENTE_STORE, useClass: AvvisiEmailStoreProvider },
    AvvisiEmailStatoEnteService,
    AvvisiStatoEnteService,
    StatoEnteRentriService,
    DichiaraDisservizioUseCase,
    RentriSondaEnteJob,
  ],
  exports: [StatoEnteRentriService],
})
export class StatoEnteRentriModule {}
