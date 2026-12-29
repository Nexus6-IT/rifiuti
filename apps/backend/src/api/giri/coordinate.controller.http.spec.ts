/**
 * Rotte delle coordinate attraverso la catena HTTP reale (ValidationPipe, filtro globale, interceptor
 * dei moduli, controller). Servizio e ruolo effettivo sono finti: l'isolamento fra aziende sul
 * database e' in `calcolo-coordinate.postgres.spec.ts`.
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { CoordinateSediService } from '../../application/giri/coordinate/coordinate-sedi.service'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { SedeNonTrovataError } from '../../core/domain/errors'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { CoordinateController } from './coordinate.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const SEDE = '3b3b3b3b-0000-4000-8000-000000000006'
const punto = { latitudine: 41.4621, longitudine: 15.5446 }

describe('CoordinateController - catena HTTP', () => {
  let app: INestApplication
  let ruolo: string
  let moduliAttivi: string[]
  let servizio: { elenca: jest.Mock; impostaManuale: jest.Mock; ricalcola: jest.Mock }

  beforeEach(async () => {
    ruolo = 'OPERATOR'
    moduliAttivi = ['ritiri']
    servizio = {
      elenca: jest.fn().mockResolvedValue([{ sedeId: SEDE }]),
      impostaManuale: jest.fn().mockResolvedValue({ sedeId: SEDE, origine: 'MANUALE' }),
      ricalcola: jest.fn().mockResolvedValue({ sedeId: SEDE, origine: null }),
    }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [CoordinateController],
      providers: [
        { provide: CoordinateSediService, useValue: servizio },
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
          req.user = { id: SEDE, tenantId: TENANT, role: 'OPERATOR' }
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
  const put = (corpo: object, id = SEDE) => http().put(`/giri/coordinate/${id}`).send(corpo)

  it('GET: filtro esplicito, predefinito da-sistemare, valore ignoto 400', async () => {
    const r = await http().get('/giri/coordinate?filtro=tutte').expect(200)
    expect(r.body).toEqual({ sedi: [{ sedeId: SEDE }] })
    expect(servizio.elenca).toHaveBeenLastCalledWith(TENANT, 'tutte')
    await http().get('/giri/coordinate').expect(200)
    expect(servizio.elenca).toHaveBeenLastCalledWith(TENANT, 'da-sistemare')
    await http().get('/giri/coordinate?filtro=altro').expect(400)
  })

  it('VIEWER: legge, ma PUT e ricalcola rispondono 403', async () => {
    ruolo = 'VIEWER'
    await http().get('/giri/coordinate').expect(200)
    await put(punto).expect(403)
    await http().post(`/giri/coordinate/${SEDE}/ricalcola`).expect(403)
    expect(servizio.impostaManuale).not.toHaveBeenCalled()
    expect(servizio.ricalcola).not.toHaveBeenCalled()
  })

  it.each(['OPERATOR', 'ADMIN', 'SUPER_ADMIN'])('%s: PUT e ricalcola 200', async r => {
    ruolo = r
    const risposta = await put(punto).expect(200)
    expect(risposta.body.origine).toBe('MANUALE')
    expect(servizio.impostaManuale).toHaveBeenCalledWith(TENANT, SEDE, {
      lat: 41.4621,
      lon: 15.5446,
    })
    await http().post(`/giri/coordinate/${SEDE}/ricalcola`).expect(200)
    expect(servizio.ricalcola).toHaveBeenCalledWith(TENANT, SEDE)
  })

  it.each([
    { ...punto, latitudine: 47.2 },
    { ...punto, latitudine: 35.3 },
    { ...punto, longitudine: 18.7 },
    { ...punto, longitudine: 6.5 },
    // latitudine e longitudine scambiate
    { latitudine: punto.longitudine, longitudine: punto.latitudine },
    { ...punto, latitudine: '41' },
    { ...punto, latitudine: null },
    { latitudine: 41 },
    {},
  ])('PUT %j: 400', async corpo => {
    await put(corpo).expect(400)
    expect(servizio.impostaManuale).not.toHaveBeenCalled()
  })

  it.each([
    ['Lampedusa', 35.5, 12.6],
    ['Vetta d’Italia', 47.09, 12.18],
    ['Bardonecchia', 45.08, 6.63],
    ['Capo d’Otranto', 40.11, 18.52],
  ])('PUT ai confini dell’Italia: %s accettata', async (_n, latitudine, longitudine) => {
    await put({ latitudine, longitudine }).expect(200)
  })

  it('sede di un’altra azienda: 404; id non valido: 400', async () => {
    servizio.impostaManuale.mockRejectedValue(new SedeNonTrovataError())
    servizio.ricalcola.mockRejectedValue(new SedeNonTrovataError())
    await put(punto).expect(404)
    await http().post(`/giri/coordinate/${SEDE}/ricalcola`).expect(404)
    await put(punto, 'non-un-id').expect(400)
  })

  it('modulo ritiri spento: 403 su ogni rotta', async () => {
    moduliAttivi = ['fir']
    const r = await http().get('/giri/coordinate').expect(403)
    expect(JSON.stringify(r.body)).toContain('MODULO_NON_ATTIVO')
    await put(punto).expect(403)
    await http().post(`/giri/coordinate/${SEDE}/ricalcola`).expect(403)
    expect(servizio.elenca).not.toHaveBeenCalled()
    expect(servizio.impostaManuale).not.toHaveBeenCalled()
  })
})
