/**
 * Rotte di zone e depositi attraverso la catena HTTP reale (ValidationPipe, filtro globale,
 * interceptor dei moduli, controller). Servizi e ruolo effettivo sono finti.
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ZoneController } from './zone.controller'
import { ZoneService } from '../../application/giri/zone/zone.service'
import { DepositiService } from '../../application/giri/zone/depositi.service'
import { ComuniService } from '../../application/giri/zone/comuni.service'
import {
  ComuneGiaInZonaError,
  DepositoDatiNonValidiError,
  TrasportatoreSenzaDepositoError,
  ZonaDatiNonValidiError,
  ZonaModificataError,
  ZonaNomeDuplicatoError,
  ZonaNonTrovataError,
} from '../../application/giri/zone/zone.tipi'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const ID = '3b3b3b3b-0000-4000-8000-000000000006'
const corpo = { nome: 'Nord', giorni: [1], codiciIstat: ['058091'], automezziIds: [ID] }

describe('ZoneController - catena HTTP', () => {
  let app: INestApplication
  let ruolo: string
  let moduliAttivi: string[]
  let zone: Record<string, jest.Mock>
  let depositi: Record<string, jest.Mock>
  let comuni: { cerca: jest.Mock }

  beforeEach(async () => {
    ruolo = 'OPERATOR'
    moduliAttivi = ['ritiri']
    zone = {
      elenca: jest.fn().mockResolvedValue([{ id: ID }]),
      crea: jest.fn().mockResolvedValue({ id: ID }),
      aggiorna: jest.fn().mockResolvedValue({ id: ID }),
      elimina: jest.fn().mockResolvedValue(undefined),
    }
    depositi = {
      elenca: jest.fn().mockResolvedValue([{ trasportatoreId: ID }]),
      imposta: jest.fn().mockResolvedValue({ trasportatoreId: ID }),
    }
    comuni = {
      cerca: jest.fn().mockResolvedValue([{ code: '058091', name: 'Roma', provinciaSigla: 'RM' }]),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [ZoneController],
      providers: [
        { provide: ZoneService, useValue: zone },
        { provide: DepositiService, useValue: depositi },
        { provide: ComuniService, useValue: comuni },
        { provide: RuoloEffettivoService, useValue: { ruoloEffettivo: async () => ruolo } },
        { provide: ModuliAttiviService, useValue: { moduliAttivi: async () => moduliAttivi } },
        { provide: APP_FILTER, useValue: new HttpExceptionFilter(logger) },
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
          req.user = { id: ID, tenantId: TENANT, role: 'OPERATOR' }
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

  it('senza il modulo ritiri: 403 MODULO_NON_ATTIVO', async () => {
    moduliAttivi = ['fir']
    for (const rotta of ['/giri/zone', '/giri/depositi']) {
      const r = await http().get(rotta).expect(403)
      expect(JSON.stringify(r.body)).toContain('MODULO_NON_ATTIVO')
    }
    expect(zone.elenca).not.toHaveBeenCalled()
  })

  it('ricerca comuni: anche il VIEWER, q senza spazi ai bordi', async () => {
    ruolo = 'VIEWER'
    await http()
      .get('/giri/comuni?q=%20ro%20')
      .expect(200, [{ code: '058091', name: 'Roma', provinciaSigla: 'RM' }])
    expect(comuni.cerca).toHaveBeenCalledWith('ro')
  })

  it('ricerca comuni: 403 senza il modulo ritiri', async () => {
    moduliAttivi = ['fir']
    await http().get('/giri/comuni?q=roma').expect(403)
    expect(comuni.cerca).not.toHaveBeenCalled()
  })

  it.each(['', '?q=r', '?q=%20r%20', `?q=${'x'.repeat(101)}`, '?q=ro&q=ma'])(
    'ricerca comuni: 400 con %p',
    async query => {
      await http().get(`/giri/comuni${query}`).expect(400)
      expect(comuni.cerca).not.toHaveBeenCalled()
    }
  )

  it('il VIEWER legge e non scrive', async () => {
    ruolo = 'VIEWER'
    await http()
      .get('/giri/zone')
      .expect(200, { zone: [{ id: ID }] })
    await http()
      .get('/giri/depositi')
      .expect(200, { depositi: [{ trasportatoreId: ID }] })
    await http().post('/giri/zone').send(corpo).expect(403)
    await http()
      .put(`/giri/zone/${ID}`)
      .send({ ...corpo, versione: 1 })
      .expect(403)
    await http().delete(`/giri/zone/${ID}`).expect(403)
    await http().put(`/giri/depositi/${ID}`).send({ sedeId: null }).expect(403)
    expect(zone.crea).not.toHaveBeenCalled()
    expect(zone.aggiorna).not.toHaveBeenCalled()
    expect(zone.elimina).not.toHaveBeenCalled()
    expect(depositi.imposta).not.toHaveBeenCalled()
  })

  it.each(['SUPER_ADMIN', 'ADMIN', 'OPERATOR'])('%s scrive', async r => {
    ruolo = r
    await http().post('/giri/zone').send(corpo).expect(201, { id: ID })
    expect(zone.crea).toHaveBeenCalledWith(TENANT, corpo)
    await http()
      .put(`/giri/zone/${ID}`)
      .send({ ...corpo, versione: 3 })
      .expect(200)
    expect(zone.aggiorna).toHaveBeenCalledWith(TENANT, ID, { ...corpo, versione: 3 })
    await http().delete(`/giri/zone/${ID}`).expect(204)
    expect(zone.elimina).toHaveBeenCalledWith(TENANT, ID)
    await http().put(`/giri/depositi/${ID}`).send({ sedeId: null }).expect(200)
    expect(depositi.imposta).toHaveBeenCalledWith(TENANT, ID, null)
  })

  it('corpo non valido: 400 e il servizio non gira', async () => {
    for (const cattivo of [
      {},
      { ...corpo, giorni: '1' },
      { ...corpo, codiciIstat: [1] },
      { ...corpo, automezziIds: ['x'] },
      { ...corpo, altro: 1 },
    ]) {
      await http().post('/giri/zone').send(cattivo).expect(400)
    }
    await http().put(`/giri/zone/${ID}`).send(corpo).expect(400)
    await http().put(`/giri/depositi/${ID}`).send({}).expect(400)
    await http().put(`/giri/depositi/${ID}`).send({ sedeId: 'x' }).expect(400)
    await http().delete('/giri/zone/x').expect(400)
    expect(zone.crea).not.toHaveBeenCalled()
    expect(zone.aggiorna).not.toHaveBeenCalled()
    expect(depositi.imposta).not.toHaveBeenCalled()
  })

  it.each([
    [new ZonaDatiNonValidiError(['Indica il nome della zona.']), 400, 'ZONA_DATI_NON_VALIDI'],
    [new ZonaModificataError(), 409, 'ZONA_MODIFICATA'],
    [new ComuneGiaInZonaError('Borgo', 'Centro'), 409, 'COMUNE_GIA_IN_ZONA'],
    [new ZonaNomeDuplicatoError(), 409, 'ZONA_DUPLICATA'],
    [new ZonaNonTrovataError(), 404, 'Zona non trovata.'],
  ])('errore di zona %p', async (errore, stato, testo) => {
    zone.aggiorna.mockRejectedValue(errore)
    const r = await http()
      .put(`/giri/zone/${ID}`)
      .send({ ...corpo, versione: 1 })
      .expect(stato)
    expect(JSON.stringify(r.body)).toContain(testo)
    expect(JSON.stringify(r.body)).toContain(errore.message)
  })

  it('versione oltre il massimo della colonna: 400, non un guasto del database', async () => {
    const versione = 2_147_483_648
    const r = await http()
      .put(`/giri/zone/${ID}`)
      .send({ ...corpo, versione })
      .expect(400)
    expect(JSON.stringify(r.body)).toContain('Versione non valida.')
    expect(zone.aggiorna).not.toHaveBeenCalled()
  })

  it.each([
    [new DepositoDatiNonValidiError(), 400],
    [new TrasportatoreSenzaDepositoError(), 404],
  ])('errore di deposito %p', async (errore, stato) => {
    depositi.imposta.mockRejectedValue(errore)
    await http().put(`/giri/depositi/${ID}`).send({ sedeId: ID }).expect(stato)
  })
})
