/**
 * La dependency injection di `SdiModule`: il grafo si compone e il controller delle fatture ricevute
 * si risolve. Solo `compile()`, senza `init()`: nessun hook di ciclo di vita, quindi niente database
 * né worker. Redis e la coda BullMQ, che si connetterebbero nel costruttore, sono sostituiti.
 */
import { getQueueToken } from '@nestjs/bullmq'
import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { ThrottlerModule } from '@nestjs/throttler'
import { CODA_FATTURAZIONE } from '../../application/fatturazione/elaborazioni.service'
import { ArchiviaFattureRicevuteService } from '../../application/sdi/ricevute/archivia-fatture-ricevute.service'
import { LetturaFattureRicevuteService } from '../../application/sdi/ricevute/lettura-fatture-ricevute.service'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { SemaforoCaricamentoFatture } from './fatture-ricevute-upload'
import { FattureRicevuteController } from './fatture-ricevute.controller'
import { SdiModule } from './sdi.module'

jest.mock('ioredis')

describe('SdiModule (DI)', () => {
  it('compone il modulo e risolve il controller delle fatture ricevute', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
        SdiModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(PrismaSistemaService)
      .useValue({})
      .overrideProvider(getQueueToken(CODA_FATTURAZIONE))
      .useValue({})
      .compile()

    for (const servizio of [
      FattureRicevuteController,
      ArchiviaFattureRicevuteService,
      LetturaFattureRicevuteService,
      SemaforoCaricamentoFatture,
    ]) {
      expect(moduleRef.get(servizio, { strict: false })).toBeInstanceOf(servizio)
    }
  })
})
