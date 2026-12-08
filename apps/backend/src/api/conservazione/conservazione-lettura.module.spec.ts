import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { RedisService } from '../../auth/services/redis.service'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { ScaricaXfirUseCase } from '../../application/rentri/scarica-xfir.use-case'
import { RiscaricaXfirService } from '../../application/conservazione/riscarica-xfir.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { ConservazioneLetturaModule } from './conservazione-lettura.module'
import { PacchettiConservazioneController } from './pacchetti-conservazione.controller'

describe('ConservazioneLetturaModule (DI wiring)', () => {
  it('risolve controller e servizi di lettura, Riprova e Annulla con la DI di Nest', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          // Non dipende dall'ambiente della macchina: JWT_SECRET serve solo a costruire il modulo di auth.
          load: [() => ({ JWT_SECRET: 'test-secret-di-prova-0123456789abcdef0123456789' })],
        }),
        ConservazioneLetturaModule,
      ],
    })
      // Redis finto: il vero RedisService apre una connessione e, senza server, il test resta appeso.
      .overrideProvider(RedisService)
      .useValue({ onModuleDestroy: jest.fn() })
      .compile()

    expect(moduleRef.get(PacchettiConservazioneController)).toBeDefined()
    expect(moduleRef.get(LetturaConservazioneService)).toBeDefined()
    expect(moduleRef.get(RiprovaPacchettoService)).toBeDefined()
    // L'iniezione cross-modulo: il servizio riceve proprio il caso d'uso di RentriSyncModule (stessa istanza).
    const riscarica = moduleRef.get(RiscaricaXfirService)
    expect(riscarica).toBeDefined()
    const scarica = moduleRef.get(ScaricaXfirUseCase, { strict: false })
    expect(scarica).toBeInstanceOf(ScaricaXfirUseCase)
    expect((riscarica as unknown as { scarica: unknown }).scarica).toBe(scarica)

    await moduleRef.close()
  })
})
