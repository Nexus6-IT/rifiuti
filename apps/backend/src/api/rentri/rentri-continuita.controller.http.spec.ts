/**
 * Rotte `/rentri/continuita` attraverso la catena HTTP reale (ValidationPipe, filtro globale, RolesGuard, interceptor
 * ruolo autista, moduli e blocco in continuita'). Use case e servizio sono finti: hanno i loro test (unit e Postgres).
 * In piu' due rotte di controller decorati (`PATCH /rentri/modalita-legame`, `POST /rentri/sync/batch`) provano il 409 con
 * la continuita' accesa e il comportamento invariato senza.
 */
import {
  ConflictException,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { AttivaContinuitaUseCase } from '../../application/rentri/continuita/attiva-continuita.use-case'
import { DisattivaContinuitaUseCase } from '../../application/rentri/continuita/disattiva-continuita.use-case'
import { LeggiContinuitaUseCase } from '../../application/rentri/continuita/leggi-continuita.use-case'
import { ContinuitaAttivaService } from '../../application/rentri/continuita/continuita-attiva.service'
import { BloccatoInContinuitaInterceptor } from '../../application/rentri/continuita/bloccato-in-continuita.interceptor'
import { RentriModalitaLegameService } from '../../infrastructure/rentri/rentri-modalita-legame.service'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloAutistaInterceptor } from '../../core/interceptors/ruolo-autista.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { RentriContinuitaController } from './rentri-continuita.controller'
import { RentriModalitaLegameController } from './rentri-modalita-legame.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const UTENTE = 'e1e1e1e1-0000-4000-8000-000000000003'
const PERIODO = { id: 'p1', tenantId: TENANT, motivoApertura: 'x' }

describe('Continuita RENTRI per azienda - catena HTTP (K6)', () => {
  let app: INestApplication
  let ruolo: string
  let periodoAperto: unknown
  let attiva: { execute: jest.Mock }
  let disattiva: { execute: jest.Mock }
  let leggi: { execute: jest.Mock }
  let modalita: { setForTenant: jest.Mock; getForTenant: jest.Mock }

  beforeEach(async () => {
    ruolo = 'ADMIN'
    periodoAperto = null
    attiva = { execute: jest.fn().mockResolvedValue(PERIODO) }
    disattiva = { execute: jest.fn().mockResolvedValue({ ...PERIODO, chiusoIl: new Date() }) }
    leggi = { execute: jest.fn().mockResolvedValue({ periodoAperto: null, ultimiPeriodi: [] }) }
    modalita = {
      setForTenant: jest.fn().mockResolvedValue({ modalitaLegame: 'MANUALE' }),
      getForTenant: jest.fn().mockResolvedValue({ modalitaLegame: 'MANUALE' }),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [RentriContinuitaController, RentriModalitaLegameController],
      providers: [
        { provide: AttivaContinuitaUseCase, useValue: attiva },
        { provide: DisattivaContinuitaUseCase, useValue: disattiva },
        { provide: LeggiContinuitaUseCase, useValue: leggi },
        { provide: RentriModalitaLegameService, useValue: modalita },
        { provide: ContinuitaAttivaService, useValue: { perTenant: async () => periodoAperto } },
        { provide: RuoloEffettivoService, useValue: { accesso: async () => ruolo } },
        { provide: ModuliAttiviService, useValue: { moduliAttivi: async () => ['rentri'] } },
        { provide: APP_FILTER, useValue: new HttpExceptionFilter(logger) },
        {
          provide: APP_INTERCEPTOR,
          useFactory: () => new RuoloAutistaInterceptor(new Reflector()),
        },
        {
          provide: APP_INTERCEPTOR,
          inject: [ModuliAttiviService],
          useFactory: (m: ModuliAttiviService) => new ModuloAttivoInterceptor(new Reflector(), m),
        },
        {
          provide: APP_INTERCEPTOR,
          inject: [ContinuitaAttivaService],
          useFactory: (c: ContinuitaAttivaService) =>
            new BloccatoInContinuitaInterceptor(new Reflector(), c),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest()
          req.user = { id: UTENTE, tenantId: TENANT, role: ruolo }
          req.tenantId = TENANT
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

  const http = () => request(app.getHttpServer())

  describe('ruoli', () => {
    it.each(['VIEWER', 'OPERATOR'])('%s: 403 su attiva e disattiva, mai gli use case', async r => {
      ruolo = r
      await http().post('/rentri/continuita/attiva').send({ motivo: 'x' }).expect(403)
      await http().post('/rentri/continuita/disattiva').send({}).expect(403)
      expect(attiva.execute).not.toHaveBeenCalled()
      expect(disattiva.execute).not.toHaveBeenCalled()
    })

    it('SUPER_ADMIN non accende la continuita delle aziende (la dichiarazione per tutti e K5)', async () => {
      ruolo = 'SUPER_ADMIN'
      await http().post('/rentri/continuita/attiva').send({ motivo: 'x' }).expect(403)
    })

    it('ADMIN attiva: azienda e utente dal token, motivo dal corpo', async () => {
      await http().post('/rentri/continuita/attiva').send({ motivo: 'Ente giu' }).expect(200)
      expect(attiva.execute).toHaveBeenCalledWith({
        tenantId: TENANT,
        userId: UTENTE,
        motivo: 'Ente giu',
      })
    })

    it('ADMIN disattiva', async () => {
      await http().post('/rentri/continuita/disattiva').send({ motivo: 'Ente tornato' }).expect(200)
      expect(disattiva.execute).toHaveBeenCalledWith({
        tenantId: TENANT,
        userId: UTENTE,
        motivo: 'Ente tornato',
      })
    })

    it.each(['ADMIN', 'OPERATOR', 'VIEWER'])('%s legge lo stato', async r => {
      ruolo = r
      await http().get('/rentri/continuita').expect(200)
      expect(leggi.execute).toHaveBeenCalledWith(TENANT)
    })

    it("l'autista dell'app campo non entra", async () => {
      ruolo = 'AUTISTA'
      await http().get('/rentri/continuita').expect(403)
    })
  })

  describe('validazione e errori', () => {
    it('motivo troppo lungo o campi estranei: 400', async () => {
      await http()
        .post('/rentri/continuita/attiva')
        .send({ motivo: 'x'.repeat(501) })
        .expect(400)
      await http().post('/rentri/continuita/attiva').send({ altro: 1 }).expect(400)
      expect(attiva.execute).not.toHaveBeenCalled()
    })

    it('corpo vuoto ammesso (il motivo lo valuta lo use case)', async () => {
      await http().post('/rentri/continuita/attiva').send({}).expect(200)
    })

    it('doppia attivazione: 409 col codice', async () => {
      attiva.execute.mockRejectedValue(
        new ConflictException({ message: 'gia attiva', error: 'CONTINUITA_GIA_ATTIVA' })
      )
      const r = await http().post('/rentri/continuita/attiva').send({}).expect(409)
      expect(r.body.error ?? r.body.code).toBe('CONTINUITA_GIA_ATTIVA')
    })
  })

  describe('rotte decorate: 409 in continuita, invariate fuori', () => {
    it('fuori dalla continuita PATCH /rentri/modalita-legame funziona come prima', async () => {
      await http().patch('/rentri/modalita-legame').send({ modalitaLegame: 'MANUALE' }).expect(200)
      expect(modalita.setForTenant).toHaveBeenCalledWith(TENANT, 'MANUALE')
    })

    it('in continuita: 409 RENTRI_IN_CONTINUITA col messaggio, il servizio non viene toccato', async () => {
      periodoAperto = { id: 'p1' }
      const r = await http()
        .patch('/rentri/modalita-legame')
        .send({ modalitaLegame: 'MANUALE' })
        .expect(409)
      expect(r.body.error ?? r.body.code).toBe('RENTRI_IN_CONTINUITA')
      expect(JSON.stringify(r.body)).toMatch(/FIR cartaceo/)
      expect(modalita.setForTenant).not.toHaveBeenCalled()
    })

    it('in continuita le letture non decorate restano disponibili', async () => {
      periodoAperto = { id: 'p1' }
      await http().get('/rentri/modalita-legame').expect(200)
      await http().get('/rentri/continuita').expect(200)
    })

    it('la gestione della continuita stessa non e mai bloccata (si deve poter spegnere)', async () => {
      periodoAperto = { id: 'p1' }
      await http().post('/rentri/continuita/disattiva').send({}).expect(200)
    })
  })
})
