import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { LoggerModule } from '../../core/logger/logger.module'
import { LoggerService } from '../../core/logger/logger.service'
import { MetricsModule } from '../../core/metrics/metrics.module'
import { PrismaModule } from '../../infrastructure/persistence/prisma.module'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { RentriModule } from '../../infrastructure/rentri/rentri.module'
import { RENTRIApiClient } from '../../infrastructure/rentri/rentri-api.client'
import { RentriModalitaLegameService } from '../../infrastructure/rentri/rentri-modalita-legame.service'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { RENTRISyncLogRepository } from '../../infrastructure/persistence/rentri-sync-log.repository'
import { RENTRISyncQueue } from '../../infrastructure/queue/rentri-sync.queue'
import { RENTRISyncJobProcessor } from '../../infrastructure/queue/jobs/rentri-sync.job'
import { RuoloEffettivoModule } from '../../api/me/ruolo-effettivo.module'
import { RENTRISyncController } from '../../api/rentri/rentri-sync.controller'
import { RentriFormulariController } from '../../api/rentri/rentri-formulari.controller'
import { RentriFirLifecycleController } from '../../api/rentri/rentri-fir-lifecycle.controller'
import { DomainEventsService } from '../../core/domain-events.service'
import { SyncFIRToRENTRIUseCase } from './sync-fir-to-rentri.use-case'
import { TriggerBatchSyncUseCase } from './trigger-batch-sync.use-case'
import { GetSyncStatusUseCase } from './get-sync-status.use-case'
import { ModuliAttiviService } from '../admin/moduli-attivi.service'
import { TrasmettiFIRSecondoModalitaUseCase } from './trasmetti-fir-secondo-modalita.use-case'
import { ConfermaLegameRENTRIUseCase } from './conferma-legame-rentri.use-case'
import { RiapriTrasmissioneRentriUseCase } from './riapri-trasmissione-rentri.use-case'
import { RentriUnitaLocaleService } from '../../infrastructure/rentri/rentri-unita-locale.service'
import { CostruisciPayloadRentri } from './mappatura/costruisci-payload-rentri'
import { CercaFormulariRENTRIUseCase } from './cerca-formulari-rentri.use-case'
import { AcquisisciFormularioRENTRIUseCase } from './acquisisci-formulario-rentri.use-case'
import { RilasciaFormularioRENTRIUseCase } from './rilascia-formulario-rentri.use-case'
import { CREA_FIR_DA_FORMULARIO_RENTRI_PORT } from './crea-fir-da-formulario-rentri.port'
import { CreaFIRDaDettaglioRENTRIUseCase } from './crea-fir-da-dettaglio-rentri.use-case'
import { RiconciliaStatoRentriUseCase } from './riconcilia-stato-rentri.use-case'
import { ModuliAttiviModule } from '../admin/moduli-attivi.module'
import { ContinuitaRentriModule } from './continuita/continuita-rentri.module'
import { ContinuitaAttivaService } from './continuita/continuita-attiva.service'
import { RentriRiconciliazioneJob } from '../../infrastructure/jobs/rentri-riconciliazione.job'
import { RentriCertificatoScadenzaJob } from '../../infrastructure/jobs/rentri-certificato-scadenza.job'
import { GetAzioniDisponibiliUseCase } from './get-azioni-disponibili.use-case'
import { MetricsService } from '../../core/metrics/metrics.service'
import { CompletaOperazioneConFirmaUseCase } from './completa-operazione-con-firma.use-case'
import { RisolviCredenzialeFirma } from './risolvi-credenziale-firma'
import { CredenzialiPersonaController } from '../../api/rentri/credenziali-persona.controller'
import {
  CREDENZIALE_AZIENDA_FIRMA,
  CredenzialiFirmaPersonaService,
  STATO_CREDENZIALI_FIRMA,
} from './credenziali-firma-persona.service'
import { ISessioniFirmaRentriRepository } from './sessioni-firma-rentri.port'
import { IDatiViaggioFirRepository } from './dati-viaggio-fir.port'
import { IEventiFirRentriRepository } from './eventi-fir-rentri.port'
import { InviaDatiViaggioFirRentriUseCase } from './invia-dati-viaggio-fir-rentri.use-case'
import { ElencaEventiFirRentriUseCase } from './elenca-eventi-fir-rentri.use-case'
import { TrovaUltimoTrasportoAutomezzoUseCase } from './trova-ultimo-trasporto-automezzo.use-case'
import { DatiViaggioFirRepository } from '../../infrastructure/persistence/dati-viaggio-fir.repository'
import { EventiFirRentriRepository } from '../../infrastructure/persistence/eventi-fir-rentri.repository'
import { RollbackEResetFirRentriUseCase } from './rollback-e-reset-fir-rentri.use-case'
import { FirmaPartenzaRentriUseCase } from './firma-partenza-rentri.use-case'
import { AnnotazioneRentriUseCase } from './annotazione-rentri.use-case'
import { SostaTecnicaRentriUseCase } from './sosta-tecnica-rentri.use-case'
import { TrasbordoTotaleRentriUseCase } from './trasbordo-totale-rentri.use-case'
import { TrasportatorePrismaRepository } from '../../infrastructure/persistence/trasportatore-prisma.repository'
import { GestisciSessioneFirmaRentriUseCase } from './gestisci-sessione-firma-rentri.use-case'
import { SessioniFirmaRentriRepository } from '../../infrastructure/persistence/sessioni-firma-rentri.repository'
import { RentriCredentialService } from '../../infrastructure/rentri/rentri-credential.service'
import { RentriRateLimiterService } from '../../infrastructure/rentri/rentri-rate-limiter.service'
import { AccettaORespingiFIRUseCase } from './accetta-o-respingi-fir.use-case'
import { AnnullaFIRRentriUseCase } from './annulla-fir-rentri.use-case'
import { GestisciAllegatiFIRUseCase } from './gestisci-allegati-fir.use-case'
import { ScaricaPdfFirUseCase } from './scarica-pdf-fir.use-case'
import { RentriScortaRepository } from '../../infrastructure/persistence/rentri-scorta.repository'
import { ElencaBlocchiRentriUseCase } from './scorta/elenca-blocchi-rentri.use-case'
import { GetScortaRentriUseCase } from './scorta/get-scorta-rentri.use-case'
import { AvviaVidimazioneScortaUseCase } from './scorta/avvia-vidimazione-scorta.use-case'
import { ImpostaBloccoPredefinitoUseCase } from './scorta/imposta-blocco-predefinito.use-case'
import { VerificaEmissionePossibileRentriUseCase } from './scorta/verifica-emissione-possibile.use-case'
import { ConsumaNumeroVidimatoUseCase } from './scorta/consuma-numero-vidimato.use-case'
import { SorgenteNumeroVidimato } from './scorta/numero-vidimato-per-emissione'
import { RisolviNumeroVidimatoPerEmissione } from './scorta/risolvi-numero-vidimato-per-emissione'
import { RentriRifornimentoScortaJob } from '../../infrastructure/jobs/rentri-rifornimento-scorta.job'
import { RentriTrasmissioniSospeseJob } from '../../infrastructure/jobs/rentri-trasmissioni-sospese.job'
import { RentriScortaController } from '../../api/rentri/rentri-scorta.controller'
import { RentriCredentialController } from '../../api/rentri/rentri-credential.controller'
import { RentriTrasbordoParzialeController } from '../../api/rentri/rentri-trasbordo-parziale.controller'
import { SignaturesModule } from '../signatures/signatures.module'
import { DigitalSignatureService } from '../signatures/digital-signature.service'
import {
  FIR_REPOSITORY,
  FIRRepository as CryptoFIRRepository,
} from '../../domain/fir/fir.repository'
import { CreateFIRUseCase } from '../fir/use-cases/create-fir.use-case'
import { EmettiFIRUseCase } from '../fir/use-cases/emetti-fir.use-case'
import { CERPrismaRepository } from '../../infrastructure/persistence/cer-prisma.repository'
import { ProduttorePrismaRepository } from '../../infrastructure/persistence/produttore-prisma.repository'
import { DestinatarioPrismaRepository } from '../../infrastructure/persistence/destinatario-prisma.repository'
import { TrasbordoParzialePrismaRepository } from '../../infrastructure/persistence/trasbordo-parziale.repository'
import { ITrasbordoParzialeRepository } from './trasbordo-parziale.port'
import { IDestinatariSuccessiviRepository } from './destinatari-successivi.port'
import { DestinatariSuccessiviPrismaRepository } from '../../infrastructure/persistence/destinatari-successivi.repository'
import { NuovoDestinatarioRentriUseCase } from './nuovo-destinatario-rentri.use-case'
import { IXfirRentriRepository } from './xfir-rentri.port'
import { XfirRentriPrismaRepository } from '../../infrastructure/persistence/xfir-rentri.repository'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { ValidaXfirUseCase } from './valida-xfir.use-case'
import { ElencaXfirUseCase } from './elenca-xfir.use-case'
import { LeggiXfirArchiviatoUseCase } from './leggi-xfir-archiviato.use-case'
import { ArchiviaXfirAEsitoFinale, PAUSA_RITENTATIVO_XFIR_MS } from './archivia-xfir-a-esito-finale'
import {
  ILimiteRitentativiXfir,
  LIMITE_RITENTATIVI_XFIR,
  LimiteRitentativiXfirProvider,
} from './limite-ritentativi-xfir'
import { RedisConfig } from '../../infrastructure/cache/redis.config'
import { RentriXfirClient } from '../../infrastructure/rentri/xfir/rentri-xfir.client'
import { RentriXfirController } from '../../api/rentri/rentri-xfir.controller'
import { ICopieRentriRepository } from './copie-rentri.port'
import { CopieRentriPrismaRepository } from '../../infrastructure/persistence/copie-rentri.repository'
import { CaricaQuartaCopiaUseCase } from './carica-quarta-copia.use-case'
import { AggiornaCopieRentriUseCase } from './aggiorna-copie-rentri.use-case'
import {
  AvvisoCopieRentri,
  IVistaSenzaFirLocale,
  VISTA_SENZA_FIR_LOCALE,
  VistaSenzaFirLocaleProvider,
} from './aggiorna-copie-rentri.avviso'
import { ConfermaCopiaRicevutaUseCase } from './conferma-copia-ricevuta.use-case'
import { LeggiCopieFirUseCase } from './leggi-copie-fir.use-case'
import { RisolviDestinatarioCorrente } from './risolvi-destinatario-corrente'
import { RentriCopieController } from '../../api/rentri/rentri-copie.controller'
import { RentriCopieCartaceeController } from '../../api/rentri/rentri-copie-cartacee.controller'
import { ICopieCartaceeRentriRepository } from './copie-cartacee-rentri.port'
import { CopieCartaceeRentriPrismaRepository } from '../../infrastructure/persistence/copie-cartacee-rentri.repository'
import { CaricaCopiaCartaceaUseCase } from './carica-copia-cartacea.use-case'
import { AggiornaCopieCartaceeRentriUseCase } from './aggiorna-copie-cartacee-rentri.use-case'
import { ConfermaCopiaCartaceaUseCase } from './conferma-copia-cartacea.use-case'
import { ScaricaCopiaCartaceaUseCase } from './scarica-copia-cartacea.use-case'
import { RentriCopieClient } from '../../infrastructure/rentri/rentri-copie.client'
import { ITrasmissioniRentriRepository } from './trasmissioni-rentri.port'
import { TrasmissioniRentriPrismaRepository } from '../../infrastructure/persistence/trasmissioni-rentri.repository'
import { TrasmettiFirPericolosoUseCase } from './trasmetti-fir-pericoloso.use-case'
import { AnnullaTrasmissioneFirUseCase } from './annulla-trasmissione-fir.use-case'
import { LeggiTrasmissioniFirUseCase } from './leggi-trasmissioni-fir.use-case'
import { ElencaFirPericolosiDaTrasmettereUseCase } from './elenca-fir-pericolosi-da-trasmettere.use-case'
import { RentriTrasmissioniController } from '../../api/rentri/rentri-trasmissioni.controller'
import { RentriTrasmissioniClient } from '../../infrastructure/rentri/rentri-trasmissioni.client'
import {
  IRisolviDestinatarioSuccessivo,
  RisolviDestinatarioSuccessivo,
} from './mappatura/risolvi-destinatario-successivo'
import { RentriNuovoDestinatarioController } from '../../api/rentri/rentri-nuovo-destinatario.controller'
import { TrasbordoParzialeRentriUseCase } from './trasbordo-parziale-rentri.use-case'

/**
 * RentriSyncModule — cablaggio del sottosistema di sincronizzazione RENTRI (R0 Task 4).
 *
 * Prima di questo modulo gli otto pezzi elencati sotto esistevano già (modello
 * dati, metodi di dominio, persistenza reale) ma non erano registrati in
 * ALCUN `@Module`: `SyncFIRToRENTRIUseCase`, `TriggerBatchSyncUseCase`,
 * `GetSyncStatusUseCase`, `RENTRISyncQueue`, `RENTRISyncJobProcessor`,
 * `RENTRISyncLogRepository`, `FIRConsegnatoHandler` (rimosso, v. sotto),
 * `RENTRISyncController` — codice morto dal punto di vista di Nest, i cinque
 * endpoint del controller rispondevano 404.
 *
 * Perché un modulo DEDICATO e non un'estensione di `RentriModule`:
 * `RentriModule` è il sottosistema di interoperabilità "a canale singolo"
 * (client HTTP, autenticazione ModI, firma, credenziali per-tenant) — la sua
 * responsabilità finisce alla singola chiamata REST. Questo modulo aggiunge
 * un layer applicativo interamente diverso (use case, coda BullMQ, worker,
 * repository di log, handler di eventi, controller REST) che ORCHESTRA
 * `RentriModule` invece di farne parte: infilarlo in `RentriModule` ne
 * avrebbe raddoppiato la superficie e mescolato "parlare con RENTRI" con
 * "decidere quando e cosa sincronizzare". `RentriSyncModule` importa
 * `RentriModule` solo per il pezzo che gli serve (`RENTRIApiClient`, già
 * esportato), mantenendo la separazione.
 *
 * Note di cablaggio (i tre difetti trovati in ricognizione, oltre ai tipi `any`):
 *
 * 1. `IFIRRepository` è un'interfaccia: sparisce a runtime, Nest non può
 *    risolverla da un tipo di parametro. `SyncFIRToRENTRIUseCase` e
 *    `TriggerBatchSyncUseCase` sono quindi registrati con `useFactory` +
 *    `inject: [FIRPrismaRepository]` (stesso pattern già in uso in
 *    `fir/fir.module.ts` per gli use case del ciclo di vita): il factory
 *    costruisce l'istanza a mano, passando la classe concreta dove
 *    l'interfaccia la richiede — a compile time i tipi restano quelli reali
 *    (niente `any`), a runtime la risoluzione è esplicita.
 * 2. `RENTRISyncLogRepository` aveva un secondo parametro `tenantId: string`
 *    nel costruttore: un primitivo non risolvibile da Nest, e comunque
 *    sbagliato per un provider singleton multi-tenant. Il costruttore è stato
 *    corretto a monte (risolve il tenant da `TenantContext`, come gli altri
 *    repository del progetto), qui basta una `useFactory` con
 *    `inject: [PrismaService]` (che estende `PrismaClient`, quindi soddisfa
 *    il tipo del parametro).
 * 3. `RENTRISyncQueue`/`RENTRISyncJobProcessor` NON usano `@nestjs/bullmq`
 *    (niente `BullModule.registerQueue`/`@InjectQueue`): aprono la propria
 *    connessione Redis "a mano" dentro `onModuleInit`. Sono quindi registrati
 *    come provider Nest normali — Nest li istanzia e basta, la gestione della
 *    connessione resta interamente loro. Questo È il motivo per cui un
 *    `Test.createTestingModule(...).compile()` ingenuo NON si blocca da solo:
 *    `.compile()` risolve il grafo DI ma non invoca `onModuleInit` (v.
 *    `rentri-sync.module.spec.ts`, che verifica proprio questo).
 *
 * **R1 Task 2 — orchestrazione secondo la modalità del tenant, e la fine di
 * `FIRConsegnatoHandler`.** Quel handler era cablato in DI ma NON scattava
 * mai: l'aggregate FIR emette eventi `DomainEvent` (`{occurredOn, eventName}`,
 * v. `core/domain/aggregate-root.ts`), mentre `DomainEventsService`/
 * `IDomainEventHandler` parlano `IDomainEvent` (`{eventId, aggregateId,
 * eventType, tenantId, payload}`, v. `domain/shared/domain-event.interface.ts`)
 * — due famiglie mai riconciliate nel progetto (nessuna `.register(...)`
 * esiste). Riconciliarle avrebbe richiesto un adattatore generale toccando
 * ogni evento/handler del progetto: sproporzionato per questo task, e non
 * necessario, perché il punto di aggancio richiesto (trasmissione secondo
 * la modalità del tenant all'emissione) ha un solo produttore
 * (`EmettiFIRUseCase`) e un solo consumatore (`TrasmettiFIRSecondoModalitaUseCase`,
 * v. commento nel file). Si è scelta l'invocazione diretta, non l'evento.
 * `FIRConsegnatoHandler` è stato quindi RIMOSSO (non lasciato a sembrare
 * vivo): oltre a non scattare mai, era anche modalità-agnostico — se un
 * domani l'inconsistenza fosse stata risolta e l'evento avesse iniziato a
 * scattare, avrebbe accodato una sincronizzazione a prescindere dalla
 * modalità del tenant, violando "in MANUALE nulla parte da solo".
 *
 * `TrasmettiFIRSecondoModalitaUseCase` (chiamato da `EmettiFIRUseCase` dopo
 * l'emissione) decide se accodare una trasmissione, fail-closed se il
 * certificato manca. `ConfermaLegameRENTRIUseCase` chiude il ciclo aperto
 * dalla modalità IBRIDA (`FIR.proporreLegameRENTRI`): senza di esso l'IBRIDA
 * sarebbe un aggancio che parte ma non si conclude mai.
 *
 * **R2 Task 4 — orchestrazione cercare→verificare→acquisire un formulario
 * esistente.** `CercaFormulariRENTRIUseCase`, `AcquisisciFormularioRENTRIUseCase`
 * e `RilasciaFormularioRENTRIUseCase` chiudono il caso complementare a
 * quello sopra: un formulario che ESISTE GIÀ su RENTRI (creato da un'altra
 * controparte), da trovare e agganciare senza ri-agganciarlo due volte (v. i
 * commenti di classe di ciascun use case per l'ordine delle scritture RENTRI
 * ↔ locale e come si ripara un'eventuale incoerenza). `RentriUnitaLocaleService`
 * (da `RentriModule`, già importato) serve al prerequisito fail-closed della
 * ricerca. `AcquisisciFormularioRENTRIUseCase` dipende dalla porta
 * `CREA_FIR_DA_FORMULARIO_RENTRI_PORT`: registrata ora con l'implementazione
 * reale `CreaFIRDaDettaglioRENTRIUseCase` (Task 5) — mappa il dettaglio
 * RENTRI (`GET /{numero_fir}`) su un FIR locale, v. commento di classe di
 * quel use case per le decisioni di prodotto (snapshot immutabile, campo
 * obbligatorio mancante → rifiuto esplicito, nessuna validazione del CER
 * contro il catalogo). Sostituisce il precedente adapter placeholder
 * (rimosso, v. `crea-fir-da-formulario-rentri.non-implementato.adapter.ts`,
 * non più registrato).
 *
 * R2 Task 6 — endpoint REST dell'aggancio. `RentriFormulariController`
 * espone `CercaFormulariRENTRIUseCase`/`AcquisisciFormularioRENTRIUseCase`/
 * `RilasciaFormularioRENTRIUseCase` (già cablati sopra per Task 4) come
 * `GET /rentri/formulari` + `POST /rentri/formulari/:numeroFir/aggancia` +
 * `POST /rentri/fir/:id/rilascia-legame-rentri`. Controller DEDICATO (non
 * un'estensione di `RENTRISyncController`, già ~490 righe su un dominio
 * distinto — trasmissione IN USCITA verso RENTRI): v. commento di testata
 * di `rentri-formulari.controller.ts` per la motivazione completa. Dipende
 * anche da `RentriUnitaLocaleService` (già importato da `RentriModule`) per
 * risolvere la sede su cui acquisire/rilasciare la visibilità.
 *
 * R3 Task 2 — "il motore della UI". `GetAzioniDisponibiliUseCase` espone
 * `GET /rentri/fir/:id/azioni` (`RentriFirLifecycleController`, DEDICATO:
 * dominio ancora diverso, il ciclo di vita del formulario già agganciato,
 * non "trasmissione in uscita" né "cercare→agganciare"): interroga
 * `RENTRIApiClient.leggiAzioniDisponibili` e riconcilia lo stato del FIR
 * (`FIR.applyRentriStato`, Task 1) a ogni lettura. Ogni operazione di
 * scrittura futura (Task 4+) dovrà verificare qui PRIMA di agire, per non
 * incorrere nel 423 dell'ente.
 */
@Module({
  imports: [
    ConfigModule,
    LoggerModule,
    MetricsModule,
    PrismaModule,
    RentriModule,
    RuoloEffettivoModule,
    // Job: moduli attivi delle aziende (filtro `rentri`)
    ModuliAttiviModule,
    // FIR in viaggio P7: il trasbordo parziale emette il FIR figlio (firma del produttore, scorta, trasmissione).
    // `SignaturesModule` non importa questo modulo: nessun ciclo (a differenza di `FirModule`, che lo importa).
    SignaturesModule,
    // Continuita' RENTRI (K6): l'emissione e la trasmissione leggono se l'azienda e' in continuita'.
    ContinuitaRentriModule,
  ],
  controllers: [
    RENTRISyncController,
    RentriFormulariController,
    RentriFirLifecycleController,
    RentriScortaController,
    // Qui e non in RentriModule: accoda i FIR riaperti dal caricamento del certificato (RENTRISyncQueue).
    RentriCredentialController,
    // FIR in viaggio P7: trasbordo parziale (crea il figlio, lo trasmette, lo dichiara sull'origine).
    RentriTrasbordoParzialeController,
    // FIR in viaggio P8: nuovo destinatario dopo un respingimento (invio, firma, verifica, elenco).
    RentriNuovoDestinatarioController,
    // FIR in viaggio P9: xFIR (scarica, versioni archiviate, valida).
    RentriXfirController,
    // FIR in viaggio P10: quarta copia digitale (restituzione del destinatario, conferma di chi la riceve).
    RentriCopieController,
    // FIR in viaggio P12: trasmissione dei dati dei FIR pericolosi (sempre su richiesta dell'utente).
    RentriTrasmissioniController,
    RentriCopieCartaceeController,
    // App campo C1: credenziale CA-RENTRI per persona.
    CredenzialiPersonaController,
  ],
  providers: [
    FIRPrismaRepository,
    // FIR in viaggio P2: dati di viaggio (colonne dedicate) e storico delle operazioni inviate all'ente.
    { provide: IDatiViaggioFirRepository, useClass: DatiViaggioFirRepository },
    { provide: IEventiFirRentriRepository, useClass: EventiFirRentriRepository },
    // FIR in viaggio P7: legame figlio -> origine del trasbordo parziale (colonne `rentri_trasbordo_origine_*`).
    { provide: ITrasbordoParzialeRepository, useClass: TrasbordoParzialePrismaRepository },
    // FIR in viaggio P8: destinatari successivi di un respingimento (snapshot dopo l'esito dell'ente) e risoluzione
    // del destinatario scelto dal registro.
    {
      provide: IDestinatariSuccessiviRepository,
      useClass: DestinatariSuccessiviPrismaRepository,
    },
    { provide: IRisolviDestinatarioSuccessivo, useClass: RisolviDestinatarioSuccessivo },
    // FIR in viaggio P9: archivio degli xFIR scaricati dall'ente (una riga per versione, dedup sull'hash).
    { provide: IXfirRentriRepository, useClass: XfirRentriPrismaRepository },
    {
      provide: ScaricaXfirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        xfirClient: RentriXfirClient,
        archivio: IXfirRentriRepository,
        logger: LoggerService
      ) => new ScaricaXfirUseCase(firRepo, xfirClient, archivio, logger),
      inject: [FIRPrismaRepository, RentriXfirClient, IXfirRentriRepository, LoggerService],
    },
    {
      provide: ValidaXfirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        xfirClient: RentriXfirClient,
        archivio: IXfirRentriRepository,
        scarica: ScaricaXfirUseCase,
        logger: LoggerService
      ) =>
        new ValidaXfirUseCase(firRepo, xfirClient, archivio, scarica, logger, {
          // Dentro una richiesta HTTP: al massimo ~20 s di attesa, poi 409 «riprova» (il browser non aspetta un minuto).
          intervalloMs: 2000,
          maxTentativi: 10,
        }),
      inject: [
        FIRPrismaRepository,
        RentriXfirClient,
        IXfirRentriRepository,
        ScaricaXfirUseCase,
        LoggerService,
      ],
    },
    {
      provide: ElencaXfirUseCase,
      useFactory: (firRepo: FIRPrismaRepository, archivio: IXfirRentriRepository) =>
        new ElencaXfirUseCase(firRepo, archivio),
      inject: [FIRPrismaRepository, IXfirRentriRepository],
    },
    // FIR in viaggio P10: registro delle copie digitali presso l'ente (una riga per FIR e per ruolo).
    { provide: ICopieRentriRepository, useClass: CopieRentriPrismaRepository },
    { provide: ICopieCartaceeRentriRepository, useClass: CopieCartaceeRentriPrismaRepository },
    {
      provide: RisolviDestinatarioCorrente,
      useFactory: (
        prisma: PrismaService,
        rentriApi: RENTRIApiClient,
        unitaLocale: RentriUnitaLocaleService,
        successivi: IDestinatariSuccessiviRepository,
        logger: LoggerService
      ) => new RisolviDestinatarioCorrente(prisma, rentriApi, unitaLocale, successivi, logger),
      inject: [
        PrismaService,
        RENTRIApiClient,
        RentriUnitaLocaleService,
        IDestinatariSuccessiviRepository,
        LoggerService,
      ],
    },
    {
      provide: CaricaQuartaCopiaUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        scarica: ScaricaXfirUseCase,
        xfirArchivio: IXfirRentriRepository,
        copie: ICopieRentriRepository,
        unitaLocale: RentriUnitaLocaleService,
        moduli: ModuliAttiviService,
        destinatarioCorrente: RisolviDestinatarioCorrente,
        logger: LoggerService,
        prisma: PrismaService
      ) =>
        new CaricaQuartaCopiaUseCase(
          firRepo,
          copieClient,
          scarica,
          xfirArchivio,
          copie,
          unitaLocale,
          moduli,
          destinatarioCorrente,
          logger,
          prisma
        ),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ScaricaXfirUseCase,
        IXfirRentriRepository,
        ICopieRentriRepository,
        RentriUnitaLocaleService,
        ModuliAttiviService,
        RisolviDestinatarioCorrente,
        LoggerService,
        PrismaService,
      ],
    },
    {
      provide: AggiornaCopieRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        copie: ICopieRentriRepository,
        prisma: PrismaService,
        logger: LoggerService,
        vista: IVistaSenzaFirLocale
      ) => new AggiornaCopieRentriUseCase(firRepo, copieClient, copie, prisma, logger, vista),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ICopieRentriRepository,
        PrismaService,
        LoggerService,
        VISTA_SENZA_FIR_LOCALE,
      ],
    },
    {
      provide: ConfermaCopiaRicevutaUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        copie: ICopieRentriRepository,
        aggiorna: AggiornaCopieRentriUseCase,
        unitaLocale: RentriUnitaLocaleService,
        moduli: ModuliAttiviService,
        logger: LoggerService
      ) =>
        new ConfermaCopiaRicevutaUseCase(
          firRepo,
          copieClient,
          copie,
          aggiorna,
          unitaLocale,
          moduli,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ICopieRentriRepository,
        AggiornaCopieRentriUseCase,
        RentriUnitaLocaleService,
        ModuliAttiviService,
        LoggerService,
      ],
    },
    {
      provide: CaricaCopiaCartaceaUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        cartacee: ICopieCartaceeRentriRepository,
        digitali: ICopieRentriRepository,
        unitaLocale: RentriUnitaLocaleService,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        logger: LoggerService
      ) =>
        new CaricaCopiaCartaceaUseCase(
          firRepo,
          copieClient,
          cartacee,
          digitali,
          unitaLocale,
          moduli,
          prisma,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ICopieCartaceeRentriRepository,
        ICopieRentriRepository,
        RentriUnitaLocaleService,
        ModuliAttiviService,
        PrismaService,
        LoggerService,
      ],
    },
    {
      provide: AggiornaCopieCartaceeRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        cartacee: ICopieCartaceeRentriRepository,
        prisma: PrismaService,
        logger: LoggerService,
        vista: IVistaSenzaFirLocale
      ) =>
        new AggiornaCopieCartaceeRentriUseCase(
          firRepo,
          copieClient,
          cartacee,
          prisma,
          logger,
          new AvvisoCopieRentri(prisma, vista, logger)
        ),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ICopieCartaceeRentriRepository,
        PrismaService,
        LoggerService,
        VISTA_SENZA_FIR_LOCALE,
      ],
    },
    {
      provide: ConfermaCopiaCartaceaUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copieClient: RentriCopieClient,
        cartacee: ICopieCartaceeRentriRepository,
        unitaLocale: RentriUnitaLocaleService,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        logger: LoggerService
      ) =>
        new ConfermaCopiaCartaceaUseCase(
          firRepo,
          copieClient,
          cartacee,
          unitaLocale,
          moduli,
          prisma,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        RentriCopieClient,
        ICopieCartaceeRentriRepository,
        RentriUnitaLocaleService,
        ModuliAttiviService,
        PrismaService,
        LoggerService,
      ],
    },
    {
      provide: ScaricaCopiaCartaceaUseCase,
      useFactory: (
        copieClient: RentriCopieClient,
        cartacee: ICopieCartaceeRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        unitaLocale: RentriUnitaLocaleService
      ) => new ScaricaCopiaCartaceaUseCase(copieClient, cartacee, moduli, prisma, unitaLocale),
      inject: [
        RentriCopieClient,
        ICopieCartaceeRentriRepository,
        ModuliAttiviService,
        PrismaService,
        RentriUnitaLocaleService,
      ],
    },
    {
      provide: LeggiCopieFirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        copie: ICopieRentriRepository,
        destinatarioCorrente: RisolviDestinatarioCorrente
      ) => new LeggiCopieFirUseCase(firRepo, copie, destinatarioCorrente),
      inject: [FIRPrismaRepository, ICopieRentriRepository, RisolviDestinatarioCorrente],
    },
    {
      provide: LeggiXfirArchiviatoUseCase,
      useFactory: (firRepo: FIRPrismaRepository, archivio: IXfirRentriRepository) =>
        new LeggiXfirArchiviatoUseCase(firRepo, archivio),
      inject: [FIRPrismaRepository, IXfirRentriRepository],
    },
    // FIR in viaggio P12: registro delle trasmissioni dei dati dei pericolosi (una riga per tentativo).
    { provide: ITrasmissioniRentriRepository, useClass: TrasmissioniRentriPrismaRepository },
    {
      provide: TrasmettiFirPericolosoUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        client: RentriTrasmissioniClient,
        scarica: ScaricaXfirUseCase,
        xfirArchivio: IXfirRentriRepository,
        trasmissioni: ITrasmissioniRentriRepository,
        unitaLocale: RentriUnitaLocaleService,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        destinatarioCorrente: RisolviDestinatarioCorrente,
        logger: LoggerService
      ) =>
        new TrasmettiFirPericolosoUseCase(
          firRepo,
          client,
          scarica,
          xfirArchivio,
          trasmissioni,
          unitaLocale,
          moduli,
          prisma,
          destinatarioCorrente,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        RentriTrasmissioniClient,
        ScaricaXfirUseCase,
        IXfirRentriRepository,
        ITrasmissioniRentriRepository,
        RentriUnitaLocaleService,
        ModuliAttiviService,
        PrismaService,
        RisolviDestinatarioCorrente,
        LoggerService,
      ],
    },
    {
      provide: AnnullaTrasmissioneFirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        client: RentriTrasmissioniClient,
        trasmissioni: ITrasmissioniRentriRepository,
        moduli: ModuliAttiviService,
        logger: LoggerService
      ) => new AnnullaTrasmissioneFirUseCase(firRepo, client, trasmissioni, moduli, logger),
      inject: [
        FIRPrismaRepository,
        RentriTrasmissioniClient,
        ITrasmissioniRentriRepository,
        ModuliAttiviService,
        LoggerService,
      ],
    },
    {
      provide: LeggiTrasmissioniFirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        trasmissioni: ITrasmissioniRentriRepository,
        prisma: PrismaService,
        destinatarioCorrente: RisolviDestinatarioCorrente
      ) => new LeggiTrasmissioniFirUseCase(firRepo, trasmissioni, prisma, destinatarioCorrente),
      inject: [
        FIRPrismaRepository,
        ITrasmissioniRentriRepository,
        PrismaService,
        RisolviDestinatarioCorrente,
      ],
    },
    {
      provide: ElencaFirPericolosiDaTrasmettereUseCase,
      useFactory: (prisma: PrismaService) => new ElencaFirPericolosiDaTrasmettereUseCase(prisma),
      inject: [PrismaService],
    },
    // Limite dei ritentativi del download xFIR: su Redis (condiviso fra istanze, resta dopo un riavvio), con ripiego in memoria.
    // `RedisConfig` come provider diretto, come in `RentriModule` e `PermissionsModule`.
    RedisConfig,
    { provide: LIMITE_RITENTATIVI_XFIR, useClass: LimiteRitentativiXfirProvider },
    // Vista delle copie digitali senza FIR locale (P10, avviso delle copie da gestire): UNA su Redis per use case, controller e job.
    { provide: VISTA_SENZA_FIR_LOCALE, useClass: VistaSenzaFirLocaleProvider },
    // Download automatico dell'xFIR all'esito finale letto dall'ente (best effort, mai bloccante).
    {
      provide: ArchiviaXfirAEsitoFinale,
      useFactory: (
        scarica: ScaricaXfirUseCase,
        archivio: IXfirRentriRepository,
        logger: LoggerService,
        limite: ILimiteRitentativiXfir
      ) =>
        new ArchiviaXfirAEsitoFinale(scarica, archivio, logger, PAUSA_RITENTATIVO_XFIR_MS, limite),
      inject: [ScaricaXfirUseCase, IXfirRentriRepository, LoggerService, LIMITE_RITENTATIVI_XFIR],
    },
    // Costruisce il corpo di POST /formulari dal FIR: legge le anagrafiche
    // dai registri, l'unita' locale del tenant e risolve il codice comune.
    CostruisciPayloadRentri,
    RENTRISyncQueue,
    RENTRISyncJobProcessor,
    GetSyncStatusUseCase,
    DomainEventsService,
    {
      provide: RENTRISyncLogRepository,
      useFactory: (prisma: PrismaService) => new RENTRISyncLogRepository(prisma),
      inject: [PrismaService],
    },
    {
      provide: SyncFIRToRENTRIUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        rentriApiClient: RENTRIApiClient,
        syncLogRepo: RENTRISyncLogRepository,
        domainEvents: DomainEventsService,
        logger: LoggerService,
        costruisciPayload: CostruisciPayloadRentri
      ) =>
        new SyncFIRToRENTRIUseCase(
          firRepo,
          rentriApiClient,
          syncLogRepo,
          domainEvents,
          logger,
          costruisciPayload
        ),
      inject: [
        FIRPrismaRepository,
        RENTRIApiClient,
        RENTRISyncLogRepository,
        DomainEventsService,
        LoggerService,
        CostruisciPayloadRentri,
      ],
    },
    {
      provide: TriggerBatchSyncUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        rentriSyncQueue: RENTRISyncQueue,
        logger: LoggerService
      ) => new TriggerBatchSyncUseCase(firRepo, rentriSyncQueue, logger),
      inject: [FIRPrismaRepository, RENTRISyncQueue, LoggerService],
    },
    {
      provide: TrasmettiFIRSecondoModalitaUseCase,
      useFactory: (
        modalitaLegameService: RentriModalitaLegameService,
        rentriSyncQueue: RENTRISyncQueue,
        firRepo: FIRPrismaRepository,
        logger: LoggerService,
        moduli: ModuliAttiviService,
        trasbordi: ITrasbordoParzialeRepository,
        continuita: ContinuitaAttivaService
      ) =>
        new TrasmettiFIRSecondoModalitaUseCase(
          modalitaLegameService,
          rentriSyncQueue,
          firRepo,
          logger,
          moduli,
          // P7: il figlio di un trasbordo parziale non si trasmette da solo all'emissione.
          trasbordi,
          // K6: con la continuita' accesa niente parte verso l'ente.
          continuita
        ),
      inject: [
        RentriModalitaLegameService,
        RENTRISyncQueue,
        FIRPrismaRepository,
        LoggerService,
        ModuliAttiviService,
        ITrasbordoParzialeRepository,
        ContinuitaAttivaService,
      ],
    },
    {
      provide: ConfermaLegameRENTRIUseCase,
      useFactory: (firRepo: FIRPrismaRepository, logger: LoggerService) =>
        new ConfermaLegameRENTRIUseCase(firRepo, logger),
      inject: [FIRPrismaRepository, LoggerService],
    },
    // Riapertura dopo verifica sul portale: consumata in modo sincrono dal
    // controller, cosi' nessun retry di job puo' riaprire da solo.
    {
      provide: RiapriTrasmissioneRentriUseCase,
      useFactory: (firRepo: FIRPrismaRepository, logger: LoggerService) =>
        new RiapriTrasmissioneRentriUseCase(firRepo, logger),
      inject: [FIRPrismaRepository, LoggerService],
    },
    {
      provide: CercaFormulariRENTRIUseCase,
      useFactory: (
        prisma: PrismaService,
        unitaLocaleService: RentriUnitaLocaleService,
        rentriApiClient: RENTRIApiClient,
        firRepo: FIRPrismaRepository,
        logger: LoggerService
      ) =>
        new CercaFormulariRENTRIUseCase(
          prisma,
          unitaLocaleService,
          rentriApiClient,
          firRepo,
          logger
        ),
      inject: [
        PrismaService,
        RentriUnitaLocaleService,
        RENTRIApiClient,
        FIRPrismaRepository,
        LoggerService,
      ],
    },
    {
      provide: CREA_FIR_DA_FORMULARIO_RENTRI_PORT,
      useClass: CreaFIRDaDettaglioRENTRIUseCase,
    },
    {
      provide: AcquisisciFormularioRENTRIUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        rentriApiClient: RENTRIApiClient,
        prisma: PrismaService,
        creaFirPort: CreaFIRDaDettaglioRENTRIUseCase,
        logger: LoggerService
      ) =>
        new AcquisisciFormularioRENTRIUseCase(
          firRepo,
          rentriApiClient,
          prisma,
          creaFirPort,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        RENTRIApiClient,
        PrismaService,
        CREA_FIR_DA_FORMULARIO_RENTRI_PORT,
        LoggerService,
      ],
    },
    {
      provide: RilasciaFormularioRENTRIUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        rentriApiClient: RENTRIApiClient,
        prisma: PrismaService,
        logger: LoggerService
      ) => new RilasciaFormularioRENTRIUseCase(firRepo, rentriApiClient, prisma, logger),
      inject: [FIRPrismaRepository, RENTRIApiClient, PrismaService, LoggerService],
    },
    // R5 Task 4 — riconciliazione periodica (v. commento di classe del use
    // case per la decisione "corregge solo se riempie un buco, altrimenti
    // segnala"). Stesso pattern di useFactory di sopra: IFIRRepository e'
    // un'interfaccia, Nest non puo' risolverla da un tipo di parametro.
    {
      provide: RiconciliaStatoRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        prisma: PrismaService,
        rentriApiClient: RENTRIApiClient,
        syncLogRepo: RENTRISyncLogRepository,
        domainEvents: DomainEventsService,
        logger: LoggerService,
        metrics: MetricsService,
        modalitaLegame: RentriModalitaLegameService
      ) =>
        new RiconciliaStatoRentriUseCase(
          firRepo,
          prisma,
          rentriApiClient,
          syncLogRepo,
          domainEvents,
          logger,
          metrics,
          modalitaLegame
        ),
      inject: [
        FIRPrismaRepository,
        PrismaService,
        RENTRIApiClient,
        RENTRISyncLogRepository,
        DomainEventsService,
        LoggerService,
        MetricsService,
        RentriModalitaLegameService,
      ],
    },
    RentriRiconciliazioneJob,
    // R5 Task 5 — allarmi: alimenta wasteflow_rentri_certificate_expiry_days
    // una volta al giorno (v. commento di classe del job).
    RentriCertificatoScadenzaJob,
    // R3 Task 2 — consultazione di stato e azioni disponibili presso l'ente:
    // e' la fonte di verita' per quali pulsanti mostrare, e la difesa contro il
    // 423 (chiamare un'operazione che l'ente non consente e' precisamente la
    // richiesta "autenticata ma non valida" che fa bandire il chiamante).
    {
      provide: GetAzioniDisponibiliUseCase,
      useFactory: (
        prisma: PrismaService,
        firRepo: FIRPrismaRepository,
        rentriApiClient: RENTRIApiClient,
        logger: LoggerService,
        archiviaXfir: ArchiviaXfirAEsitoFinale
      ) => new GetAzioniDisponibiliUseCase(prisma, firRepo, rentriApiClient, logger, archiviaXfir),
      inject: [
        PrismaService,
        FIRPrismaRepository,
        RENTRIApiClient,
        LoggerService,
        ArchiviaXfirAEsitoFinale,
      ],
    },
    // R3 Task 3 — infrastruttura comune di completamento con FIRMA REMOTA
    // RENTRI (v. `docs/adr/2026-07-26-firma-fir-firma-remota-rentri.md`).
    // Nessun controller in questo task: l'endpoint che lo esporrà è compito
    // dei Task 4-7, che lo invocheranno passando il proprio `tipoOperazione`.
    // Registrato ora comunque, non lasciato scollegato: il difetto ricorrente
    // di questo progetto è precisamente il sottosistema scritto e mai cablato.
    // `useFactory` per lo stesso motivo degli altri: `IFIRRepository` è
    // un'interfaccia e sparisce a runtime.
    // FIR in viaggio P1: sessioni di firma riprendibili (una sola `IN_ATTESA` per FIR).
    { provide: ISessioniFirmaRentriRepository, useClass: SessioniFirmaRentriRepository },
    {
      provide: CompletaOperazioneConFirmaUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        credentialService: RentriCredentialService,
        rentriApiClient: RENTRIApiClient,
        rateLimiter: RentriRateLimiterService,
        sessioni: ISessioniFirmaRentriRepository,
        logger: LoggerService,
        archiviaXfir: ArchiviaXfirAEsitoFinale,
        risolviCredenziale: RisolviCredenzialeFirma
      ) =>
        new CompletaOperazioneConFirmaUseCase(
          firRepo,
          credentialService,
          rentriApiClient,
          rateLimiter,
          sessioni,
          logger,
          archiviaXfir,
          risolviCredenziale
        ),
      inject: [
        FIRPrismaRepository,
        RentriCredentialService,
        RENTRIApiClient,
        RentriRateLimiterService,
        ISessioniFirmaRentriRepository,
        LoggerService,
        ArchiviaXfirAEsitoFinale,
        RisolviCredenzialeFirma,
      ],
    },
    // App campo C1: credenziale CA-RENTRI per persona (verifica presso l'ente, risoluzione alla firma).
    { provide: CREDENZIALE_AZIENDA_FIRMA, useExisting: RentriCredentialService },
    { provide: STATO_CREDENZIALI_FIRMA, useExisting: RENTRIApiClient },
    RisolviCredenzialeFirma,
    CredenzialiFirmaPersonaService,
    // FIR in viaggio P1: rollback dell'ultima firma, reset dei dati non firmati, ripresa della sessione.
    {
      provide: RollbackEResetFirRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        sessioni: ISessioniFirmaRentriRepository,
        logger: LoggerService,
        eventi: IEventiFirRentriRepository,
        destinatari: IDestinatariSuccessiviRepository
      ) =>
        new RollbackEResetFirRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          sessioni,
          logger,
          eventi,
          destinatari
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        ISessioniFirmaRentriRepository,
        LoggerService,
        IEventiFirRentriRepository,
        IDestinatariSuccessiviRepository,
      ],
    },
    // FIR in viaggio P3: firme di partenza (rotta dedicata e legame con «Emetti» / «Presa in carico»).
    {
      provide: FirmaPartenzaRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        moduli: ModuliAttiviService
      ) => new FirmaPartenzaRentriUseCase(firRepo, getAzioni, completa, eventi, logger, moduli),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ModuliAttiviService,
      ],
    },
    // FIR in viaggio P2: quantita' e dati di trasporto (`/quantita`, `/trasporto`) e storico delle operazioni.
    {
      provide: InviaDatiViaggioFirRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        datiViaggio: IDatiViaggioFirRepository,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository
      ) =>
        new InviaDatiViaggioFirRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          datiViaggio,
          eventi,
          logger,
          sessioni
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        IDatiViaggioFirRepository,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
      ],
    },
    {
      provide: TrovaUltimoTrasportoAutomezzoUseCase,
      useFactory: (datiViaggio: IDatiViaggioFirRepository) =>
        new TrovaUltimoTrasportoAutomezzoUseCase(datiViaggio),
      inject: [IDatiViaggioFirRepository],
    },
    {
      provide: ElencaEventiFirRentriUseCase,
      useFactory: (firRepo: FIRPrismaRepository, eventi: IEventiFirRentriRepository) =>
        new ElencaEventiFirRentriUseCase(firRepo, eventi),
      inject: [FIRPrismaRepository, IEventiFirRentriRepository],
    },
    // FIR in viaggio P4: annotazione (invio + firma) e ripresa della sua firma.
    {
      provide: AnnotazioneRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService
      ) =>
        new AnnotazioneRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          completa,
          eventi,
          logger,
          sessioni,
          moduli,
          prisma
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
        ModuliAttiviService,
        PrismaService,
      ],
    },
    // FIR in viaggio P5: sosta tecnica (invio + firma del trasportatore) e ripresa della sua firma.
    {
      provide: SostaTecnicaRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService
      ) =>
        new SostaTecnicaRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          completa,
          eventi,
          logger,
          sessioni,
          moduli,
          prisma
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
        ModuliAttiviService,
        PrismaService,
      ],
    },
    // FIR in viaggio P6: trasbordo totale (invio dal trasportatore in carico, firma del nuovo trasportatore).
    TrasportatorePrismaRepository,
    {
      provide: TrasbordoTotaleRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        trasportatori: TrasportatorePrismaRepository,
        datiViaggio: IDatiViaggioFirRepository
      ) =>
        new TrasbordoTotaleRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          completa,
          eventi,
          logger,
          sessioni,
          moduli,
          prisma,
          trasportatori,
          datiViaggio
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
        ModuliAttiviService,
        PrismaService,
        TrasportatorePrismaRepository,
        IDatiViaggioFirRepository,
      ],
    },
    // FIR in viaggio P7: trasbordo parziale. Crea il FIR figlio con gli STESSI use case di creazione ed emissione del
    // modulo `fir` (stesse regole, stessa scorta vidimata, stessa firma del produttore), istanziati qui perche' `FirModule`
    // importa questo modulo e non il contrario; non si esportano.
    CERPrismaRepository,
    ProduttorePrismaRepository,
    DestinatarioPrismaRepository,
    {
      provide: CreateFIRUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        cerRepo: CERPrismaRepository,
        produttoreRepo: ProduttorePrismaRepository,
        trasportatoreRepo: TrasportatorePrismaRepository,
        destinatarioRepo: DestinatarioPrismaRepository,
        datiViaggioRepo: IDatiViaggioFirRepository
      ) =>
        new CreateFIRUseCase(
          firRepo,
          cerRepo,
          produttoreRepo,
          trasportatoreRepo,
          destinatarioRepo,
          datiViaggioRepo
        ),
      inject: [
        FIRPrismaRepository,
        CERPrismaRepository,
        ProduttorePrismaRepository,
        TrasportatorePrismaRepository,
        DestinatarioPrismaRepository,
        IDatiViaggioFirRepository,
      ],
    },
    {
      provide: EmettiFIRUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        cryptoFirRepo: CryptoFIRRepository,
        signatureService: DigitalSignatureService,
        trasmissioneRentri: TrasmettiFIRSecondoModalitaUseCase,
        logger: LoggerService,
        sorgenteNumeroVidimato: SorgenteNumeroVidimato
      ) =>
        new EmettiFIRUseCase(
          firRepo,
          cryptoFirRepo,
          signatureService,
          trasmissioneRentri,
          logger,
          sorgenteNumeroVidimato
        ),
      inject: [
        FIRPrismaRepository,
        FIR_REPOSITORY,
        DigitalSignatureService,
        TrasmettiFIRSecondoModalitaUseCase,
        LoggerService,
        SorgenteNumeroVidimato,
      ],
    },
    {
      provide: TrasbordoParzialeRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        trasportatori: TrasportatorePrismaRepository,
        trasbordi: ITrasbordoParzialeRepository,
        creaFiglio: CreateFIRUseCase,
        emettiFiglio: EmettiFIRUseCase,
        sync: SyncFIRToRENTRIUseCase,
        sorgente: SorgenteNumeroVidimato
      ) =>
        new TrasbordoParzialeRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          completa,
          eventi,
          logger,
          sessioni,
          moduli,
          prisma,
          trasportatori,
          trasbordi,
          creaFiglio,
          emettiFiglio,
          sync,
          sorgente
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
        ModuliAttiviService,
        PrismaService,
        TrasportatorePrismaRepository,
        ITrasbordoParzialeRepository,
        CreateFIRUseCase,
        EmettiFIRUseCase,
        SyncFIRToRENTRIUseCase,
        SorgenteNumeroVidimato,
      ],
    },
    // FIR in viaggio P8: nuovo destinatario dopo un respingimento (invio dal produttore o dal trasportatore in carico).
    {
      provide: NuovoDestinatarioRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioni: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completa: CompletaOperazioneConFirmaUseCase,
        eventi: IEventiFirRentriRepository,
        logger: LoggerService,
        sessioni: ISessioniFirmaRentriRepository,
        moduli: ModuliAttiviService,
        prisma: PrismaService,
        risolvi: IRisolviDestinatarioSuccessivo,
        destinatari: IDestinatariSuccessiviRepository
      ) =>
        new NuovoDestinatarioRentriUseCase(
          firRepo,
          getAzioni,
          rentriApiClient,
          completa,
          eventi,
          logger,
          sessioni,
          moduli,
          prisma,
          risolvi,
          destinatari
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        IEventiFirRentriRepository,
        LoggerService,
        ISessioniFirmaRentriRepository,
        ModuliAttiviService,
        PrismaService,
        IRisolviDestinatarioSuccessivo,
        IDestinatariSuccessiviRepository,
      ],
    },
    {
      provide: GestisciSessioneFirmaRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        sessioni: ISessioniFirmaRentriRepository,
        completa: CompletaOperazioneConFirmaUseCase,
        logger: LoggerService,
        firmaPartenza: FirmaPartenzaRentriUseCase,
        annotazione: AnnotazioneRentriUseCase,
        sostaTecnica: SostaTecnicaRentriUseCase,
        trasbordoTotale: TrasbordoTotaleRentriUseCase,
        trasbordoParziale: TrasbordoParzialeRentriUseCase,
        nuovoDestinatario: NuovoDestinatarioRentriUseCase,
        credenziali: CredenzialiFirmaPersonaService
      ) =>
        new GestisciSessioneFirmaRentriUseCase(
          firRepo,
          sessioni,
          completa,
          logger,
          firmaPartenza,
          annotazione,
          sostaTecnica,
          trasbordoTotale,
          trasbordoParziale,
          nuovoDestinatario,
          credenziali
        ),
      inject: [
        FIRPrismaRepository,
        ISessioniFirmaRentriRepository,
        CompletaOperazioneConFirmaUseCase,
        LoggerService,
        FirmaPartenzaRentriUseCase,
        AnnotazioneRentriUseCase,
        SostaTecnicaRentriUseCase,
        TrasbordoTotaleRentriUseCase,
        TrasbordoParzialeRentriUseCase,
        NuovoDestinatarioRentriUseCase,
        CredenzialiFirmaPersonaService,
      ],
    },
    // R3 Task 4 — prima operazione di scrittura reale del ciclo: accettazione
    // (anche parziale) o respingimento del carico da parte del destinatario.
    // Riusa `GetAzioniDisponibiliUseCase` per la precondizione da `/azioni` e
    // `CompletaOperazioneConFirmaUseCase` per chiudere il ciclo con la firma
    // remota — nessuna duplicazione del lookup del CF tenant né del ciclo di
    // firma. `useFactory` per lo stesso motivo degli altri: `IFIRRepository`
    // è un'interfaccia e sparisce a runtime.
    {
      provide: AccettaORespingiFIRUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioniDisponibiliUseCase: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completaOperazioneConFirmaUseCase: CompletaOperazioneConFirmaUseCase,
        logger: LoggerService
      ) =>
        new AccettaORespingiFIRUseCase(
          firRepo,
          getAzioniDisponibiliUseCase,
          rentriApiClient,
          completaOperazioneConFirmaUseCase,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        LoggerService,
      ],
    },
    // R3 Task 5 — annullamento del formulario, con nota. Stesse quattro
    // dipendenze di AccettaORespingiFIRUseCase, stesso motivo: riusa la
    // precondizione da /azioni e il ciclo di firma remota senza duplicarli.
    {
      provide: AnnullaFIRRentriUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        getAzioniDisponibiliUseCase: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        completaOperazioneConFirmaUseCase: CompletaOperazioneConFirmaUseCase,
        logger: LoggerService
      ) =>
        new AnnullaFIRRentriUseCase(
          firRepo,
          getAzioniDisponibiliUseCase,
          rentriApiClient,
          completaOperazioneConFirmaUseCase,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        CompletaOperazioneConFirmaUseCase,
        LoggerService,
      ],
    },
    // R3 Task 6 — allegati del formulario. NESSUNA firma (il contratto la
    // dichiara superflua per questa operazione, v. commento di classe):
    // niente `CompletaOperazioneConFirmaUseCase` a differenza degli use case
    // sopra. Persistenza locale via `PrismaService` diretto (`fIRAllegatoRentri`),
    // stesso stile di `GetAzioniDisponibiliUseCase` con `prisma.tenant`.
    {
      provide: GestisciAllegatiFIRUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        prisma: PrismaService,
        getAzioniDisponibiliUseCase: GetAzioniDisponibiliUseCase,
        rentriApiClient: RENTRIApiClient,
        logger: LoggerService
      ) =>
        new GestisciAllegatiFIRUseCase(
          firRepo,
          prisma,
          getAzioniDisponibiliUseCase,
          rentriApiClient,
          logger
        ),
      inject: [
        FIRPrismaRepository,
        PrismaService,
        GetAzioniDisponibiliUseCase,
        RENTRIApiClient,
        LoggerService,
      ],
    },
    // R3 Task 7 — stampa PDF (proxy dello stream, mai un redirect al
    // portale) e "aggiorna lo stato" (riusa `GetAzioniDisponibiliUseCase`,
    // nessun nuovo endpoint: v. commento di classe del controller). NESSUNA
    // firma, NESSUN ciclo NONBLOCK_PULL: `GET /{numero_fir}/pdf` è
    // sincrono. `useFactory` per lo stesso motivo degli altri:
    // `IFIRRepository` è un'interfaccia e sparisce a runtime.
    {
      provide: ScaricaPdfFirUseCase,
      useFactory: (
        firRepo: FIRPrismaRepository,
        rentriApiClient: RENTRIApiClient,
        logger: LoggerService
      ) => new ScaricaPdfFirUseCase(firRepo, rentriApiClient, logger),
      inject: [FIRPrismaRepository, RENTRIApiClient, LoggerService],
    },
    // R6 — scorta di numeri FIR pre-vidimati (v. commento di classe di
    // `RentriScortaRepository`/`RentriRifornimentoScortaJob`): tutte classi
    // concrete, nessuna interfaccia da risolvere a mano con `useFactory`
    // (a differenza degli use case sopra che dipendono da `IFIRRepository`).
    RentriScortaRepository,
    ElencaBlocchiRentriUseCase,
    GetScortaRentriUseCase,
    AvviaVidimazioneScortaUseCase,
    ImpostaBloccoPredefinitoUseCase,
    VerificaEmissionePossibileRentriUseCase,
    ConsumaNumeroVidimatoUseCase,
    // Collegamento scorta -> emissione: l'EmettiFIRUseCase (modulo `fir`) lo chiede per sapere se un
    // FIR e' soggetto a RENTRI e da quale sede/blocco consumare il numero.
    // Stessa istanza anche per l'avviso preventivo (`VerificaEmissionePossibileRentriUseCase`).
    RisolviNumeroVidimatoPerEmissione,
    { provide: SorgenteNumeroVidimato, useExisting: RisolviNumeroVidimatoPerEmissione },
    RentriRifornimentoScortaJob,
    // Ripresa periodica delle trasmissioni rimaste in SYNCING (solo provider:
    // nessun export, così il suo @Cron non viene registrato due volte).
    RentriTrasmissioniSospeseJob,
  ],
  exports: [
    // Esportati per il rilancio manuale dalla pagina «Stato del sistema»
    // (JobActionsService): riprovvederli in quel modulo creerebbe una SECONDA
    // istanza con i propri @Cron registrati, cioe' raddoppierebbe i job
    // schedulati.
    RentriRiconciliazioneJob,
    RentriCertificatoScadenzaJob,
    SyncFIRToRENTRIUseCase,
    TriggerBatchSyncUseCase,
    GetSyncStatusUseCase,
    RENTRISyncQueue,
    RENTRISyncLogRepository,
    TrasmettiFIRSecondoModalitaUseCase,
    ConfermaLegameRENTRIUseCase,
    CercaFormulariRENTRIUseCase,
    AcquisisciFormularioRENTRIUseCase,
    RilasciaFormularioRENTRIUseCase,
    RiconciliaStatoRentriUseCase,
    GetAzioniDisponibiliUseCase,
    CompletaOperazioneConFirmaUseCase,
    // App campo C1: la revoca automatica dell'autista disattivato (modulo `campo`).
    CredenzialiFirmaPersonaService,
    AccettaORespingiFIRUseCase,
    AnnullaFIRRentriUseCase,
    GestisciAllegatiFIRUseCase,
    ScaricaPdfFirUseCase,
    // Conservazione (G2 pila 7): «Riscarica xFIR da RENTRI» dopo una sorgente alterata.
    ScaricaXfirUseCase,
    // FIR in viaggio P3: «Emetti» e «Presa in carico» (modulo `fir`) propongono la firma di partenza.
    FirmaPartenzaRentriUseCase,
    // FIR in viaggio P2: la creazione del FIR salva i dati noti del viaggio (modulo `fir`).
    IDatiViaggioFirRepository,
    RentriRifornimentoScortaJob,
    RentriScortaRepository,
    ConsumaNumeroVidimatoUseCase,
    SorgenteNumeroVidimato,
  ],
})
export class RentriSyncModule {}
