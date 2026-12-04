/**
 * ArchivioImportatoController (I11 T5) con pipe e filtro reali e servizio finto: SOLA LETTURA,
 * azienda selezionata, ruoli, validazione dei filtri, download con le intestazioni giuste.
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { RequestMethod } from '@nestjs/common'
import { METHOD_METADATA } from '@nestjs/common/constants'
import { APP_FILTER, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ArchivioImportatoService } from '../../application/migrazione/archivio/archivio-importato.service'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RICHIEDE_MODULO } from '../../core/decorators/richiede-modulo.decorator'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { ArchivioImportatoController } from './archivio-importato.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-000000000001'
const A = '8f8f8f8f-0000-4000-8000-000000000005'
const R = '9a9a9a9a-0000-4000-8000-000000000006'

describe('ArchivioImportatoController', () => {
  describe('metadati', () => {
    const reflector = new Reflector()
    const proto = ArchivioImportatoController.prototype as any
    const metodi = Object.getOwnPropertyNames(proto).filter(
      n => n !== 'constructor' && typeof proto[n] === 'function'
    )

    it('sola lettura: ogni rotta e un GET', () => {
      expect(metodi.length).toBeGreaterThanOrEqual(5)
      for (const n of metodi) {
        expect([n, Reflect.getMetadata(METHOD_METADATA, proto[n])]).toEqual([n, RequestMethod.GET])
      }
    })

    it('ADMIN e OPERATOR dell azienda (e il super admin): niente VIEWER; modulo registro', () => {
      for (const n of metodi) {
        const ruoli =
          reflector.get<string[]>(ROLES_KEY, proto[n]) ??
          reflector.get<string[]>(ROLES_KEY, ArchivioImportatoController)
        expect([n, ruoli]).toEqual([n, ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']])
      }
      expect(Reflect.getMetadata(RICHIEDE_MODULO, ArchivioImportatoController)).toEqual([
        'registro',
      ])
    })
  })

  describe('HTTP', () => {
    let app: INestApplication
    let servizio: Record<string, jest.Mock>
    let ruolo = 'OPERATOR'

    beforeEach(async () => {
      ruolo = 'OPERATOR'
      servizio = {
        elencaAnni: jest.fn().mockResolvedValue([{ id: A, anno: 2022 }]),
        cerca: jest.fn().mockResolvedValue({ totale: 0, pagina: 1, dimensione: 50, righe: [] }),
        dettaglio: jest.fn().mockResolvedValue({ id: R, dati: {} }),
        documenti: jest.fn().mockResolvedValue([]),
        scaricaDocumento: jest.fn().mockResolvedValue({
          nomeFile: 'città è.xml',
          mime: 'application/xml',
          contenuto: Buffer.from('<mud/>'),
        }),
        esportaPacchetto: jest.fn().mockResolvedValue({
          nomeFile: 'archivio-WW00012022.zip',
          mime: 'application/zip',
          contenuto: Buffer.from('PK'),
        }),
      }
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const ref = await Test.createTestingModule({
        controllers: [ArchivioImportatoController],
        providers: [
          { provide: ArchivioImportatoService, useValue: servizio },
          { provide: RuoloEffettivoService, useValue: { accesso: jest.fn() } },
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
      app = ref.createNestApplication()
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
      )
      await app.init()
    })
    afterEach(async () => {
      await app.close()
    })
    const http = () => request(app.getHttpServer())

    it('GET anni: azienda selezionata, non quella del token', async () => {
      const r = await http().get('/archivio-importato/anni')
      expect(r.status).toBe(200)
      expect(r.body).toEqual([{ id: A, anno: 2022 }])
      expect(servizio.elencaAnni).toHaveBeenCalledWith(TENANT)
    })

    it('senza azienda selezionata: 403', async () => {
      const r = await http().get('/archivio-importato/anni').set('x-senza-azienda', '1')
      expect(r.status).toBe(403)
      expect(servizio.elencaAnni).not.toHaveBeenCalled()
    })

    it('GET righe: filtri e paginazione passano al servizio come numeri', async () => {
      const r = await http().get(`/archivio-importato/${A}/righe`).query({
        tabella: 'MOVIMENTI',
        da: '2022-01-01',
        a: '2022-12-31',
        cer: '15 01 01',
        protocollo: '12',
        controparte: 'rossi',
        pagina: '2',
        dimensione: '25',
      })
      expect(r.status).toBe(200)
      expect(servizio.cerca).toHaveBeenCalledWith(TENANT, A, {
        tabella: 'MOVIMENTI',
        da: '2022-01-01',
        a: '2022-12-31',
        cer: '15 01 01',
        protocollo: '12',
        controparte: 'rossi',
        pagina: 2,
        dimensione: 25,
      })
    })

    it.each([
      [{}],
      [{ tabella: 'utenti' }],
      [{ tabella: 'MOVIMENTI', da: '04/03/2022' }],
      [{ tabella: 'MOVIMENTI', pagina: '0' }],
      [{ tabella: 'MOVIMENTI', dimensione: '1000' }],
      [{ tabella: 'MOVIMENTI', extra: '1' }],
      [{ tabella: 'MOVIMENTI', controparte: 'x'.repeat(101) }],
    ])('filtri non validi %p: 400 e il servizio non e chiamato', async q => {
      const r = await http().get(`/archivio-importato/${A}/righe`).query(q)
      expect(r.status).toBe(400)
      expect(servizio.cerca).not.toHaveBeenCalled()
    })

    it('id non UUID: 400', async () => {
      expect(
        (await http().get('/archivio-importato/x/righe').query({ tabella: 'MUDAZ' })).status
      ).toBe(400)
      expect((await http().get('/archivio-importato/righe/x')).status).toBe(400)
      expect((await http().get('/archivio-importato/x/documenti')).status).toBe(400)
    })

    it('GET dettaglio riga e documenti', async () => {
      expect((await http().get(`/archivio-importato/righe/${R}`)).status).toBe(200)
      expect(servizio.dettaglio).toHaveBeenCalledWith(TENANT, R)
      expect((await http().get(`/archivio-importato/${A}/documenti`)).status).toBe(200)
      expect(servizio.documenti).toHaveBeenCalledWith(TENANT, A)
    })

    it('download documento: byte originali, nome sicuro, nessuna cache, nosniff', async () => {
      const r = await http().get(`/archivio-importato/documenti/${R}/contenuto`)
      expect(r.status).toBe(200)
      expect(r.headers['content-type']).toContain('application/xml')
      expect(r.headers['content-disposition']).toMatch(/^attachment; filename="citt/)
      expect(r.headers['content-disposition']).toContain("filename*=UTF-8''citt%C3%A0%20%C3%A8.xml")
      expect(r.headers['cache-control']).toBe('private, no-store')
      expect(r.headers['x-content-type-options']).toBe('nosniff')
      expect(servizio.scaricaDocumento).toHaveBeenCalledWith(TENANT, R)
    })

    it('download pacchetto d archivio: ZIP come allegato', async () => {
      const r = await http().get(`/archivio-importato/${A}/pacchetto`)
      expect(r.status).toBe(200)
      expect(r.headers['content-type']).toContain('application/zip')
      expect(r.headers['content-disposition']).toContain('archivio-WW00012022.zip')
      expect(r.headers['cache-control']).toBe('private, no-store')
      expect(servizio.esportaPacchetto).toHaveBeenCalledWith(TENANT, A)
    })

    it.each([['POST'], ['PUT'], ['PATCH'], ['DELETE']])(
      '%s: nessuna rotta di scrittura (404)',
      async metodo => {
        const r = await (http() as any)[metodo.toLowerCase()](`/archivio-importato/${A}/righe`)
        expect(r.status).toBe(404)
      }
    )
  })
})
