import { Controller, Get, INestApplication, Post } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { SkipThrottle, Throttle, ThrottlerModule } from '@nestjs/throttler'
import { sign } from 'jsonwebtoken'
import request from 'supertest'
import { LIMITI_GLOBALI } from './limiti-globali'
import { ThrottlerUtenteGuard } from './throttler-utente.guard'

const SEGRETO = process.env.JWT_SECRET ?? 'test-secret-ci-0123456789abcdef0123456789abcdef'

@Controller('prova')
class ProvaController {
  @Get('elenco')
  elenco() {
    return { ok: true }
  }

  @SkipThrottle({ short: true, medium: true, long: true })
  @Get('libera')
  libera() {
    return { ok: true }
  }

  @Throttle({ medium: { limit: 3, ttl: 60_000 } })
  @Post('stretta')
  stretta() {
    return { ok: true }
  }
}

const tk = (sub: string, chiave = SEGRETO) =>
  sign({ sub, type: 'access' }, chiave, {
    issuer: 'wasteflow.it',
    audience: 'wasteflow-api',
    expiresIn: '15m',
  })

describe('limite di frequenza globale per utente (Supertest)', () => {
  let app: INestApplication

  beforeEach(async () => {
    process.env.JWT_SECRET = SEGRETO
    const modulo = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        // Stessi limiti di produzione, tranne `short` (10/s): 101 richieste in sequenza la
        // supererebbero prima del limite al minuto che qui si vuole provare.
        ThrottlerModule.forRoot(LIMITI_GLOBALI.filter(l => l.name !== 'short')),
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

  const chiama = (t: string | null, path = '/prova/elenco') => {
    const r = request(app.getHttpServer()).get(path)
    return t ? r.set('Authorization', `Bearer ${t}`) : r
  }

  it("la 101a richiesta dello stesso utente e' 429, un secondo utente sullo stesso IP e' 200", async () => {
    const a = tk('utente-a')
    for (let i = 0; i < 100; i++) expect((await chiama(a)).status).toBe(200)
    const oltre = await chiama(a)
    expect(oltre.status).toBe(429)
    expect(oltre.headers['retry-after-medium']).toBeDefined()
    expect((await chiama(tk('utente-b'))).status).toBe(200)
  })

  it('token con sub inventati e firma falsa: tutti sullo stesso contatore IP, poi 429', async () => {
    let ultimo = 0
    for (let i = 0; i < 101; i++)
      ultimo = (await chiama(tk(`falso-${i}`, 'chiave-sbagliata-0123456789abcdef'))).status
    expect(ultimo).toBe(429)
  })

  it('senza token: limite per IP', async () => {
    let ultimo = 0
    for (let i = 0; i < 101; i++) ultimo = (await chiama(null)).status
    expect(ultimo).toBe(429)
  })

  it("i token falsi consumano il contatore dell'IP, non quello di un utente vero", async () => {
    for (let i = 0; i < 100; i++) await chiama(null)
    expect((await chiama(tk('utente-c'))).status).toBe(200)
  })

  it('@SkipThrottle resta rispettato', async () => {
    for (let i = 0; i < 120; i++) expect((await chiama(null, '/prova/libera')).status).toBe(200)
  })

  it('@Throttle sulla rotta resta rispettato, per utente', async () => {
    const post = (t: string) =>
      request(app.getHttpServer()).post('/prova/stretta').set('Authorization', `Bearer ${t}`)
    const a = tk('utente-d')
    for (let i = 0; i < 3; i++) expect((await post(a)).status).toBe(201)
    expect((await post(a)).status).toBe(429)
    expect((await post(tk('utente-e'))).status).toBe(201)
  })
})
