import { Module } from '@nestjs/common'
import { AuthModule } from '../../../auth/auth.module'
import { RuoloEffettivoModule } from '../../../api/me/ruolo-effettivo.module'
import { PrismaModule } from '../../../infrastructure/persistence/prisma.module'
import { RentriContinuitaController } from '../../../api/rentri/rentri-continuita.controller'
import { AttivaContinuitaUseCase } from './attiva-continuita.use-case'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { DisattivaContinuitaUseCase } from './disattiva-continuita.use-case'
import { LeggiContinuitaUseCase } from './leggi-continuita.use-case'
import { PeriodiContinuitaRepository } from './periodi-continuita.repository'
import { StatoEnteLettore } from './stato-ente-lettore.port'
import { StatoEnteDaDisponibilita } from './stato-ente-da-disponibilita'
import { RentriModule } from '../../../infrastructure/rentri/rentri.module'

/**
 * Continuita' RENTRI per azienda (pila 8, K6). Esporta `ContinuitaAttivaService` (blocco delle rotte, emissione,
 * trasmissione) e la porta `StatoEnteLettore`, collegata a `DisponibilitaRentriService` (K4).
 * `AuthModule` e `RuoloEffettivoModule` servono ai guard del controller.
 */
@Module({
  imports: [PrismaModule, RentriModule, AuthModule, RuoloEffettivoModule],
  controllers: [RentriContinuitaController],
  providers: [
    PeriodiContinuitaRepository,
    ContinuitaAttivaService,
    LeggiContinuitaUseCase,
    AttivaContinuitaUseCase,
    DisattivaContinuitaUseCase,
    { provide: StatoEnteLettore, useClass: StatoEnteDaDisponibilita },
  ],
  exports: [ContinuitaAttivaService, StatoEnteLettore],
})
export class ContinuitaRentriModule {}
