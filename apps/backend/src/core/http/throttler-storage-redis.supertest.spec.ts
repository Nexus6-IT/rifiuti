import { Controller, Get, INestApplication } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { ThrottlerModule } from '@nestjs/throttler'
import { sign } from 'jsonwebtoken'
import request from 'supertest'
import { LIMITI_GLOBALI } from './limiti-globali'
import { ThrottlerUtenteGuard } from './throttler-utente.guard'
import { creaThrottlerStorage } from './throttler-storage-redis'

/**
 * Montaggio come in `app.module.ts` (`forRootAsync` + `creaThrottlerStorage`) con Redis IRRAGGIUNGIBILE:
 * l'API non deve rispondere 500, il limite per utente (pila 6) deve restare e la chiusura non deve pendere.
 */
const SEGRETO = process.env.JWT_SECRET ?? 'test-secret-ci-0123456789abcdef0123456789abcdef'

@Controller('prova')
class ProvaController {
  @Get('elenco')
  elenco() {
    return { ok: true }
  }
}

const tk = (sub: string) =>
  sign({ sub, type: 'access' }, SEGRETO, {
    issuer: 'wasteflow.it',
    audience: 'wasteflow-api',
    expiresIn: '15m',
  })

describe('limitatore globale con Redis irraggiungibile (Supertest)', () => {
  let app: INestApplication

  beforeEach(async () => {
    process.env.JWT_SECRET = SEGRETO
    const modulo = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ REDIS_HOST: '127.0.0.1', REDIS_PORT: '56699' })],
        }),
        ThrottlerModule.forRootAsync({
          inject: [ConfigService],
          useFactory: (config: ConfigService) => ({
            // `short` esclusa: 101 richieste in sequenza supererebbero i 10/s prima del limite al minuto.
            throttlers: LIMITI_GLOBALI.filter(l => l.name !== 'short'),
            storage: creaThrottlerStorage(config),
          }),
        }),
      ],
      controllers: [ProvaController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerUtenteGuard }],
    }).compile()
    app = modulo.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  const chiama = (t: string | null) => {
    const r = request(app.getHttpServer()).get('/prova/elenco')
    return t ? r.set('Authorization', `Bearer ${t}`) : r
  }

  it('mai 500; il limite per utente resta: la 101a e 429, un altro utente 200', async () => {
    const a = tk('utente-a')
    for (let i = 0; i < 100; i++) expect((await chiama(a)).status).toBe(200)
    expect((await chiama(a)).status).toBe(429)
    expect((await chiama(tk('utente-b'))).status).toBe(200)
  })

  it('senza token: limite per IP anche senza Redis', async () => {
    let ultimo = 0
    for (let i = 0; i < 101; i++) ultimo = (await chiama(null)).status
    expect(ultimo).toBe(429)
  })
})
