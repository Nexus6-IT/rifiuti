import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { AvvisiConservazioneService } from '../../application/conservazione/avvisi-conservazione.service'
import { RiepilogoEmailConservazioneService } from '../../application/conservazione/riepilogo-email-conservazione.service'
import { RedisService } from '../../auth/services/redis.service'
import { ConservazioneAvvisiJob } from '../../infrastructure/jobs/conservazione-avvisi.job'
import { ConservazioneAvvisiModule } from './conservazione-avvisi.module'

describe('ConservazioneAvvisiModule (DI wiring)', () => {
  it('risolve servizio e job degli avvisi con la DI di Nest', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ JWT_SECRET: 'test-secret-di-prova-0123456789abcdef0123456789' })],
        }),
        ConservazioneAvvisiModule,
      ],
    })
      .overrideProvider(RedisService)
      .useValue({ onModuleDestroy: jest.fn() })
      .compile()

    expect(moduleRef.get(AvvisiConservazioneService)).toBeDefined()
    expect(moduleRef.get(RiepilogoEmailConservazioneService)).toBeDefined()
    expect(moduleRef.get(ConservazioneAvvisiJob, { strict: false })).toBeDefined()

    await moduleRef.close()
  })
})
