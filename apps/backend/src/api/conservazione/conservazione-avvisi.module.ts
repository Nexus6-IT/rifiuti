import { Module } from '@nestjs/common'
import { ModuliAttiviModule } from '../../application/admin/moduli-attivi.module'
import { AvvisiConservazioneService } from '../../application/conservazione/avvisi-conservazione.service'
import { PrismaModule } from '../../infrastructure/database/prisma.module'
import { ConservazioneAvvisiJob } from '../../infrastructure/jobs/conservazione-avvisi.job'
import { ConservazioneConfigurazioneModule } from './conservazione-configurazione.module'

/**
 * Avvisi in-app agli ADMIN della conservazione (C9): job orario `ConservazioneAvvisiJob` e servizio per azienda.
 * Il job e' un provider senza export, cosi' il suo `@Cron` non si registra due volte. Le sorgenti per il ricalcolo
 * delle esclusioni sono quelle predefinite di C5 (il servizio le ha `@Optional`), niente collegamento al wiring di C6.
 */
@Module({
  imports: [PrismaModule, ModuliAttiviModule, ConservazioneConfigurazioneModule],
  providers: [AvvisiConservazioneService, ConservazioneAvvisiJob],
  exports: [AvvisiConservazioneService],
})
export class ConservazioneAvvisiModule {}
