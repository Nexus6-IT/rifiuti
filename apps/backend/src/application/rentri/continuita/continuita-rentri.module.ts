import { Module } from '@nestjs/common'
import { AuthModule } from '../../../auth/auth.module'
import { RuoloEffettivoModule } from '../../../api/me/ruolo-effettivo.module'
import { PrismaModule } from '../../../infrastructure/persistence/prisma.module'
import { RentriContinuitaController } from '../../../api/rentri/rentri-continuita.controller'
import { RentriRiallineamentoController } from '../../../api/rentri/rentri-riallineamento.controller'
import { ModuliAttiviModule } from '../../admin/moduli-attivi.module'
import { AttivaContinuitaUseCase } from './attiva-continuita.use-case'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { DisattivaContinuitaUseCase } from './disattiva-continuita.use-case'
import { LeggiContinuitaUseCase } from './leggi-continuita.use-case'
import { PeriodiContinuitaRepository } from './periodi-continuita.repository'
import { StatoEnteLettore } from './stato-ente-lettore.port'
import { StatoEnteDaDisponibilita } from './stato-ente-da-disponibilita'
import { RentriModule } from '../../../infrastructure/rentri/rentri.module'
import { AvvisiRiallineamentoService } from './riallineamento/avvisi-riallineamento.service'
import { CostruisciElencoUseCase } from './riallineamento/costruisci-elenco.use-case'
import {
  RiprovaVoceRiallineamentoUseCase,
  SegnaVoceNonDovutaUseCase,
} from './riallineamento/gestisci-voce-riallineamento.use-case'
import { LeggiElencoRiallineamentoUseCase } from './riallineamento/leggi-elenco.use-case'
import { RiallineamentiRepository } from './riallineamento/riallineamenti.repository'

/**
 * Continuita' RENTRI per azienda (pila 8, K6). Esporta `ContinuitaAttivaService` (blocco delle rotte, emissione,
 * trasmissione) e la porta `StatoEnteLettore`, collegata a `DisponibilitaRentriService` (K4).
 * `AuthModule` e `RuoloEffettivoModule` servono ai guard dei controller.
 * K8a: elenco di riallineamento (costruzione alla chiusura, lettura, non dovuta, riprova) e avvisi agli ADMIN
 * (`ModuliAttiviModule` per saltare le aziende senza il modulo `rentri`).
 */
@Module({
  imports: [PrismaModule, RentriModule, AuthModule, RuoloEffettivoModule, ModuliAttiviModule],
  controllers: [RentriContinuitaController, RentriRiallineamentoController],
  providers: [
    PeriodiContinuitaRepository,
    ContinuitaAttivaService,
    LeggiContinuitaUseCase,
    AttivaContinuitaUseCase,
    DisattivaContinuitaUseCase,
    RiallineamentiRepository,
    AvvisiRiallineamentoService,
    CostruisciElencoUseCase,
    LeggiElencoRiallineamentoUseCase,
    SegnaVoceNonDovutaUseCase,
    RiprovaVoceRiallineamentoUseCase,
    { provide: StatoEnteLettore, useClass: StatoEnteDaDisponibilita },
  ],
  exports: [ContinuitaAttivaService, StatoEnteLettore, CostruisciElencoUseCase],
})
export class ContinuitaRentriModule {}
