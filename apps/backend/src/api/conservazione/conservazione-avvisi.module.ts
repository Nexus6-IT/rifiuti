import { Module } from '@nestjs/common'
import { ModuliAttiviModule } from '../../application/admin/moduli-attivi.module'
import { AvvisiConservazioneService } from '../../application/conservazione/avvisi-conservazione.service'
import {
  RIEPILOGO_CONSERVAZIONE_STORE,
  RiepilogoEmailConservazioneService,
  RiepilogoGiornalieroStoreProvider,
} from '../../application/conservazione/riepilogo-email-conservazione.service'
import { EsclusioniConservazioneStore } from '../../application/conservazione/esclusioni-conservazione.store'
import { DestinatariAdminAziendaService } from '../../application/notifications/destinatari-admin-azienda'
import { NotificationsModule } from '../../application/notifications/notifications.module'
import { AuthModule } from '../../auth/auth.module'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { RedisConfig } from '../../infrastructure/cache/redis.config'
import { TemplateService } from '../../infrastructure/email/template.service'
import { LoggerModule } from '../../core/logger/logger.module'
import { ConservazioneAvvisiJob } from '../../infrastructure/jobs/conservazione-avvisi.job'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'

/**
 * Avvisi in-app agli ADMIN della conservazione (C9): job orario `ConservazioneAvvisiJob` e servizio per azienda.
 * Con lo stesso job, il riepilogo EMAIL giornaliero per azienda (G1, `RiepilogoEmailConservazioneService`).
 * Il job e' un provider senza export, cosi' il suo `@Cron` non si registra due volte. I conteggi delle esclusioni
 * li scrive in Redis il job di preparazione (`ConservazioneVersamentoModule`) e qui si leggono: lo store e' lo stesso
 * servizio senza stato, istanziato in entrambi i moduli.
 */
@Module({
  imports: [
    PrismaModule,
    AuthModule,
    ModuliAttiviModule,
    ConservazioneConfigurazioneModule,
    LoggerModule,
    // `EmailService` (esportato) per il riepilogo giornaliero: stessa istanza, stesso trasportatore SMTP.
    NotificationsModule,
  ],
  providers: [
    AvvisiConservazioneService,
    EsclusioniConservazioneStore,
    ConservazioneAvvisiJob,
    // Riepilogo email giornaliero (G1): una email per azienda e giorno, chiave su Redis condivisa fra istanze.
    RedisConfig,
    TemplateService,
    DestinatariAdminAziendaService,
    RiepilogoEmailConservazioneService,
    { provide: RIEPILOGO_CONSERVAZIONE_STORE, useClass: RiepilogoGiornalieroStoreProvider },
  ],
  exports: [AvvisiConservazioneService],
})
export class ConservazioneAvvisiModule {}
