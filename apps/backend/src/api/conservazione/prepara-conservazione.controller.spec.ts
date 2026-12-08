/**
 * PreparaConservazioneController (C6): `POST /conservazione/pacchetti/prepara`, solo ADMIN, con guard dei ruoli e
 * filtro reali e servizio finto: ruoli (metadata e comportamento), azienda selezionata, ruolo effettivo, risposta.
 */
import { ExecutionContext, INestApplication } from '@nestjs/common'
import { APP_FILTER, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { PreparaPacchettiService } from '../../application/conservazione/prepara-pacchetti.service'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RICHIEDE_MODULO } from '../../core/decorators/richiede-modulo.decorator'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { PreparaConservazioneController } from './prepara-conservazione.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-0000000000cc'

describe('PreparaConservazioneController', () => {
  describe('metadata', () => {
    const reflector = new Reflector()
    const proto = PreparaConservazioneController.prototype as any

    it('richiede il modulo conservazione', () => {
      expect(reflector.get(RICHIEDE_MODULO, PreparaConservazioneController)).toEqual([
        'conservazione',
      ])
    })

    it('«Prepara ora» e solo per ADMIN e SUPER_ADMIN', () => {
      expect(reflector.get<string[]>(ROLES_KEY, proto.preparaOra)).toEqual(['SUPER_ADMIN', 'ADMIN'])
    })
  })

  describe('HTTP', () => {
    let app: INestApplication
    let prepara: jest.Mock
    let ruolo = 'ADMIN'
    let ruoloEffettivo: jest.Mock
    const esito = {
      creati: 2,
      creatiPerTipo: { REGISTRO: 2, FIR: 0, FATTURA: 0 },
      saltati: { GIA_PREPARATO: 3, TIPO_NON_ATTIVO: 1 },
      pacchetti: [{ id: 'x', tipo: 'REGISTRO', chiave: 'REGISTRO:esportazione:1', versione: 1 }],
    }

    beforeEach(async () => {
      ruolo = 'ADMIN'
      ruoloEffettivo = jest.fn().mockResolvedValue('ADMIN')
      prepara = jest.fn().mockResolvedValue(esito)
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const moduleRef = await Test.createTestingModule({
        controllers: [PreparaConservazioneController],
        providers: [
          { provide: PreparaPacchettiService, useValue: { preparaAzienda: prepara } },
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
      await app.init()
    })
    afterEach(async () => {
      await app.close()
    })

    it('ADMIN: prepara l azienda SELEZIONATA (non quella del token) a nome dell utente e risponde { creati, saltati }', async () => {
      const r = await request(app.getHttpServer())
        .post('/conservazione/pacchetti/prepara')
        .expect(200)
      expect(prepara).toHaveBeenCalledWith(TENANT, { creatoDa: 'utente-1' })
      expect(r.body).toEqual({ creati: 2, saltati: { GIA_PREPARATO: 3, TIPO_NON_ATTIVO: 1 } })
    })

    it.each(['VIEWER', 'OPERATOR'])('%s: 403 e nessuna preparazione', async r => {
      ruolo = r
      await request(app.getHttpServer()).post('/conservazione/pacchetti/prepara').expect(403)
      expect(prepara).not.toHaveBeenCalled()
    })

    it('un ADMIN del token ma solo VIEWER nell azienda scelta: 403 e nessuna preparazione', async () => {
      ruoloEffettivo.mockResolvedValue('VIEWER')
      await request(app.getHttpServer()).post('/conservazione/pacchetti/prepara').expect(403)
      expect(prepara).not.toHaveBeenCalled()
    })

    it('senza azienda selezionata: errore e nessuna preparazione', async () => {
      const r = await request(app.getHttpServer())
        .post('/conservazione/pacchetti/prepara')
        .set('x-senza-azienda', '1')
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(prepara).not.toHaveBeenCalled()
    })

    it('il servizio e il suo errore (per esempio un lock scaduto) non perdono il messaggio all ADMIN', async () => {
      prepara.mockRejectedValue(new Error('boom'))
      const r = await request(app.getHttpServer()).post('/conservazione/pacchetti/prepara')
      expect(r.status).toBeGreaterThanOrEqual(500)
    })
  })
})
