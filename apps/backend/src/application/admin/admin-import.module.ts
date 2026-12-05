/**
 * AdminImportModule: superficie admin dell'import dal gestionale precedente (I8: riconciliazione; I9: sblocco dell'invio; I10: annullamento del lotto).
 * Una superficie admin per modulo, come il resto del repository.
 */
import { Module } from '@nestjs/common'
import { AnnullamentoImportController } from '../../api/admin/annullamento-import.controller'
import { RiconciliazioneImportController } from '../../api/admin/riconciliazione-import.controller'
import { ObbligoRentriImportController } from '../../api/admin/obbligo-rentri-import.controller'
import { SbloccoImportController } from '../../api/admin/sblocco-import.controller'
import { AuthModule } from '../../auth/auth.module'
import { LoggerModule } from '../../core/logger/logger.module'
import { PrismaModule } from '../../infrastructure/persistence/prisma.module'
import { AnnullaLottoUseCase } from '../migrazione/annullamento/annulla-lotto.use-case'
import { RiconciliazioneService } from '../migrazione/riconciliazione/riconciliazione.service'
import { ObbligoRentriService } from '../migrazione/sblocco/obbligo-rentri.service'
import { SbloccaLottoUseCase } from '../migrazione/sblocco/sblocca-lotto.use-case'

@Module({
  imports: [PrismaModule, AuthModule, LoggerModule],
  controllers: [
    RiconciliazioneImportController,
    SbloccoImportController,
    AnnullamentoImportController,
    ObbligoRentriImportController,
  ],
  providers: [
    RiconciliazioneService,
    SbloccaLottoUseCase,
    AnnullaLottoUseCase,
    ObbligoRentriService,
  ],
})
export class AdminImportModule {}
