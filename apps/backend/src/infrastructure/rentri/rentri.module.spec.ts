import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { RentriModule } from './rentri.module'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriCodificheClient } from './codifiche/rentri-codifiche.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriCredentialService } from './rentri-credential.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriModalitaLegameService } from './rentri-modalita-legame.service'
import { RentriUnitaLocaleService } from './rentri-unita-locale.service'
import { RentriAnagraficheClient } from './rentri-anagrafiche.client'
import { RentriRegistriClient } from './rentri-registri.client'
import { RentriVidimazioneClient } from './rentri-vidimazione.client'
import { RentriRateLimiterService } from './rentri-rate-limiter.service'
import { DisponibilitaRentriService } from './disponibilita/disponibilita-rentri.service'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { RentriCopieClient } from './rentri-copie.client'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'
import { SincronizzaSitiUseCase } from '../../application/rentri/use-cases/sincronizza-siti.use-case'
import { RentriModalitaLegameController } from '../../api/rentri/rentri-modalita-legame.controller'
import { RentriUnitaLocaleController } from '../../api/rentri/rentri-unita-locale.controller'
import { RentriSitiController } from '../../api/rentri/rentri-siti.controller'
import { RentriDiagnosticaController } from '../../api/rentri/rentri-diagnostica.controller'
import { RuoloEffettivoModule } from '../../api/me/ruolo-effettivo.module'
import { GetRentriDiagnosticaUseCase } from '../../application/rentri/get-rentri-diagnostica.use-case'

/**
 * DI smoke test per RentriModule (cablato in AppModule).
 *
 * `.compile()` risolve l'intero grafo DI (provider, controller, RENTRI_CONFIG,
 * resolver, credential service) SENZA invocare i lifecycle hooks → nessuna
 * connessione reale. Intercetta errori di wiring senza infrastruttura.
 */
describe('RentriModule (DI wiring)', () => {
  it('risolve client, auth, firma, credential service/resolver, modalità legame e controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        // Globale in AppModule: serve a RolesGuard dei controller del modulo
        RuoloEffettivoModule,
        RentriModule,
      ],
    }).compile()

    expect(moduleRef.get(RENTRIApiClient)).toBeDefined()
    expect(moduleRef.get(RentriCodificheClient)).toBeDefined()
    expect(moduleRef.get(RentriAuthService)).toBeDefined()
    expect(moduleRef.get(RentriSignatureService)).toBeDefined()
    expect(moduleRef.get(RentriCredentialService)).toBeDefined()
    expect(moduleRef.get(RentriCredentialResolver)).toBeDefined()
    expect(moduleRef.get(RentriModalitaLegameService)).toBeDefined()
    expect(moduleRef.get(RentriModalitaLegameController)).toBeDefined()
    expect(moduleRef.get(RentriUnitaLocaleService)).toBeDefined()
    expect(moduleRef.get(RentriUnitaLocaleController)).toBeDefined()
    expect(moduleRef.get(RentriAnagraficheClient)).toBeDefined()
    expect(moduleRef.get(RentriVidimazioneClient)).toBeDefined()
    expect(moduleRef.get(RentriRegistriClient)).toBeDefined()
    expect(moduleRef.get(SincronizzaSitiUseCase)).toBeDefined()
    expect(moduleRef.get(RentriSitiController)).toBeDefined()
    expect(moduleRef.get(RentriRateLimiterService)).toBeDefined()
    expect(moduleRef.get(GetRentriDiagnosticaUseCase)).toBeDefined()
    expect(moduleRef.get(RentriDiagnosticaController)).toBeDefined()

    await moduleRef.close()
  })

  // Piano FIR in viaggio, P0 T5: i tre client erano corretti e provati contro
  // la fake ma non registrati in alcun modulo (inerti). Ora sono provider
  // esportati, ancora senza use case.
  it('registra e esporta i client di xFIR, copie e trasmissioni, col limitatore per tenant', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        RuoloEffettivoModule,
        RentriModule,
      ],
    }).compile()

    const limitatore = moduleRef.get(RentriRateLimiterService)
    for (const classe of [RentriXfirClient, RentriCopieClient, RentriTrasmissioniClient]) {
      const client = moduleRef.get(classe)
      expect(client).toBeInstanceOf(classe)
      // Il limitatore e' un parametro opzionale del costruttore: in produzione
      // deve arrivare dal container, non restare `undefined`.
      expect((client as unknown as { rateLimiter?: unknown }).rateLimiter).toBe(limitatore)
    }

    await moduleRef.close()
  })

  // K4: il rilevatore passivo e' un provider esportato e ogni client che parla con l'ente
  // lo riceve dal container (parametro opzionale: senza, l'osservazione resterebbe spenta).
  it('registra il rilevatore passivo e lo inietta in ogni client verso l ente', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        RuoloEffettivoModule,
        RentriModule,
      ],
    }).compile()

    const rilevatore = moduleRef.get(DisponibilitaRentriService)
    expect(rilevatore).toBeInstanceOf(DisponibilitaRentriService)
    for (const classe of [
      RENTRIApiClient,
      RentriVidimazioneClient,
      RentriCodificheClient,
      RentriAnagraficheClient,
      RentriRegistriClient,
      RentriXfirClient,
      RentriCopieClient,
      RentriTrasmissioniClient,
    ]) {
      const client = moduleRef.get(classe as never) as unknown as { disponibilita?: unknown }
      expect(client.disponibilita).toBe(rilevatore)
    }

    await moduleRef.close()
  })
})
