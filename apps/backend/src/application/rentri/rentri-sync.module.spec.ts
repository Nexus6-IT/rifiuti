import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { MODULE_METADATA } from '@nestjs/common/constants'
import { RentriSyncModule } from './rentri-sync.module'
import { RentriCredentialController } from '../../api/rentri/rentri-credential.controller'
import { SyncFIRToRENTRIUseCase } from './sync-fir-to-rentri.use-case'
import { TriggerBatchSyncUseCase } from './trigger-batch-sync.use-case'
import { GetSyncStatusUseCase } from './get-sync-status.use-case'
import { TrasmettiFIRSecondoModalitaUseCase } from './trasmetti-fir-secondo-modalita.use-case'
import { ConfermaLegameRENTRIUseCase } from './conferma-legame-rentri.use-case'
import { CercaFormulariRENTRIUseCase } from './cerca-formulari-rentri.use-case'
import { AcquisisciFormularioRENTRIUseCase } from './acquisisci-formulario-rentri.use-case'
import { RilasciaFormularioRENTRIUseCase } from './rilascia-formulario-rentri.use-case'
import { CREA_FIR_DA_FORMULARIO_RENTRI_PORT } from './crea-fir-da-formulario-rentri.port'
import { GetAzioniDisponibiliUseCase } from './get-azioni-disponibili.use-case'
import { AccettaORespingiFIRUseCase } from './accetta-o-respingi-fir.use-case'
import { AnnullaFIRRentriUseCase } from './annulla-fir-rentri.use-case'
import { GestisciAllegatiFIRUseCase } from './gestisci-allegati-fir.use-case'
import { ScaricaPdfFirUseCase } from './scarica-pdf-fir.use-case'
import { InviaDatiViaggioFirRentriUseCase } from './invia-dati-viaggio-fir-rentri.use-case'
import { FirmaPartenzaRentriUseCase } from './firma-partenza-rentri.use-case'
import { AnnotazioneRentriUseCase } from './annotazione-rentri.use-case'
import { SostaTecnicaRentriUseCase } from './sosta-tecnica-rentri.use-case'
import { TrasbordoTotaleRentriUseCase } from './trasbordo-totale-rentri.use-case'
import { ElencaEventiFirRentriUseCase } from './elenca-eventi-fir-rentri.use-case'
import { TrovaUltimoTrasportoAutomezzoUseCase } from './trova-ultimo-trasporto-automezzo.use-case'
import { IDatiViaggioFirRepository } from './dati-viaggio-fir.port'
import { IEventiFirRentriRepository } from './eventi-fir-rentri.port'
import { RiconciliaStatoRentriUseCase } from './riconcilia-stato-rentri.use-case'
import { RentriRiconciliazioneJob } from '../../infrastructure/jobs/rentri-riconciliazione.job'
import { RentriCertificatoScadenzaJob } from '../../infrastructure/jobs/rentri-certificato-scadenza.job'
import { RENTRISyncQueue } from '../../infrastructure/queue/rentri-sync.queue'
import { RENTRISyncJobProcessor } from '../../infrastructure/queue/jobs/rentri-sync.job'
import { RENTRISyncLogRepository } from '../../infrastructure/persistence/rentri-sync-log.repository'
import { RENTRISyncController } from '../../api/rentri/rentri-sync.controller'
import { RentriFormulariController } from '../../api/rentri/rentri-formulari.controller'
import { RentriFirLifecycleController } from '../../api/rentri/rentri-fir-lifecycle.controller'
import { RENTRIApiClient } from '../../infrastructure/rentri/rentri-api.client'
import { RentriScortaRepository } from '../../infrastructure/persistence/rentri-scorta.repository'
import { ElencaBlocchiRentriUseCase } from './scorta/elenca-blocchi-rentri.use-case'
import { GetScortaRentriUseCase } from './scorta/get-scorta-rentri.use-case'
import { AvviaVidimazioneScortaUseCase } from './scorta/avvia-vidimazione-scorta.use-case'
import { ImpostaBloccoPredefinitoUseCase } from './scorta/imposta-blocco-predefinito.use-case'
import { VerificaEmissionePossibileRentriUseCase } from './scorta/verifica-emissione-possibile.use-case'
import { ConsumaNumeroVidimatoUseCase } from './scorta/consuma-numero-vidimato.use-case'
import { RentriRifornimentoScortaJob } from '../../infrastructure/jobs/rentri-rifornimento-scorta.job'
import { RentriTrasmissioniSospeseJob } from '../../infrastructure/jobs/rentri-trasmissioni-sospese.job'
import { RentriScortaController } from '../../api/rentri/rentri-scorta.controller'
import { AppModule } from '../../app.module'
import { TrasbordoParzialeRentriUseCase } from './trasbordo-parziale-rentri.use-case'
import { ITrasbordoParzialeRepository } from './trasbordo-parziale.port'
import { RentriTrasbordoParzialeController } from '../../api/rentri/rentri-trasbordo-parziale.controller'
import { NuovoDestinatarioRentriUseCase } from './nuovo-destinatario-rentri.use-case'
import { IDestinatariSuccessiviRepository } from './destinatari-successivi.port'
import { RentriNuovoDestinatarioController } from '../../api/rentri/rentri-nuovo-destinatario.controller'
import { CompletaOperazioneConFirmaUseCase } from './completa-operazione-con-firma.use-case'
import { GestisciSessioneFirmaRentriUseCase } from './gestisci-sessione-firma-rentri.use-case'
import { LimiteRitentativiXfirProvider } from './limite-ritentativi-xfir'
import { VISTA_SENZA_FIR_LOCALE, VistaSenzaFirLocaleProvider } from './aggiorna-copie-rentri.avviso'
import { ScaricaXfirUseCase } from './scarica-xfir.use-case'
import { ValidaXfirUseCase } from './valida-xfir.use-case'
import { ElencaXfirUseCase } from './elenca-xfir.use-case'
import { ArchiviaXfirAEsitoFinale } from './archivia-xfir-a-esito-finale'
import { IXfirRentriRepository } from './xfir-rentri.port'
import { RentriXfirController } from '../../api/rentri/rentri-xfir.controller'
import { ICopieRentriRepository } from './copie-rentri.port'
import { CaricaQuartaCopiaUseCase } from './carica-quarta-copia.use-case'
import { AggiornaCopieRentriUseCase } from './aggiorna-copie-rentri.use-case'
import { ConfermaCopiaRicevutaUseCase } from './conferma-copia-ricevuta.use-case'
import { LeggiCopieFirUseCase } from './leggi-copie-fir.use-case'
import { RentriCopieController } from '../../api/rentri/rentri-copie.controller'
import { ITrasmissioniRentriRepository } from './trasmissioni-rentri.port'
import { TrasmettiFirPericolosoUseCase } from './trasmetti-fir-pericoloso.use-case'
import { AnnullaTrasmissioneFirUseCase } from './annulla-trasmissione-fir.use-case'
import { LeggiTrasmissioniFirUseCase } from './leggi-trasmissioni-fir.use-case'
import { ElencaFirPericolosiDaTrasmettereUseCase } from './elenca-fir-pericolosi-da-trasmettere.use-case'
import { RentriTrasmissioniController } from '../../api/rentri/rentri-trasmissioni.controller'
import { RentriCopieCartaceeController } from '../../api/rentri/rentri-copie-cartacee.controller'
import { ICopieCartaceeRentriRepository } from './copie-cartacee-rentri.port'
import { CaricaCopiaCartaceaUseCase } from './carica-copia-cartacea.use-case'
import { AggiornaCopieCartaceeRentriUseCase } from './aggiorna-copie-cartacee-rentri.use-case'
import { ConfermaCopiaCartaceaUseCase } from './conferma-copia-cartacea.use-case'
import { ScaricaCopiaCartaceaUseCase } from './scarica-copia-cartacea.use-case'

/**
 * DI smoke test per RentriSyncModule (R0 Task 4).
 *
 * Verifica che gli otto pezzi prima orfani si compongano in un unico modulo
 * risolvibile da Nest — senza aprire connessioni reali.
 *
 * ATTENZIONE (avvertenza esplicita nel task): `RENTRISyncQueue` e
 * `RENTRISyncJobProcessor` aprono connessioni Redis reali (BullMQ `Queue`/
 * `Worker` istanziati "a mano"), ma SOLO dentro `onModuleInit`/`onModuleDestroy`.
 * `Test.createTestingModule(...).compile()` risolve l'intero grafo DI (crea le
 * istanze via `new`, chiama i costruttori) MA non invoca gli hook del ciclo di
 * vita Nest (`onModuleInit`/`onApplicationBootstrap`) finché non si chiama
 * esplicitamente `moduleRef.init()`. Qui NON si chiama `.init()` e non si
 * chiama nemmeno `.close()` (che for a `onModuleDestroy`, gestito solo se
 * `.init()` è stato chiamato prima — stesso accorgimento già documentato in
 * `permissions.module.spec.ts`): il test verifica solo che il grafo DI sia
 * valido, non il comportamento a runtime della coda/worker. Questo è
 * esattamente il modo per evitare il blocco a tempo indefinito già avvenuto
 * in questo progetto con un `Test.createTestingModule` ingenuo su un modulo
 * che tocca Redis/Bull.
 */
describe('RentriSyncModule (DI wiring)', () => {
  it('risolve gli otto pezzi applicativi/infrastrutturali e il controller (R0 Task 4 + R1 Task 2)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), RentriSyncModule],
    }).compile()

    expect(moduleRef.get(SyncFIRToRENTRIUseCase)).toBeDefined()
    expect(moduleRef.get(TriggerBatchSyncUseCase)).toBeDefined()
    expect(moduleRef.get(GetSyncStatusUseCase)).toBeDefined()
    expect(moduleRef.get(RENTRISyncQueue)).toBeDefined()
    expect(moduleRef.get(RENTRISyncJobProcessor)).toBeDefined()
    expect(moduleRef.get(RENTRISyncLogRepository)).toBeDefined()
    expect(moduleRef.get(TrasmettiFIRSecondoModalitaUseCase)).toBeDefined()
    expect(moduleRef.get(ConfermaLegameRENTRIUseCase)).toBeDefined()
    expect(moduleRef.get(RENTRISyncController)).toBeDefined()
    // Il controller del certificato accoda i FIR riaperti: vive qui perche' la coda e' qui.
    expect(moduleRef.get(RentriCredentialController)).toBeDefined()

    // RENTRIApiClient viene da RentriModule (importato): conferma che
    // l'iniezione cross-modulo funziona davvero, non solo che ogni pezzo si
    // risolva in isolamento.
    expect(moduleRef.get(RENTRIApiClient)).toBeDefined()

    // R2 Task 4: cercare/acquisire/rilasciare un formulario esistente.
    expect(moduleRef.get(CercaFormulariRENTRIUseCase)).toBeDefined()
    expect(moduleRef.get(AcquisisciFormularioRENTRIUseCase)).toBeDefined()
    expect(moduleRef.get(RilasciaFormularioRENTRIUseCase)).toBeDefined()
    // Il token della porta verso il Task 5 (non ancora implementato) deve
    // comunque risolversi, con l'adapter placeholder — altrimenti
    // AcquisisciFormularioRENTRIUseCase stesso non si costruirebbe.
    expect(moduleRef.get(CREA_FIR_DA_FORMULARIO_RENTRI_PORT)).toBeDefined()

    // R2 Task 6: il controller REST dell'aggancio deve risolversi (stesso
    // errore già commesso una volta con RENTRISyncController, v. sopra — un
    // provider/controller dichiarato ma mai importato da AppModule non
    // basta).
    expect(moduleRef.get(RentriFormulariController)).toBeDefined()

    // R3 Task 2: il motore della UI (azioni RENTRI disponibili) — stesso
    // errore da non ripetere, il controller deve risolversi davvero, non
    // solo l'use case.
    expect(moduleRef.get(GetAzioniDisponibiliUseCase)).toBeDefined()
    expect(moduleRef.get(RentriFirLifecycleController)).toBeDefined()

    // R3 Task 4: accettazione/respingimento del carico — stesso motivo,
    // deve risolversi anche il controller che lo espone (già verificato
    // sopra), non solo lo use case in isolamento.
    expect(moduleRef.get(AccettaORespingiFIRUseCase)).toBeDefined()

    // R3 Task 5: annullamento del formulario, con nota — stesso motivo,
    // stesso errore ricorrente da non ripetere: deve risolversi anche qui,
    // non restare orfano (v. `AccettaORespingiFIRUseCase` sopra).
    expect(moduleRef.get(AnnullaFIRRentriUseCase)).toBeDefined()

    // R3 Task 6: allegati del formulario — stesso motivo, stesso errore
    // ricorrente da non ripetere: deve risolversi anche qui (il controller
    // che lo espone è lo stesso RentriFirLifecycleController già verificato
    // sopra, con GestisciAllegatiFIRUseCase iniettato in più).
    expect(moduleRef.get(GestisciAllegatiFIRUseCase)).toBeDefined()

    // R3 Task 7: stampa PDF — stesso motivo, stesso errore ricorrente da non
    // ripetere: deve risolversi anche qui (stesso controller di sopra, con
    // ScaricaPdfFirUseCase iniettato in più).
    expect(moduleRef.get(ScaricaPdfFirUseCase)).toBeDefined()

    // FIR in viaggio P2: quantita' e trasporto, storico, ultimo trasporto di una targa e le due porte di
    // persistenza (stessi controller di sopra, con tre use case iniettati in piu'). Le porte sono anche
    // esportate: la creazione del FIR (modulo `fir`) salva i dati di viaggio noti.
    expect(moduleRef.get(InviaDatiViaggioFirRentriUseCase)).toBeDefined()
    expect(moduleRef.get(ElencaEventiFirRentriUseCase)).toBeDefined()
    expect(moduleRef.get(TrovaUltimoTrasportoAutomezzoUseCase)).toBeDefined()
    // FIR in viaggio P3: firma di partenza (stesso controller, un use case in piu').
    expect(moduleRef.get(FirmaPartenzaRentriUseCase)).toBeDefined()
    expect(moduleRef.get(AnnotazioneRentriUseCase)).toBeDefined()
    expect(moduleRef.get(SostaTecnicaRentriUseCase)).toBeDefined()
    expect(moduleRef.get(TrasbordoTotaleRentriUseCase)).toBeDefined()
    // FIR in viaggio P7: trasbordo parziale (crea il figlio con gli use case di creazione/emissione del modulo fir).
    expect(moduleRef.get(TrasbordoParzialeRentriUseCase)).toBeDefined()
    expect(moduleRef.get(ITrasbordoParzialeRepository)).toBeDefined()
    expect(moduleRef.get(RentriTrasbordoParzialeController)).toBeDefined()
    // FIR in viaggio P8: nuovo destinatario dopo un respingimento.
    expect(moduleRef.get(NuovoDestinatarioRentriUseCase)).toBeDefined()
    expect(moduleRef.get(IDestinatariSuccessiviRepository)).toBeDefined()
    expect(moduleRef.get(RentriNuovoDestinatarioController)).toBeDefined()
    // FIR in viaggio P9: xFIR collegato al flusso.
    expect(moduleRef.get(ScaricaXfirUseCase)).toBeDefined()
    expect(moduleRef.get(ValidaXfirUseCase)).toBeDefined()
    expect(moduleRef.get(ElencaXfirUseCase)).toBeDefined()
    expect(moduleRef.get(ArchiviaXfirAEsitoFinale)).toBeDefined()
    expect(moduleRef.get(IXfirRentriRepository)).toBeDefined()
    expect(moduleRef.get(RentriXfirController)).toBeDefined()
    // FIR in viaggio P10: quarta copia digitale.
    expect(moduleRef.get(ICopieRentriRepository)).toBeDefined()
    expect(moduleRef.get(CaricaQuartaCopiaUseCase)).toBeDefined()
    expect(moduleRef.get(AggiornaCopieRentriUseCase)).toBeDefined()
    expect(moduleRef.get(ConfermaCopiaRicevutaUseCase)).toBeDefined()
    expect(moduleRef.get(LeggiCopieFirUseCase)).toBeDefined()
    expect(moduleRef.get(RentriCopieController)).toBeDefined()
    // FIR in viaggio P12: trasmissione dei dati dei FIR pericolosi.
    expect(moduleRef.get(ITrasmissioniRentriRepository)).toBeDefined()
    expect(moduleRef.get(TrasmettiFirPericolosoUseCase)).toBeDefined()
    expect(moduleRef.get(AnnullaTrasmissioneFirUseCase)).toBeDefined()
    expect(moduleRef.get(LeggiTrasmissioniFirUseCase)).toBeDefined()
    expect(moduleRef.get(ElencaFirPericolosiDaTrasmettereUseCase)).toBeDefined()
    expect(moduleRef.get(RentriTrasmissioniController)).toBeDefined()
    // FIR in viaggio P11: copie cartacee.
    expect(moduleRef.get(ICopieCartaceeRentriRepository)).toBeDefined()
    expect(moduleRef.get(CaricaCopiaCartaceaUseCase)).toBeDefined()
    expect(moduleRef.get(AggiornaCopieCartaceeRentriUseCase)).toBeDefined()
    expect(moduleRef.get(ConfermaCopiaCartaceaUseCase)).toBeDefined()
    expect(moduleRef.get(ScaricaCopiaCartaceaUseCase)).toBeDefined()
    expect(moduleRef.get(RentriCopieCartaceeController)).toBeDefined()
    // Il job deve ricevere davvero lo use case delle copie (e' `@Optional()`: senza wiring non si aggiornerebbero mai).
    expect((moduleRef.get(RentriRiconciliazioneJob) as any).aggiornaCopie).toBeDefined()
    // WIRING REALE: il provider che l'emissione usa deve avere il repository del legame, altrimenti lo skip dei
    // figli di trasbordo parziale non scatta mai (nei test unitari lo si passa a mano). Si prova col modulo vero:
    // per un figlio nulla viene accodato.
    const trasmetti = moduleRef.get(TrasmettiFIRSecondoModalitaUseCase)
    const leggiOrigine = jest
      .spyOn(moduleRef.get(ITrasbordoParzialeRepository), 'leggiOrigine')
      .mockResolvedValue({ origineFirId: 'o', origineNumero: 'BCDFGH00020ZD', causale: 'c' })
    const accoda = jest.spyOn(moduleRef.get(RENTRISyncQueue), 'addSyncJob')
    expect(await trasmetti.eseguiSeAutomatica({ firId: 'figlio', tenantId: 't' })).toEqual({
      avviata: false,
      motivo: 'FIGLIO_TRASBORDO_PARZIALE',
    })
    expect(leggiOrigine).toHaveBeenCalledWith('t', 'figlio')
    expect(accoda).not.toHaveBeenCalled()
    expect(moduleRef.get(IDatiViaggioFirRepository)).toBeDefined()
    expect(moduleRef.get(IEventiFirRentriRepository)).toBeDefined()

    // R5 Task 4/5: riconciliazione periodica + i due job schedulati che ne
    // dipendono/l'accompagnano (allarmi Prometheus).
    expect(moduleRef.get(RiconciliaStatoRentriUseCase)).toBeDefined()
    expect(moduleRef.get(RentriRiconciliazioneJob)).toBeDefined()
    expect(moduleRef.get(RentriCertificatoScadenzaJob)).toBeDefined()

    // R6 — scorta di numeri FIR pre-vidimati: stesso motivo, stesso errore
    // ricorrente da non ripetere (v. `RentriVidimazioneClient`, corretto e
    // provato ma mai cablato prima d'ora). Deve risolversi anche il
    // controller REST, non solo i singoli use case in isolamento.
    expect(moduleRef.get(RentriScortaRepository)).toBeDefined()
    expect(moduleRef.get(ElencaBlocchiRentriUseCase)).toBeDefined()
    expect(moduleRef.get(GetScortaRentriUseCase)).toBeDefined()
    expect(moduleRef.get(AvviaVidimazioneScortaUseCase)).toBeDefined()
    expect(moduleRef.get(ImpostaBloccoPredefinitoUseCase)).toBeDefined()
    expect(moduleRef.get(VerificaEmissionePossibileRentriUseCase)).toBeDefined()
    expect(moduleRef.get(ConsumaNumeroVidimatoUseCase)).toBeDefined()
    expect(moduleRef.get(RentriRifornimentoScortaJob)).toBeDefined()
    expect(moduleRef.get(RentriTrasmissioniSospeseJob)).toBeDefined()
    expect(moduleRef.get(RentriScortaController)).toBeDefined()

    // Nessun moduleRef.close(): onModuleInit non è mai stato invocato
    // (niente connessioni reali aperte), quindi non c'è nulla da chiudere.
  })

  /**
   * I costruttori di questi due use case hanno parametri opzionali in coda: un `useFactory` con l'ordine sbagliato
   * compilerebbe lo stesso e darebbe `undefined` a runtime (la firma con credenziale personale sparirebbe in silenzio).
   */
  it('la DI blinda l ordine dei parametri opzionali di firma (archiviaXfir, risolviCredenziale, credenziali)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), RentriSyncModule],
    }).compile()

    const completa = moduleRef.get(CompletaOperazioneConFirmaUseCase) as unknown as Record<
      string,
      unknown
    >
    expect(completa.archiviaXfir).toBeInstanceOf(ArchiviaXfirAEsitoFinale)
    expect(completa.risolviCredenziale).toBeDefined()

    const sessione = moduleRef.get(GestisciSessioneFirmaRentriUseCase) as unknown as Record<
      string,
      unknown
    >
    expect(sessione.credenziali).toBeDefined()
    expect(sessione.completaOperazioneConFirma).toBe(completa)

    // Il limite dei ritentativi xFIR e' quello su Redis (con ripiego), non la mappa in memoria.
    const archivia = moduleRef.get(ArchiviaXfirAEsitoFinale) as unknown as Record<string, unknown>
    expect(archivia.limite).toBeInstanceOf(LimiteRitentativiXfirProvider)

    // La vista delle copie senza FIR locale e' UNA sola, su Redis: controller, job e use case la condividono.
    const vista = moduleRef.get(VISTA_SENZA_FIR_LOCALE)
    expect(vista).toBeInstanceOf(VistaSenzaFirLocaleProvider)
    const digitali = moduleRef.get(AggiornaCopieRentriUseCase) as unknown as Record<string, unknown>
    const cartacee = moduleRef.get(AggiornaCopieCartaceeRentriUseCase) as unknown as Record<
      string,
      Record<string, unknown>
    >
    expect(digitali.vista).toBe(vista)
    expect((digitali.avvisi as unknown as Record<string, unknown>).vista).toBe(vista)
    expect(cartacee.avvisi.vista).toBe(vista)
    const controller = moduleRef.get(RentriCopieController) as unknown as Record<string, unknown>
    expect(controller.aggiornaCopie).toBe(digitali)
    const job = moduleRef.get(RentriRiconciliazioneJob) as unknown as Record<string, unknown>
    expect(job.aggiornaCopie).toBe(digitali)
    expect(job.aggiornaCopieCartacee).toBe(cartacee)
  })

  /**
   * R0 Task 4 aveva scoperto otto pezzi cablati in DI ma MAI importati da
   * `AppModule` (dichiarare un provider in questo modulo non basta: se
   * `RentriSyncModule` stesso non è nell'array `imports` di `AppModule`,
   * l'intero sottosistema resta irraggiungibile a runtime). Questo test
   * verifica la METADATA del decoratore `@Module` di `AppModule` (via
   * `Reflect`, nessuna istanza creata, nessuna connessione aperta) invece di
   * fidarsi di una lettura a occhio del sorgente — non ripete l'errore.
   */
  it('RentriSyncModule è importato da AppModule (non basta dichiararlo)', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[]

    expect(imports).toBeDefined()
    expect(imports).toContain(RentriSyncModule)
  })
})
