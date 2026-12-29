/**
 * Rotte della pianificazione attraverso la catena HTTP reale (ValidationPipe, filtro globale,
 * interceptor dei moduli, controller). Servizi e ruolo effettivo sono finti.
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ConfermaGiriService } from '../../application/giri/pianificazione/conferma-giri.service'
import { PianificazioneNonValidaError } from '../../application/giri/pianificazione/errori-pianificazione'
import { PianificazioneGiriService } from '../../application/giri/pianificazione/pianificazione-giri.service'
import { RitiroConFirError, RitiroModificatoError } from '../../application/ritiri/errori-ritiri'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { limitaCorpoGiri } from './limite-corpo-giri'
import { PianificazioneController } from './pianificazione.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-00000000000a'
const ID = '3b3b3b3b-0000-4000-8000-000000000006'
const data = '2026-12-20'
const CORPI = {
  proposta: { data },
  valuta: { data, giri: [{ automezzoId: ID, autistaId: null, ritiroIds: [ID] }] },
  conferma: {
    data,
    giri: [{ automezzoId: ID, autistaId: ID, tappe: [{ ritiroId: ID, versione: 1 }] }],
    nonAssegnati: [{ ritiroId: ID, versione: 0 }],
  },
}
const ROTTE = Object.keys(CORPI) as Array<keyof typeof CORPI>

describe('PianificazioneController - catena HTTP', () => {
  let app: INestApplication
  let ruolo: string
  let moduliAttivi: string[]
  let pianificazione: { proponi: jest.Mock; valuta: jest.Mock }
  let conferma: { conferma: jest.Mock }

  beforeEach(async () => {
    ruolo = 'OPERATOR'
    moduliAttivi = ['ritiri']
    pianificazione = {
      proponi: jest.fn().mockResolvedValue({ data }),
      valuta: jest.fn().mockResolvedValue({ data }),
    }
    conferma = { conferma: jest.fn().mockResolvedValue({ aggiornati: 1 }) }
    const logger: any = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [PianificazioneController],
      providers: [
        { provide: PianificazioneGiriService, useValue: pianificazione },
        { provide: ConfermaGiriService, useValue: conferma },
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
    limitaCorpoGiri(app, '')
    await app.init()
  })

  afterEach(() => app.close())

  const manda = (rotta: string, corpo: object) =>
    request(app.getHttpServer()).post(`/giri/${rotta}`).send(corpo)
  const nessunaChiamata = () => {
    for (const f of [pianificazione.proponi, pianificazione.valuta, conferma.conferma])
      expect(f).not.toHaveBeenCalled()
  }

  it.each(ROTTE)('%s: 403 al VIEWER', async rotta => {
    ruolo = 'VIEWER'
    await manda(rotta, CORPI[rotta]).expect(403)
    nessunaChiamata()
  })

  it.each(ROTTE)('%s: 403 MODULO_NON_ATTIVO senza il modulo ritiri', async rotta => {
    moduliAttivi = ['fir']
    const r = await manda(rotta, CORPI[rotta]).expect(403)
    expect(JSON.stringify(r.body)).toContain('MODULO_NON_ATTIVO')
    nessunaChiamata()
  })

  describe('una giornata da 2000 ritiri e 500 giri', () => {
    const RITIRI = 2000
    const GIRI = 500
    const ids = Array.from({ length: RITIRI }, () => ID)
    const giri = Array.from({ length: GIRI }, () => ({ automezzoId: ID, autistaId: ID }))
    const suoi = <T>(x: T) => Array.from({ length: RITIRI / GIRI }, () => x)
    const versionato = { ritiroId: ID, versione: 2_147_483_647 }
    const scelte = { data, sbloccati: ids, autistiEsclusi: ids }
    const PIENI: Record<keyof typeof CORPI, object> = {
      proposta: scelte,
      valuta: { ...scelte, giri: giri.map(g => ({ ...g, ritiroIds: suoi(ID) })) },
      conferma: {
        data,
        sbloccati: ids,
        giri: giri.map(g => ({ ...g, tappe: suoi(versionato) })),
        nonAssegnati: [],
      },
    }

    it.each(ROTTE)('%s: il corpo passa', async rotta => {
      expect(JSON.stringify(PIENI[rotta]).length).toBeGreaterThan(100 * 1024)
      await manda(rotta, PIENI[rotta]).expect(200)
    })

    it('un corpo smisurato resta rifiutato', async () => {
      await manda('proposta', { data: 'x'.repeat(500 * 1024) }).expect(413)
    })
  })

  it.each(['SUPER_ADMIN', 'ADMIN', 'OPERATOR'])(
    "%s: 200 su tutte, nell'azienda selezionata",
    async x => {
      ruolo = x
      await manda('proposta', CORPI.proposta).expect(200, { data })
      expect(pianificazione.proponi).toHaveBeenCalledWith(TENANT, CORPI.proposta)
      await manda('valuta', CORPI.valuta).expect(200, { data })
      expect(pianificazione.valuta).toHaveBeenCalledWith(TENANT, CORPI.valuta)
      await manda('conferma', CORPI.conferma).expect(200, { aggiornati: 1 })
      expect(conferma.conferma).toHaveBeenCalledWith(TENANT, CORPI.conferma)
    }
  )

  it.each(ROTTE)('%s: 400 con una data non valida', async rotta => {
    for (const cattiva of [
      undefined,
      null,
      'domani',
      '20/12/2026',
      '2026-02-30',
      '2026-12-20T00:00',
    ])
      await manda(rotta, { ...CORPI[rotta], data: cattiva }).expect(400)
    nessunaChiamata()
  })

  it('400 con id non UUID, campi mancanti o in più', async () => {
    const giro = CORPI.valuta.giri[0]
    const confermato = CORPI.conferma.giri[0]
    for (const [rotta, corpo] of [
      ['proposta', { data, sbloccati: ['x'] }],
      ['proposta', { data, autistiEsclusi: ID }],
      ['proposta', { data, altro: 1 }],
      ['valuta', { data }],
      ['valuta', { data, giri: [{ ...giro, ritiroIds: ['x'] }] }],
      ['valuta', { data, giri: [{ ...giro, automezzoId: 'x' }] }],
      ['valuta', { data, giri: [{ automezzoId: ID, ritiroIds: [] }] }],
      ['valuta', { data, giri: [null] }],
      ['conferma', { data, giri: [] }],
      ['conferma', { ...CORPI.conferma, giri: [{ ...confermato, tappe: [{ ritiroId: ID }] }] }],
      ['conferma', { ...CORPI.conferma, nonAssegnati: [{ ritiroId: 'x', versione: 1 }] }],
      ['conferma', { ...CORPI.conferma, nonAssegnati: [{ ritiroId: ID, versione: -1 }] }],
      ['conferma', { ...CORPI.conferma, autistiEsclusi: [ID] }],
    ] as Array<[string, object]>) {
      await manda(rotta, corpo).expect(400)
    }
    nessunaChiamata()
  })

  it('gli UUID in maiuscolo arrivano in minuscolo, come nel database', async () => {
    const su = ID.toUpperCase()
    await manda('valuta', {
      data,
      sbloccati: [su],
      giri: [{ automezzoId: su, autistaId: su, ritiroIds: [su] }],
    }).expect(200)
    expect(pianificazione.valuta).toHaveBeenCalledWith(TENANT, {
      data,
      sbloccati: [ID],
      giri: [{ automezzoId: ID, autistaId: ID, ritiroIds: [ID] }],
    })
  })

  it.each([
    [new PianificazioneNonValidaError(['Scegli l’autista.']), 400, 'PIANIFICAZIONE_NON_VALIDA'],
    [new RitiroModificatoError(), 409, 'RITIRO_MODIFICATO'],
    [new RitiroConFirError(), 409, 'RITIRO_CON_FIR'],
  ])('conferma: errore %p', async (errore, stato, codice) => {
    conferma.conferma.mockRejectedValue(errore)
    const r = await manda('conferma', CORPI.conferma).expect(stato)
    expect(r.body).toMatchObject({ error: codice, message: errore.message })
  })
})
