/**
 * Rotte `/rentri/credenziali-persona` attraverso la catena HTTP reale (ValidationPipe, filtro globale,
 * interceptor ruolo autista e moduli). Il servizio e' finto: ha i suoi test su Postgres.
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { CredenzialiFirmaPersonaService } from '../../application/rentri/credenziali-firma-persona.service'
import {
  CredenzialePersonaDifformeError,
  CredenzialePersonaEnteNonRaggiungibileError,
  CredenzialePersonaGiaAttivaError,
  CredenzialePersonaInUsoError,
  CredenzialePersonaNonAttivaError,
  CredenzialePersonaNonTrovataError,
} from '../../application/rentri/errori-credenziali-persona'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloAutistaInterceptor } from '../../core/interceptors/ruolo-autista.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { CredenzialiPersonaController } from './credenziali-persona.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const OPERATORE = 'e1e1e1e1-0000-4000-8000-000000000003'
const PERSONA = 'e2e2e2e2-0000-4000-8000-000000000004'
const CRED = 'c3c3c3c3-0000-4000-8000-000000000005'

describe('Credenziali di firma per persona - catena HTTP', () => {
  let app: INestApplication
  let ruoloToken: string
  let ruoloEffettivo: string
  let moduliAttivi: string[]
  let servizio: Record<string, jest.Mock>

  beforeEach(async () => {
    ruoloToken = 'ADMIN'
    ruoloEffettivo = 'ADMIN'
    moduliAttivi = ['rentri']
    servizio = {
      elenca: jest.fn().mockResolvedValue([]),
      dettaglio: jest.fn().mockResolvedValue({ id: CRED, credentialsId: 'ABCDEFGHI' }),
      mia: jest.fn().mockResolvedValue({ presente: false, origine: 'NESSUNA' }),
      registra: jest.fn().mockResolvedValue({ id: CRED }),
      sostituisci: jest.fn().mockResolvedValue({ id: CRED }),
      revoca: jest.fn().mockResolvedValue({ id: CRED }),
      verificaOra: jest.fn().mockResolvedValue({ id: CRED }),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [CredenzialiPersonaController],
      providers: [
        { provide: CredenzialiFirmaPersonaService, useValue: servizio },
        {
          provide: RuoloEffettivoService,
          useValue: { ruoloEffettivo: async () => ruoloEffettivo },
        },
        { provide: ModuliAttiviService, useValue: { moduliAttivi: async () => moduliAttivi } },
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
          req.user = { id: OPERATORE, tenantId: TENANT, role: ruoloToken }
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
  const corpoValido = { utenteId: PERSONA, credentialsId: 'ABCDEFGHI' }

  describe('ruoli', () => {
    it("ADMIN opera su tutte le rotte; l'azienda viene dal token", async () => {
      await http().get('/rentri/credenziali-persona').expect(200)
      await http().get(`/rentri/credenziali-persona/${CRED}`).expect(200)
      await http().post('/rentri/credenziali-persona').send(corpoValido).expect(201)
      await http()
        .post(`/rentri/credenziali-persona/${CRED}/sostituisci`)
        .send({ credentialsId: 'ZYXWVUTSR' })
        .expect(200)
      await http()
        .post(`/rentri/credenziali-persona/${CRED}/revoca`)
        .send({ motivo: 'x' })
        .expect(200)
      await http().post(`/rentri/credenziali-persona/${CRED}/verifica`).send({}).expect(200)
      expect(servizio.registra).toHaveBeenCalledWith(TENANT, OPERATORE, corpoValido)
    })

    it.each(['OPERATOR', 'VIEWER', 'CONSULTANT'])(
      "%s (ruolo effettivo): 403 sulle scritture e sull'elenco, mai il servizio",
      async ruolo => {
        ruoloEffettivo = ruolo
        await http().get('/rentri/credenziali-persona').expect(403)
        await http().post('/rentri/credenziali-persona').send(corpoValido).expect(403)
        await http()
          .post(`/rentri/credenziali-persona/${CRED}/sostituisci`)
          .send({ credentialsId: 'ZYXWVUTSR' })
          .expect(403)
        await http().post(`/rentri/credenziali-persona/${CRED}/revoca`).send({}).expect(403)
        await http().post(`/rentri/credenziali-persona/${CRED}/verifica`).send({}).expect(403)
        for (const m of Object.keys(servizio).filter(m => m !== 'mia')) {
          expect(servizio[m]).not.toHaveBeenCalled()
        }
      }
    )

    it("mia e per ogni ruolo d'ufficio", async () => {
      for (const ruolo of ['OPERATOR', 'VIEWER', 'ADMIN']) {
        ruoloToken = ruolo
        ruoloEffettivo = ruolo
        const r = await http().get('/rentri/credenziali-persona/mia').expect(200)
        expect(r.body.origine).toBe('NESSUNA')
      }
      expect(servizio.mia).toHaveBeenCalledWith(TENANT, OPERATORE)
    })

    it("un utente AUTISTA e respinto da ogni rotta d'ufficio, mia inclusa", async () => {
      ruoloToken = 'AUTISTA'
      await http().get('/rentri/credenziali-persona').expect(403)
      await http().get('/rentri/credenziali-persona/mia').expect(403)
      await http().post('/rentri/credenziali-persona').send(corpoValido).expect(403)
      await http().post(`/rentri/credenziali-persona/${CRED}/revoca`).send({}).expect(403)
      for (const m of Object.keys(servizio)) expect(servizio[m]).not.toHaveBeenCalled()
    })

    it('senza il modulo rentri: 403', async () => {
      moduliAttivi = ['campo']
      await http().get('/rentri/credenziali-persona/mia').expect(403)
    })
  })

  describe('validazione e privacy', () => {
    it('un campo pin e un 400 e non arriva mai al servizio', async () => {
      await http()
        .post('/rentri/credenziali-persona')
        .send({ ...corpoValido, pin: '123456' })
        .expect(400)
      await http()
        .post(`/rentri/credenziali-persona/${CRED}/sostituisci`)
        .send({ credentialsId: 'ZYXWVUTSR', pin: '123456' })
        .expect(400)
      await http().post(`/rentri/credenziali-persona/${CRED}/revoca`).send({ pin: '1' }).expect(400)
      expect(servizio.registra).not.toHaveBeenCalled()
      expect(servizio.sostituisci).not.toHaveBeenCalled()
      expect(servizio.revoca).not.toHaveBeenCalled()
    })

    it('codice di lunghezza o caratteri sbagliati, utente non uuid, motivo troppo lungo: 400', async () => {
      for (const corpo of [
        { ...corpoValido, credentialsId: 'CORTO' },
        { ...corpoValido, credentialsId: 'ABCDEFGHIJ' },
        { ...corpoValido, credentialsId: 'ABCDE-GHI' },
        { ...corpoValido, utenteId: 'non-uuid' },
        { credentialsId: 'ABCDEFGHI' },
        { utenteId: PERSONA },
      ]) {
        await http().post('/rentri/credenziali-persona').send(corpo).expect(400)
      }
      await http()
        .post(`/rentri/credenziali-persona/${CRED}/revoca`)
        .send({ motivo: 'm'.repeat(201) })
        .expect(400)
      await http().get('/rentri/credenziali-persona/non-uuid').expect(400)
      expect(servizio.registra).not.toHaveBeenCalled()
    })

    it('azienda e operatore non si leggono dal corpo', async () => {
      await http()
        .post('/rentri/credenziali-persona')
        .send({ ...corpoValido, tenantId: TENANT })
        .expect(400)
    })
  })

  describe('errori di dominio', () => {
    const casi: Array<[string, Error, number, string | undefined]> = [
      ["id di un'altra azienda", new CredenzialePersonaNonTrovataError(), 404, undefined],
      ['gia attiva', new CredenzialePersonaGiaAttivaError(), 409, 'CREDENZIALE_PERSONA_GIA_ATTIVA'],
      ['in uso', new CredenzialePersonaInUsoError(), 409, 'CREDENZIALE_PERSONA_IN_USO'],
      [
        'difforme',
        new CredenzialePersonaDifformeError('CODICE_FISCALE'),
        422,
        'CREDENZIALE_PERSONA_DIFFORME',
      ],
      ['non attiva', new CredenzialePersonaNonAttivaError(), 422, 'CREDENZIALE_PERSONA_NON_ATTIVA'],
      [
        'ente non raggiungibile',
        new CredenzialePersonaEnteNonRaggiungibileError(),
        503,
        'CREDENZIALE_PERSONA_ENTE_NON_RAGGIUNGIBILE',
      ],
    ]
    it.each(casi)('%s', async (_nome, errore, stato, codice) => {
      servizio.registra.mockRejectedValueOnce(errore)
      const r = await http().post('/rentri/credenziali-persona').send(corpoValido).expect(stato)
      if (codice) expect(JSON.stringify(r.body)).toContain(codice)
    })

    it("revoca di un id di un'altra azienda: 404", async () => {
      servizio.revoca.mockRejectedValueOnce(new CredenzialePersonaNonTrovataError())
      await http().post(`/rentri/credenziali-persona/${CRED}/revoca`).send({}).expect(404)
    })
  })
})
