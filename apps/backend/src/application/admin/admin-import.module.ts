/**
 * AdminImportModule: superficie admin dell'import dal gestionale precedente (I8: riconciliazione; I9: sblocco dell'invio; I10 la estendera').
 * Una superficie admin per modulo, come il resto del repository.
 */
import { Module } from '@nestjs/common'
import { RiconciliazioneImportController } from '../../api/admin/riconciliazione-import.controller'
import { ObbligoRentriImportController } from '../../api/admin/obbligo-rentri-import.controller'
import { SbloccoImportController } from '../../api/admin/sblocco-import.controller'
import { AuthModule } from '../../auth/auth.module'
import { LoggerModule } from '../../core/logger/logger.module'
import { PrismaModule } from '../../infrastructure/persistence/prisma.module'
import { RiconciliazioneService } from '../migrazione/riconciliazione/riconciliazione.service'
import { ObbligoRentriService } from '../migrazione/sblocco/obbligo-rentri.service'
import { SbloccaLottoUseCase } from '../migrazione/sblocco/sblocca-lotto.use-case'

@Module({
  imports: [PrismaModule, AuthModule, LoggerModule],
  controllers: [
    RiconciliazioneImportController,
    SbloccoImportController,
    ObbligoRentriImportController,
  ],
  providers: [RiconciliazioneService, SbloccaLottoUseCase, ObbligoRentriService],
})
export class AdminImportModule {}
