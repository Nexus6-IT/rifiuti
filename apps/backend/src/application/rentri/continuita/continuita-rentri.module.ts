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
import { StatoEnteLettore, StatoEnteSconosciuto } from './stato-ente-lettore.port'

/**
 * Continuita' RENTRI per azienda (pila 8, K6). Esporta `ContinuitaAttivaService` (blocco delle rotte, emissione,
 * trasmissione) e la porta `StatoEnteLettore`, oggi con l'implementazione «tutto SCONOSCIUTO»: il coordinatore la
 * sostituisce con quella di `DisponibilitaRentriService` (K4) quando e' in `feat/pila-8`.
 * `AuthModule` e `RuoloEffettivoModule` servono ai guard del controller.
 */
@Module({
  imports: [PrismaModule, AuthModule, RuoloEffettivoModule],
  controllers: [RentriContinuitaController],
  providers: [
    PeriodiContinuitaRepository,
    ContinuitaAttivaService,
    LeggiContinuitaUseCase,
    AttivaContinuitaUseCase,
    DisattivaContinuitaUseCase,
    { provide: StatoEnteLettore, useClass: StatoEnteSconosciuto },
  ],
  exports: [ContinuitaAttivaService, StatoEnteLettore],
})
export class ContinuitaRentriModule {}
