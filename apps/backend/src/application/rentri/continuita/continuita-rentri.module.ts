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
import { RentriRiallineamentoJob } from '../../../infrastructure/jobs/rentri-riallineamento.job'
import { RegistroRentriModule } from '../registro/registro-rentri.module'
import { AvvisiRiallineamentoService } from './riallineamento/avvisi-riallineamento.service'
import { CostruisciElencoUseCase } from './riallineamento/costruisci-elenco.use-case'
import {
  RiprovaVoceRiallineamentoUseCase,
  SegnaVoceNonDovutaUseCase,
} from './riallineamento/gestisci-voce-riallineamento.use-case'
import { LeggiElencoRiallineamentoUseCase } from './riallineamento/leggi-elenco.use-case'
import { RiallineamentiRepository } from './riallineamento/riallineamenti.repository'
import { EsecuzioneRiallineamentoRepository } from './riallineamento/esecuzione-riallineamento.repository'
import { EseguiVoceUseCase } from './riallineamento/esegui-voce.use-case'
import { creaEsecutori } from './riallineamento/esecutori'
import { PorteRiallineamentoRentri } from './riallineamento/porte-riallineamento'
import { AnnullaCopiaDifferitaUseCase } from './copie-differite/annulla-copia-differita.use-case'
import { CaricaCopiaDifferitaUseCase } from './copie-differite/carica-copia-differita.use-case'
import { CopieDifferiteRepository } from './copie-differite/copie-differite.repository'
import { SalvaCopiaDifferitaUseCase } from './copie-differite/salva-copia-differita.use-case'

/**
 * Continuita' RENTRI per azienda (pila 8, K6). Esporta `ContinuitaAttivaService` (blocco delle rotte, emissione,
 * trasmissione) e la porta `StatoEnteLettore`, collegata a `DisponibilitaRentriService` (K4).
 * `AuthModule` e `RuoloEffettivoModule` servono ai guard dei controller.
 * K8a: elenco di riallineamento (costruzione alla chiusura, lettura, non dovuta, riprova) e avvisi agli ADMIN
 * (`ModuliAttiviModule` per saltare le aziende senza il modulo `rentri`).
 * K8b: esecuzione del riallineamento ogni 5 minuti (`RentriRiallineamentoJob`, solo provider: il suo `@Cron` non si
 * registra due volte). `RegistroRentriModule` porta il caso d'uso del registro (F2-9); il repository dei FIR si risolve
 * al primo uso (`ModuleRef`) per non creare un ciclo con il modulo della sync, che importa questo.
 * Pila 14, P3a: scansioni del FIR cartaceo salvate in continuita' e caricate al ritorno (`copie-differite/`). I casi
 * d'uso sono esportati al controller delle copie cartacee, che sta nel modulo della sync; il caricamento all'ente
 * (`CaricaCopiaCartaceaUseCase`, nel modulo della sync) si risolve al primo uso con `ModuleRef`, come il repository dei FIR.
 */
@Module({
  imports: [
    PrismaModule,
    RentriModule,
    RegistroRentriModule,
    AuthModule,
    RuoloEffettivoModule,
    ModuliAttiviModule,
  ],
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
    EsecuzioneRiallineamentoRepository,
    PorteRiallineamentoRentri,
    CopieDifferiteRepository,
    SalvaCopiaDifferitaUseCase,
    CaricaCopiaDifferitaUseCase,
    AnnullaCopiaDifferitaUseCase,
    {
      // Il costruttore prende gli esecutori e la durata del lock, che non sono provider: factory esplicita.
      provide: EseguiVoceUseCase,
      useFactory: (
        repository: EsecuzioneRiallineamentoRepository,
        porte: PorteRiallineamentoRentri
      ) => new EseguiVoceUseCase(repository, porte, creaEsecutori(porte)),
      inject: [EsecuzioneRiallineamentoRepository, PorteRiallineamentoRentri],
    },
    RentriRiallineamentoJob,
  ],
  exports: [
    ContinuitaAttivaService,
    StatoEnteLettore,
    CostruisciElencoUseCase,
    CopieDifferiteRepository,
    SalvaCopiaDifferitaUseCase,
    CaricaCopiaDifferitaUseCase,
    AnnullaCopiaDifferitaUseCase,
  ],
})
export class ContinuitaRentriModule {}
