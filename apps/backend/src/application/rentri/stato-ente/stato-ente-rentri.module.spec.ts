import { Test } from '@nestjs/testing'
import { ConfigModule } from '@nestjs/config'
import { BullModule, getQueueToken } from '@nestjs/bullmq'
import { StatoEnteRentriModule } from './stato-ente-rentri.module'
import { StatoEnteRentriService } from './stato-ente-rentri.service'
import { StatoEnteRedis } from './stato-ente.redis'
import { EventiStatoEnteRepository } from './eventi-stato-ente.repository'
import { AvvisiStatoEnteService } from './avvisi-stato-ente.service'
import { AvvisiEmailStatoEnteService } from './avvisi-email-stato-ente.service'
import { DichiaraDisservizioUseCase } from './dichiara-disservizio.use-case'
import { RentriStatoEnteController } from '../../../api/rentri/rentri-stato-ente.controller'
import { RentriSondaEnteJob } from '../../../infrastructure/jobs/rentri-sonda-ente.job'
import { RentriStatusClient } from '../../../infrastructure/rentri/rentri-status.client'

/** DI smoke test: i provider reali si risolvono. Senza `.init()`: niente connessioni ne' scheduler. */
describe('StatoEnteRentriModule (DI wiring)', () => {
  it('risolve servizio, store Redis, repository, avvisi, use case, client, job e controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        // Radice di Bull come in produzione (PermissionsModule); la coda e' sostituita da un finto: niente Redis.
        BullModule.forRoot({ connection: { host: '127.0.0.1', port: 1, lazyConnect: true } }),
        StatoEnteRentriModule,
      ],
    })
      .overrideProvider(getQueueToken('audit-logging'))
      .useValue({ add: jest.fn(), close: jest.fn() })
      .compile()

    for (const token of [
      StatoEnteRentriService,
      StatoEnteRedis,
      EventiStatoEnteRepository,
      AvvisiStatoEnteService,
      AvvisiEmailStatoEnteService,
      DichiaraDisservizioUseCase,
      RentriStatusClient,
      RentriSondaEnteJob,
      RentriStatoEnteController,
    ]) {
      expect(moduleRef.get(token)).toBeDefined()
    }
    await moduleRef.close()
  })
})
