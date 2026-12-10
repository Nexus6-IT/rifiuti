/**
 * Rotte `/rentri/riallineamento` attraverso la catena HTTP reale (ValidationPipe, filtro globale, RolesGuard, interceptor
 * ruolo autista e moduli). Gli use case sono finti: hanno i loro test (unit e Postgres).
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
import {
  RiprovaVoceRiallineamentoUseCase,
  SegnaVoceNonDovutaUseCase,
} from '../../application/rentri/continuita/riallineamento/gestisci-voce-riallineamento.use-case'
import { LeggiElencoRiallineamentoUseCase } from '../../application/rentri/continuita/riallineamento/leggi-elenco.use-case'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloAutistaInterceptor } from '../../core/interceptors/ruolo-autista.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { RentriRiallineamentoController } from './rentri-riallineamento.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const UTENTE = 'e1e1e1e1-0000-4000-8000-000000000003'
const VOCE = 'b1b1b1b1-0000-4000-8000-0000000000b1'
const PERIODO = 'c1c1c1c1-0000-4000-8000-0000000000c1'
const RIGA = {
  id: VOCE,
  tenantId: TENANT,
  periodoId: PERIODO,
  tipo: 'COPIA_CARTACEA',
  oggettoTipo: 'FIR',
  oggettoId: 'd1d1d1d1-0000-4000-8000-0000000000d1',
  stato: 'NON_DOVUTA',
  scadenza: new Date('2027-01-08T00:00:00Z'),
  tentativi: 0,
  bloccataFino: null,
  ultimoErroreCodice: null,
  ultimoErrore: null,
  chiusaDa: UTENTE,
  createdAt: new Date('2026-12-09T15:00:00Z'),
  updatedAt: new Date('2026-12-10T15:00:00Z'),
}

describe('Riallineamento RENTRI - catena HTTP (K8a)', () => {
  let app: INestApplication
  let ruolo: string
  let moduli: string[]
  let leggi: { execute: jest.Mock }
  let nonDovuta: { execute: jest.Mock }
  let riprova: { execute: jest.Mock }

  beforeEach(async () => {
    ruolo = 'ADMIN'
    moduli = ['rentri']
    leggi = { execute: jest.fn().mockResolvedValue({ periodo: null, voci: [] }) }
    nonDovuta = { execute: jest.fn().mockResolvedValue(RIGA) }
    riprova = { execute: jest.fn().mockResolvedValue({ ...RIGA, stato: 'DA_FARE' }) }
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    } as never
    const moduleRef = await Test.createTestingModule({
      controllers: [RentriRiallineamentoController],
      providers: [
        { provide: LeggiElencoRiallineamentoUseCase, useValue: leggi },
        { provide: SegnaVoceNonDovutaUseCase, useValue: nonDovuta },
        { provide: RiprovaVoceRiallineamentoUseCase, useValue: riprova },
        { provide: RuoloEffettivoService, useValue: { accesso: async () => ruolo } },
        { provide: ModuliAttiviService, useValue: { moduliAttivi: async () => moduli } },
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

  describe('GET /rentri/riallineamento', () => {
    it.each(['ADMIN', 'OPERATOR', 'VIEWER'])('%s legge l elenco del tenant', async r => {
      ruolo = r
      await http().get('/rentri/riallineamento').expect(200)
      expect(leggi.execute).toHaveBeenCalledWith(TENANT, undefined)
    })

    it('passa il periodo indicato; un periodo che non e un uuid e 400', async () => {
      await http().get(`/rentri/riallineamento?periodo=${PERIODO}`).expect(200)
      expect(leggi.execute).toHaveBeenCalledWith(TENANT, PERIODO)
      await http().get('/rentri/riallineamento?periodo=abc').expect(400)
    })

    it('senza il modulo rentri: 403; l autista dell app campo non entra', async () => {
      moduli = []
      await http().get('/rentri/riallineamento').expect(403)
      moduli = ['rentri']
      ruolo = 'AUTISTA'
      await http().get('/rentri/riallineamento').expect(403)
      expect(leggi.execute).not.toHaveBeenCalled()
    })
  })

  describe('POST :id/non-dovuta', () => {
    it.each(['OPERATOR', 'VIEWER'])('%s: 403, mai lo use case', async r => {
      ruolo = r
      await http()
        .post(`/rentri/riallineamento/${VOCE}/non-dovuta`)
        .send({ motivo: 'x' })
        .expect(403)
      expect(nonDovuta.execute).not.toHaveBeenCalled()
    })

    it('ADMIN: azienda e utente dal token, motivo dal corpo; la risposta porta scadenzaIndicativa', async () => {
      const res = await http()
        .post(`/rentri/riallineamento/${VOCE}/non-dovuta`)
        .send({ motivo: 'Fatto dal portale' })
        .expect(200)
      expect(nonDovuta.execute).toHaveBeenCalledWith({
        tenantId: TENANT,
        userId: UTENTE,
        voceId: VOCE,
        motivo: 'Fatto dal portale',
      })
      expect(res.body).toMatchObject({
        id: VOCE,
        stato: 'NON_DOVUTA',
        scadenza: '2027-01-08',
        scadenzaIndicativa: true,
      })
      expect(res.body.tenantId).toBeUndefined()
    })

    it('motivo mancante, vuoto o troppo lungo: 400; id non uuid: 400', async () => {
      await http().post(`/rentri/riallineamento/${VOCE}/non-dovuta`).send({}).expect(400)
      await http()
        .post(`/rentri/riallineamento/${VOCE}/non-dovuta`)
        .send({ motivo: '' })
        .expect(400)
      await http()
        .post(`/rentri/riallineamento/${VOCE}/non-dovuta`)
        .send({ motivo: 'x'.repeat(501) })
        .expect(400)
      await http().post('/rentri/riallineamento/abc/non-dovuta').send({ motivo: 'x' }).expect(400)
      expect(nonDovuta.execute).not.toHaveBeenCalled()
    })

    it('una transizione non ammessa dallo stato e un 409 con il codice', async () => {
      nonDovuta.execute.mockRejectedValue(
        new ConflictException({ message: 'no', error: 'RIALLINEAMENTO_STATO_NON_AMMESSO' })
      )
      const res = await http()
        .post(`/rentri/riallineamento/${VOCE}/non-dovuta`)
        .send({ motivo: 'x' })
        .expect(409)
      expect(JSON.stringify(res.body)).toContain('RIALLINEAMENTO_STATO_NON_AMMESSO')
    })
  })

  describe('POST :id/riprova', () => {
    it.each(['ADMIN', 'OPERATOR'])('%s riprova la voce', async r => {
      ruolo = r
      const res = await http().post(`/rentri/riallineamento/${VOCE}/riprova`).expect(200)
      expect(riprova.execute).toHaveBeenCalledWith({
        tenantId: TENANT,
        userId: UTENTE,
        voceId: VOCE,
      })
      expect(res.body).toMatchObject({ stato: 'DA_FARE', scadenzaIndicativa: true })
    })

    it('VIEWER: 403', async () => {
      ruolo = 'VIEWER'
      await http().post(`/rentri/riallineamento/${VOCE}/riprova`).expect(403)
      expect(riprova.execute).not.toHaveBeenCalled()
    })
  })
})
