import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { HttpModule } from '@nestjs/axios'
import { AuthModule } from '../../../auth/auth.module'
import { RuoloEffettivoModule } from '../../../api/me/ruolo-effettivo.module'
import { RentriStatoEnteController } from '../../../api/rentri/rentri-stato-ente.controller'
import { RedisConfig } from '../../../infrastructure/cache/redis.config'
import { RentriSondaEnteJob } from '../../../infrastructure/jobs/rentri-sonda-ente.job'
import { PrismaPermissionAuditLogRepository } from '../../../infrastructure/persistence/permission-audit-log.repository'
import { PrismaModule } from '../../../infrastructure/persistence/prisma.module'
import { RentriModule } from '../../../infrastructure/rentri/rentri.module'
import { RentriStatusClient } from '../../../infrastructure/rentri/rentri-status.client'
import { ModuliAttiviModule } from '../../admin/moduli-attivi.module'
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
    AuthModule,
    RuoloEffettivoModule,
  ],
  controllers: [RentriStatoEnteController],
  providers: [
    RedisConfig,
    StatoEnteRedis,
    RentriStatusClient,
    EventiStatoEnteRepository,
    AvvisiStatoEnteService,
    StatoEnteRentriService,
    DichiaraDisservizioUseCase,
    // Audit generale delle dichiarazioni del SUPER_ADMIN (azienda piattaforma).
    PrismaPermissionAuditLogRepository,
    RentriSondaEnteJob,
  ],
  exports: [StatoEnteRentriService],
})
export class StatoEnteRentriModule {}
