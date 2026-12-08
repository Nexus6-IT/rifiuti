/**
 * ConfigurazioneConservazioneController con pipe, guard dei ruoli e filtro reali e servizio finto:
 * validazione del DTO, ruoli (metadata e comportamento), azienda selezionata, ruolo effettivo.
 */
import {
  ConflictException,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common'
import { APP_FILTER, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ConfigurazioneConservazioneController } from './configurazione-conservazione.controller'
import { ConfigurazioneConservazioneService } from '../../application/conservazione/configurazione-conservazione.service'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RICHIEDE_MODULO } from '../../core/decorators/richiede-modulo.decorator'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'

const TENANT = '5a5a5a5a-0000-4000-8000-0000000000bb'

describe('ConfigurazioneConservazioneController', () => {
  describe('metadata', () => {
    const reflector = new Reflector()
    const proto = ConfigurazioneConservazioneController.prototype as any
    const ruoli = (nome: string) => reflector.get<string[]>(ROLES_KEY, proto[nome])

    it('il controller richiede il modulo conservazione', () => {
      expect(reflector.get(RICHIEDE_MODULO, ConfigurazioneConservazioneController)).toEqual([
        'conservazione',
      ])
    })

    it('ogni rotta, lettura compresa, e solo per ADMIN e SUPER_ADMIN', () => {
      for (const n of ['leggi', 'imposta', 'verifica', 'impostaVersamentoAttivo']) {
        expect(ruoli(n)).toEqual(['SUPER_ADMIN', 'ADMIN'])
      }
    })

    it('ogni rotta pubblica ha @Roles esplicito', () => {
      const metodi = Object.getOwnPropertyNames(proto).filter(
        n => n !== 'constructor' && typeof proto[n] === 'function' && n !== 'amministratore'
      )
      expect(metodi.sort()).toEqual(
        ['imposta', 'impostaVersamentoAttivo', 'leggi', 'verifica'].sort()
      )
      for (const n of metodi) expect(ruoli(n)?.length).toBeGreaterThan(0)
    })
  })

  describe('HTTP', () => {
    let app: INestApplication
    let servizio: Record<string, jest.Mock>
    let ruolo = 'ADMIN'
    let ruoloEffettivo: jest.Mock

    const dtoValido = {
      conservatore: 'fake',
      ambiente: 'TEST',
      idArchivio: 'ARCH-1',
      credenziali: { apiKey: 'k' },
      classiDocumentali: { REGISTRO: 'REG' },
      tipiAttivi: ['REGISTRO'],
      responsabileNome: 'Mario Rossi',
      responsabileRuolo: 'Responsabile della conservazione',
      onboarding: { DPA_ACCETTATO: true },
      dataInizio: '2026-01-01',
      versione: 0,
    }

    beforeEach(async () => {
      ruolo = 'ADMIN'
      ruoloEffettivo = jest.fn().mockResolvedValue('ADMIN')
      servizio = {
        leggi: jest.fn().mockResolvedValue({ versione: 1 }),
        imposta: jest.fn().mockResolvedValue({ versione: 1 }),
        verifica: jest.fn().mockResolvedValue({ esito: { ok: true, dettaglio: 'ok' } }),
        impostaVersamentoAttivo: jest.fn().mockResolvedValue({ versamentoAttivo: true }),
      }
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const moduleRef = await Test.createTestingModule({
        controllers: [ConfigurazioneConservazioneController],
        providers: [
          { provide: ConfigurazioneConservazioneService, useValue: servizio },
          { provide: RuoloEffettivoService, useValue: { accesso: jest.fn(), ruoloEffettivo } },
          { provide: APP_FILTER, useValue: new HttpExceptionFilter(logger) },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: ExecutionContext) => {
            const req = ctx.switchToHttp().getRequest()
            const senza = !!req.headers['x-senza-azienda']
            req.user = {
              id: 'utente-1',
              tenantId: senza ? undefined : 'altro-tenant-del-token',
              role: ruolo,
            }
            if (!senza) req.tenantId = TENANT
            return true
          },
        })
        .compile()
      app = moduleRef.createNestApplication()
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
      )
      await app.init()
    })

    afterEach(async () => {
      await app.close()
    })

    it('GET: legge con l azienda selezionata (non quella del token)', async () => {
      await request(app.getHttpServer()).get('/conservazione/configurazione').expect(200)
      expect(servizio.leggi).toHaveBeenCalledWith(TENANT)
    })

    it('GET senza azienda selezionata: errore, servizio mai chiamato', async () => {
      const r = await request(app.getHttpServer())
        .get('/conservazione/configurazione')
        .set('x-senza-azienda', '1')
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(servizio.leggi).not.toHaveBeenCalled()
    })

    it('VIEWER e OPERATOR: 403 su ogni rotta, lettura compresa, servizio mai chiamato', async () => {
      for (const r of ['VIEWER', 'OPERATOR']) {
        ruolo = r
        await request(app.getHttpServer()).get('/conservazione/configurazione').expect(403)
        await request(app.getHttpServer())
          .put('/conservazione/configurazione')
          .send(dtoValido)
          .expect(403)
        await request(app.getHttpServer())
          .post('/conservazione/configurazione/verifica')
          .expect(403)
        await request(app.getHttpServer())
          .patch('/conservazione/configurazione/versamento-attivo')
          .send({ attivo: true, versione: 1 })
          .expect(403)
      }
      for (const s of Object.values(servizio)) expect(s).not.toHaveBeenCalled()
    })

    it('un ADMIN del token ma solo VIEWER nell azienda scelta: 403 e niente scritto', async () => {
      ruoloEffettivo.mockResolvedValue('VIEWER')
      const r = await request(app.getHttpServer())
        .patch('/conservazione/configurazione/versamento-attivo')
        .send({ attivo: true, versione: 1 })
      expect(r.status).toBe(403)
      expect(servizio.impostaVersamentoAttivo).not.toHaveBeenCalled()
      await request(app.getHttpServer()).get('/conservazione/configurazione').expect(403)
      expect(servizio.leggi).not.toHaveBeenCalled()
    })

    it('PUT: dto valido passa al servizio con utente e azienda', async () => {
      await request(app.getHttpServer())
        .put('/conservazione/configurazione')
        .send(dtoValido)
        .expect(200)
      expect(servizio.imposta).toHaveBeenCalledWith(TENANT, 'utente-1', dtoValido)
    })

    it('PUT: campi mancanti, di troppo o di tipo sbagliato: 400', async () => {
      const put = (corpo: object) =>
        request(app.getHttpServer()).put('/conservazione/configurazione').send(corpo)
      await put({ conservatore: 'fake', ambiente: 'TEST', versione: 0 }).expect(400)
      await put({ ...dtoValido, versione: -1 }).expect(400)
      await put({ ...dtoValido, versamentoAttivo: true }).expect(400)
      await put({ ...dtoValido, tipiAttivi: 'REGISTRO' }).expect(400)
      await put({ ...dtoValido, onboarding: ['DPA_ACCETTATO'] }).expect(400)
      await put({ ...dtoValido, dataInizio: 2026 }).expect(400)
      expect(servizio.imposta).not.toHaveBeenCalled()
    })

    it('PUT: i 409 del servizio arrivano nel body', async () => {
      servizio.imposta.mockRejectedValue(
        new ConflictException({ error: 'VERSIONE_SUPERATA', message: 'Ricarica' })
      )
      const r = await request(app.getHttpServer())
        .put('/conservazione/configurazione')
        .send(dtoValido)
      expect(r.status).toBe(409)
      expect(JSON.stringify(r.body)).toContain('VERSIONE_SUPERATA')
    })

    it('POST verifica: passa azienda e utente', async () => {
      await request(app.getHttpServer()).post('/conservazione/configurazione/verifica').expect(200)
      expect(servizio.verifica).toHaveBeenCalledWith(TENANT, 'utente-1')
    })

    it('PATCH versamento-attivo: dto valido; attivo non booleano o versione mancante: 400', async () => {
      await request(app.getHttpServer())
        .patch('/conservazione/configurazione/versamento-attivo')
        .send({ attivo: true, versione: 2 })
        .expect(200)
      expect(servizio.impostaVersamentoAttivo).toHaveBeenCalledWith(TENANT, 'utente-1', {
        attivo: true,
        versione: 2,
      })
      await request(app.getHttpServer())
        .patch('/conservazione/configurazione/versamento-attivo')
        .send({ attivo: 'si', versione: 2 })
        .expect(400)
      await request(app.getHttpServer())
        .patch('/conservazione/configurazione/versamento-attivo')
        .send({ attivo: true })
        .expect(400)
    })
  })
})
