/**
 * `POST /rentri/sync/fir/:id/conferma-legame` attraverso la catena HTTP reale (guardie finte, interceptor,
 * ValidationPipe, filtro globale): il corpo con numero proposto e versione visti e' obbligatorio (400 se
 * manca o e' malformato); il 409 FIR_MODIFICATO_NEL_FRATTEMPO e' un esito previsto e si registra a `warn`.
 */
import { Test } from '@nestjs/testing'
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core'
import request from 'supertest'
import { RENTRISyncController } from './rentri-sync.controller'
import { TriggerBatchSyncUseCase } from '../../application/rentri/trigger-batch-sync.use-case'
import { GetSyncStatusUseCase } from '../../application/rentri/get-sync-status.use-case'
import { ConfermaLegameRENTRIUseCase } from '../../application/rentri/conferma-legame-rentri.use-case'
import { RiapriTrasmissioneRentriUseCase } from '../../application/rentri/riapri-trasmissione-rentri.use-case'
import { RENTRISyncQueue } from '../../infrastructure/queue/rentri-sync.queue'
import { RENTRISyncLogRepository } from '../../infrastructure/persistence/rentri-sync-log.repository'
import { FIRPrismaRepository } from '../../infrastructure/persistence/fir-prisma.repository'
import { FirModificatoNelFrattempoError } from '../../core/domain/errors'
import { LoggerService } from '../../core/logger/logger.service'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { MembershipService } from '../me/membership.service'
import { TenantSwitchInterceptor } from '../../core/interceptors/tenant-switch.interceptor'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RolesGuard } from '../../auth/guards/roles.guard'

const AZIENDA = '5a5a5a5a-0000-4000-8000-000000000001'
const UTENTE = 'c1c1c1c1-0000-4000-8000-000000000002'
const FIR_ID = '7e7e7e7e-0000-4000-8000-000000000004'

jest.mock('../../core/monitoring/segnala-errore-job', () => ({ segnalaErroreJob: jest.fn() }))

describe('POST /rentri/sync/fir/:id/conferma-legame', () => {
  let app: INestApplication
  let conferma: { execute: jest.Mock }
  let logger: any
  const utente = { id: UTENTE, email: 'u@azienda.it', tenantId: AZIENDA, role: 'ADMIN' }
  const corpo = { numeroFirProposto: 'RENTRI-NUM-000555', versione: 3 }

  beforeEach(async () => {
    conferma = { execute: jest.fn().mockResolvedValue({ numeroFir: 'RENTRI-NUM-000555' }) }
    logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }
    const prisma: any = {
      tenant: {
        findFirst: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({ parentTenantId: null }),
      },
      consultantTenantAssociation: { findFirst: jest.fn().mockResolvedValue(null) },
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [RENTRISyncController],
      providers: [
        { provide: TriggerBatchSyncUseCase, useValue: {} },
        { provide: GetSyncStatusUseCase, useValue: {} },
        { provide: ConfermaLegameRENTRIUseCase, useValue: conferma },
        { provide: RENTRISyncQueue, useValue: {} },
        { provide: RENTRISyncLogRepository, useValue: {} },
        { provide: FIRPrismaRepository, useValue: {} },
        { provide: RiapriTrasmissioneRentriUseCase, useValue: {} },
        { provide: LoggerService, useValue: logger },
        { provide: RuoloEffettivoService, useValue: new RuoloEffettivoService(prisma) },
        {
          provide: MembershipService,
          useValue: new MembershipService(prisma, prisma, { generateTokenPair: jest.fn() } as any),
        },
        { provide: APP_INTERCEPTOR, useClass: TenantSwitchInterceptor },
        { provide: APP_FILTER, useValue: new HttpExceptionFilter(logger) },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().user = utente
          return true
        },
      })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile()
    app = moduleRef.createNestApplication()
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
    )
    await app.init()
  })

  afterEach(async () => {
    jest.clearAllMocks()
    await app?.close()
  })

  const post = (body?: unknown) =>
    request(app.getHttpServer())
      .post(`/rentri/sync/fir/${FIR_ID}/conferma-legame`)
      .send(body as object | undefined)

  it('corpo valido: 200 e lo use case riceve numero e versione visti', async () => {
    const r = await post(corpo)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ numeroFir: 'RENTRI-NUM-000555' })
    expect(conferma.execute).toHaveBeenCalledWith(FIR_ID, AZIENDA, {
      numeroFirProposto: 'RENTRI-NUM-000555',
      versione: 3,
    })
  })

  it.each([
    ['corpo assente', undefined],
    ['corpo vuoto', {}],
    ['versione non intera', { ...corpo, versione: 3.5 }],
    ['versione come stringa', { ...corpo, versione: '3' }],
    ['versione negativa', { ...corpo, versione: -1 }],
    ['numero vuoto', { ...corpo, numeroFirProposto: '' }],
    ['numero troppo lungo', { ...corpo, numeroFirProposto: 'X'.repeat(51) }],
  ])('%s: 400 e nessuna conferma', async (_nome, body) => {
    const r = await post(body)
    expect(r.status).toBe(400)
    expect(conferma.execute).not.toHaveBeenCalled()
  })

  it('FIR cambiato: 409 FIR_MODIFICATO_NEL_FRATTEMPO, log a warn e non a error', async () => {
    conferma.execute.mockRejectedValue(new FirModificatoNelFrattempoError(FIR_ID))
    const r = await post(corpo)
    expect(r.status).toBe(409)
    expect(r.body.error).toBe('FIR_MODIFICATO_NEL_FRATTEMPO')
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Conferma legame RENTRI'),
      expect.objectContaining({ firId: FIR_ID, tenantId: AZIENDA })
    )
    expect(logger.error).not.toHaveBeenCalledWith(
      'Conferma legame RENTRI non riuscita',
      expect.anything(),
      expect.anything()
    )
  })

  it('un errore imprevisto resta a error', async () => {
    conferma.execute.mockRejectedValue(new Error('boom'))
    const r = await post(corpo)
    expect(r.status).toBe(500)
    expect(logger.error).toHaveBeenCalledWith(
      'Conferma legame RENTRI non riuscita',
      expect.any(Error),
      expect.objectContaining({ firId: FIR_ID })
    )
  })
})
