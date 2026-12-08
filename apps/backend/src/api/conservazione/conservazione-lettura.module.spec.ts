import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { RedisService } from '../../auth/services/redis.service'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { ConservazioneLetturaModule } from './conservazione-lettura.module'
import { PacchettiConservazioneController } from './pacchetti-conservazione.controller'

describe('ConservazioneLetturaModule (DI wiring)', () => {
  it('risolve controller e servizi di lettura, Riprova e Annulla con la DI di Nest', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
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

    await moduleRef.close()
  })
})
