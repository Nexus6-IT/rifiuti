import { Module } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { HttpModule } from '@nestjs/axios'
import { LoggerModule } from '../../core/logger/logger.module'
import { MetricsModule } from '../../core/metrics/metrics.module'
import { PrismaModule } from '../persistence/prisma.module'
import { RENTRI_CONFIG, loadRentriConfig } from './rentri-config'
import { RentriCredentialService } from './rentri-credential.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriModalitaLegameService } from './rentri-modalita-legame.service'
import { RentriUnitaLocaleService } from './rentri-unita-locale.service'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriVidimazioneClient } from './rentri-vidimazione.client'
import { RentriCodificheClient } from './codifiche/rentri-codifiche.client'
import { RentriAnagraficheClient } from './rentri-anagrafiche.client'
import { RentriRegistriClient } from './rentri-registri.client'
import { RentriRateLimiterService } from './rentri-rate-limiter.service'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { RentriCopieClient } from './rentri-copie.client'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'
import { RedisConfig } from '../cache/redis.config'
import { DisponibilitaRentriService } from './disponibilita/disponibilita-rentri.service'
import { SincronizzaSitiUseCase } from '../../application/rentri/use-cases/sincronizza-siti.use-case'
import { GetRentriDiagnosticaUseCase } from '../../application/rentri/get-rentri-diagnostica.use-case'
import { RentriModalitaLegameController } from '../../api/rentri/rentri-modalita-legame.controller'
import { RentriUnitaLocaleController } from '../../api/rentri/rentri-unita-locale.controller'
import { RentriSitiController } from '../../api/rentri/rentri-siti.controller'
import { RentriDiagnosticaController } from '../../api/rentri/rentri-diagnostica.controller'

/**
 * RentriModule — sottosistema di interoperabilità RENTRI (client + auth + firma).
 *
 * Pronto a connettersi: si collega all'ambiente reale RENTRI (demo/prod) con
 * autenticazione ModI (Bearer self-issued + Agid-JWT-Signature). Richiede
 * certificato + chiave privata negli env (vedi `.env.example`); senza,
 * l'handshake reale non può avvenire (il codice resta comunque completo).
 * Nei test automatici l'ambiente reale è sostituito dalla fake fedele al
 * contratto in `tools/rentri-fake` (v. `docs/audits/rentri-conformita-2026-07-25/README.md`).
 */
@Module({
  imports: [ConfigModule, HttpModule, LoggerModule, MetricsModule, PrismaModule],
  controllers: [
    RentriModalitaLegameController,
    RentriUnitaLocaleController,
    RentriSitiController,
    RentriDiagnosticaController,
  ],
  providers: [
    {
      provide: RENTRI_CONFIG,
      useFactory: (config: ConfigService) => loadRentriConfig(config),
      inject: [ConfigService],
    },
    RentriCredentialService,
    RentriCredentialResolver,
    RentriAuthService,
    RentriSignatureService,
    RentriModalitaLegameService,
    RentriUnitaLocaleService,
    RENTRIApiClient,
    // R6 — scorta di numeri pre-vidimati: v. `docs/audits/rentri-vidimazione-e-qr-2026-09-10.md`
    // §6 (client corretto e provato contro l'oracolo, ma mai registrato in
    // alcun modulo prima d'ora — inerte, stesso difetto già chiuso per
    // l'annullamento del formulario).
    RentriVidimazioneClient,
    RentriCodificheClient,
    RentriAnagraficheClient,
    // F2-9: registro cronologico (dati-registri); la POST dei movimenti non si ritenta mai.
    RentriRegistriClient,
    // FIR in viaggio (P0 T5): client di xFIR, copie e trasmissioni, passano dal
    // limitatore per tenant; ancora senza use case.
    RentriXfirClient,
    RentriCopieClient,
    RentriTrasmissioniClient,
    SincronizzaSitiUseCase,
    // Terzo strato di resilienza (R5, task 1): rate limiter preventivo
    // per tenant. `RedisConfig` non ha un modulo dedicato che lo esporti
    // (v. `infrastructure/cache/redis.config.ts`) — dipende solo da
    // `ConfigService`, già disponibile qui tramite `ConfigModule` — quindi
    // è dichiarato come provider diretto, come già fa `PermissionsModule`.
    RedisConfig,
    RentriRateLimiterService,
    // K4: rilevatore passivo della disponibilita' dell'ente (finestra scorrevole + stato per servizio
    // in Redis). Osserva ogni tentativo HTTP dei client; un guasto di Redis non tocca mai la chiamata.
    DisponibilitaRentriService,
    // Diagnostica di sola lettura (R5 Task 3): NON dipende da RENTRIApiClient
    // (v. commento nell'use case) — deliberatamente, non un'omissione.
    GetRentriDiagnosticaUseCase,
  ],
  exports: [
    RENTRIApiClient,
    RentriVidimazioneClient,
    RentriCodificheClient,
    RentriAnagraficheClient,
    RentriRegistriClient,
    RentriXfirClient,
    RentriCopieClient,
    RentriTrasmissioniClient,
    RentriAuthService,
    RentriSignatureService,
    RentriCredentialService,
    RentriCredentialResolver,
    RentriModalitaLegameService,
    RentriUnitaLocaleService,
    SincronizzaSitiUseCase,
    RentriRateLimiterService,
    DisponibilitaRentriService,
    RENTRI_CONFIG,
  ],
})
export class RentriModule {}
