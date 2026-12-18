import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { APP_INTERCEPTOR } from '@nestjs/core'
import { MODULE_METADATA } from '@nestjs/common/constants'
import { AppModule } from '../../../app.module'
import { TenantSwitchInterceptor } from '../../../core/interceptors/tenant-switch.interceptor'
import { ModuloAttivoInterceptor } from '../../../core/interceptors/modulo-attivo.interceptor'
import { RentriContinuitaController } from '../../../api/rentri/rentri-continuita.controller'
import { TrasmettiFIRSecondoModalitaUseCase } from '../trasmetti-fir-secondo-modalita.use-case'
import { RentriSyncModule } from '../rentri-sync.module'
import { RisolviNumeroVidimatoPerEmissione } from '../scorta/risolvi-numero-vidimato-per-emissione'
import { AttivaContinuitaUseCase } from './attiva-continuita.use-case'
import { BloccatoInContinuitaInterceptor } from './bloccato-in-continuita.interceptor'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { ContinuitaRentriModule } from './continuita-rentri.module'
import { DisattivaContinuitaUseCase } from './disattiva-continuita.use-case'
import { LeggiContinuitaUseCase } from './leggi-continuita.use-case'
import { PeriodiContinuitaRepository } from './periodi-continuita.repository'
import { StatoEnteLettore } from './stato-ente-lettore.port'
import { StatoEnteDaDisponibilita } from './stato-ente-da-disponibilita'
import { RentriRiallineamentoController } from '../../../api/rentri/rentri-riallineamento.controller'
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
import { PorteRiallineamentoRentri } from './riallineamento/porte-riallineamento'
import { AnnullaCopiaDifferitaUseCase } from './copie-differite/annulla-copia-differita.use-case'
import { CaricaCopiaDifferitaUseCase } from './copie-differite/carica-copia-differita.use-case'
import { CopieDifferiteRepository } from './copie-differite/copie-differite.repository'
import { SalvaCopiaDifferitaUseCase } from './copie-differite/salva-copia-differita.use-case'
import { RentriRiallineamentoJob } from '../../../infrastructure/jobs/rentri-riallineamento.job'

/**
 * DI smoke test (senza `.init()`: nessuna connessione, nessuno scheduler): i provider reali si risolvono, e i
 * consumatori di `ContinuitaAttivaService` (risolutore del numero, trasmissione) vedono la STESSA istanza.
 */
describe('ContinuitaRentriModule (DI wiring)', () => {
  it('risolve repository, servizio, use case, controller e la porta dello stato dell ente', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ContinuitaRentriModule,
      ],
    }).compile()
    for (const token of [
      PeriodiContinuitaRepository,
      ContinuitaAttivaService,
      LeggiContinuitaUseCase,
      AttivaContinuitaUseCase,
      DisattivaContinuitaUseCase,
      RentriContinuitaController,
      RiallineamentiRepository,
      AvvisiRiallineamentoService,
      CostruisciElencoUseCase,
      LeggiElencoRiallineamentoUseCase,
      SegnaVoceNonDovutaUseCase,
      RiprovaVoceRiallineamentoUseCase,
      RentriRiallineamentoController,
      EsecuzioneRiallineamentoRepository,
      PorteRiallineamentoRentri,
      EseguiVoceUseCase,
      RentriRiallineamentoJob,
      CopieDifferiteRepository,
      SalvaCopiaDifferitaUseCase,
      CaricaCopiaDifferitaUseCase,
      AnnullaCopiaDifferitaUseCase,
    ]) {
      expect(moduleRef.get(token, { strict: false })).toBeDefined()
    }
    expect(moduleRef.get(StatoEnteLettore, { strict: false })).toBeInstanceOf(
      StatoEnteDaDisponibilita
    )
  })

  it('la chiusura riceve la costruzione dell elenco di riallineamento (stessa istanza)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ContinuitaRentriModule,
      ],
    }).compile()
    const disattiva = moduleRef.get(DisattivaContinuitaUseCase, { strict: false })
    expect((disattiva as unknown as { elenco: unknown }).elenco).toBe(
      moduleRef.get(CostruisciElencoUseCase, { strict: false })
    )
  })

  it('RentriSyncModule: emissione e trasmissione ricevono il servizio di continuita', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), RentriSyncModule],
    }).compile()
    const servizio = moduleRef.get(ContinuitaAttivaService, { strict: false })
    expect((moduleRef.get(RisolviNumeroVidimatoPerEmissione) as any).continuita).toBe(servizio)
    expect((moduleRef.get(TrasmettiFIRSecondoModalitaUseCase) as any).continuita).toBe(servizio)
  })
})

describe('AppModule e continuita RENTRI', () => {
  it('importa ContinuitaRentriModule', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[]
    expect(imports).toContain(ContinuitaRentriModule)
  })

  it('BloccatoInContinuitaInterceptor sta dopo TenantSwitch e dopo ModuloAttivo', () => {
    const providers: any[] = Reflect.getMetadata('providers', AppModule)
    const ordine = providers
      .filter(p => p && typeof p === 'object' && p.provide === APP_INTERCEPTOR)
      .map(p => p.useClass)
    const iSwitch = ordine.indexOf(TenantSwitchInterceptor)
    const iModulo = ordine.indexOf(ModuloAttivoInterceptor)
    const iContinuita = ordine.indexOf(BloccatoInContinuitaInterceptor)
    expect(iContinuita).toBeGreaterThan(iModulo)
    expect(iModulo).toBeGreaterThan(iSwitch)
  })
})
