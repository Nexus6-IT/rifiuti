/**
 * PacchettiConservazioneController con pipe, guard dei ruoli e filtro reali e servizi finti: validazione di query e
 * corpo, ruoli (metadata e comportamento: VIEWER legge ma non riprova ne' annulla), azienda selezionata, ruolo
 * effettivo, intestazioni dei download.
 */
import {
  ConflictException,
  ExecutionContext,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common'
import { APP_FILTER, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { LetturaConservazioneService } from '../../application/conservazione/lettura-conservazione.service'
import { RiprovaPacchettoService } from '../../application/conservazione/riprova-pacchetto.service'
import { RiscaricaXfirService } from '../../application/conservazione/riscarica-xfir.service'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { RICHIEDE_MODULO } from '../../core/decorators/richiede-modulo.decorator'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { PacchettiConservazioneController } from './pacchetti-conservazione.controller'

const TENANT = '5a5a5a5a-0000-4000-8000-0000000000bb'
const ID = '5a5a5a5a-0000-4000-8000-0000000000cc'
const LETTURA = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER']
const AMMINISTRATORI = ['SUPER_ADMIN', 'ADMIN']

describe('PacchettiConservazioneController', () => {
  describe('metadata', () => {
    const reflector = new Reflector()
    const proto = PacchettiConservazioneController.prototype as any
    const ruoli = (nome: string) => reflector.get<string[]>(ROLES_KEY, proto[nome])

    it('richiede il modulo conservazione', () => {
      expect(reflector.get(RICHIEDE_MODULO, PacchettiConservazioneController)).toEqual([
        'conservazione',
      ])
    })

    it('letture a tutti i ruoli di lettura, Riprova e Annulla solo ADMIN e SUPER_ADMIN', () => {
      for (const n of ['lista', 'dettaglio', 'indice', 'rapporto', 'riepilogo']) {
        expect(ruoli(n)).toEqual(LETTURA)
      }
      for (const n of ['riprovaPacchetto', 'annulla', 'riscaricaXfir'])
        expect(ruoli(n)).toEqual(AMMINISTRATORI)
    })

    it('ogni rotta pubblica ha @Roles esplicito', () => {
      const metodi = Object.getOwnPropertyNames(proto).filter(
        n =>
          n !== 'constructor' &&
          typeof proto[n] === 'function' &&
          !['con', 'intestazioniDownload'].includes(n)
      )
      expect(metodi.sort()).toEqual(
        [
          'annulla',
          'dettaglio',
          'indice',
          'lista',
          'rapporto',
          'riepilogo',
          'riprovaPacchetto',
          'riscaricaXfir',
        ].sort()
      )
      for (const n of metodi) expect(ruoli(n)?.length).toBeGreaterThan(0)
    })
  })

  describe('HTTP', () => {
    let app: INestApplication
    let lettura: Record<string, jest.Mock>
    let scrittura: Record<string, jest.Mock>
    let riscarica: Record<string, jest.Mock>
    let ruolo = 'ADMIN'
    let ruoloEffettivo: jest.Mock

    beforeEach(async () => {
      ruolo = 'ADMIN'
      ruoloEffettivo = jest.fn().mockResolvedValue('ADMIN')
      lettura = {
        lista: jest.fn().mockResolvedValue({ elementi: [], totale: 0, pagina: 1, dimensione: 50 }),
        dettaglio: jest.fn().mockResolvedValue({ id: ID }),
        indice: jest.fn().mockResolvedValue({
          nomeFile: 'indice-x.xml',
          tipoMime: 'application/xml; charset=utf-8',
          contenuto: Buffer.from('<a/>'),
        }),
        rapporto: jest.fn().mockResolvedValue({
          nomeFile: 'rapporto-x.xml',
          tipoMime: 'application/xml',
          contenuto: Buffer.from('<r/>'),
        }),
        riepilogo: jest.fn().mockResolvedValue({ totale: 0 }),
      }
      scrittura = {
        riprova: jest.fn().mockResolvedValue({ id: 'nuovo', versione: 2 }),
        annulla: jest.fn().mockResolvedValue({ id: ID, stato: 'ANNULLATO' }),
      }
      riscarica = { riscarica: jest.fn().mockResolvedValue({ xfirId: 'x-nuovo', riscarico: 1 }) }
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const moduleRef = await Test.createTestingModule({
        controllers: [PacchettiConservazioneController],
        providers: [
          { provide: LetturaConservazioneService, useValue: lettura },
          { provide: RiprovaPacchettoService, useValue: scrittura },
          { provide: RiscaricaXfirService, useValue: riscarica },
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

    const http = () => request(app.getHttpServer())
    const binario = (res: any, cb: (e: Error | null, b: Buffer) => void) => {
      const pezzi: Buffer[] = []
      res.on('data', (c: Buffer) => pezzi.push(c))
      res.on('end', () => cb(null, Buffer.concat(pezzi)))
    }

    it('lista: filtri e paginazione passano al servizio con l azienda selezionata', async () => {
      await http()
        .get(
          '/conservazione/pacchetti?tipo=REGISTRO&stato=RIFIUTATO&ambiente=TEST&da=2026-01-01&a=2026-12-31&pagina=2&dimensione=20'
        )
        .expect(200)
      expect(lettura.lista).toHaveBeenCalledWith(
        TENANT,
        expect.objectContaining({
          tipo: 'REGISTRO',
          stato: 'RIFIUTATO',
          ambiente: 'TEST',
          da: '2026-01-01',
          a: '2026-12-31',
          pagina: 2,
          dimensione: 20,
        })
      )
    })

    it('lista: valori fuori elenco, date mal formate e pagine assurde: 400', async () => {
      for (const q of [
        'tipo=ALTRO',
        'stato=ALTRO',
        'ambiente=ALTRO',
        'da=ieri',
        'a=2026-1-1',
        'pagina=0',
        'dimensione=1000',
        'x=1',
      ]) {
        await http().get(`/conservazione/pacchetti?${q}`).expect(400)
      }
      expect(lettura.lista).not.toHaveBeenCalled()
    })

    it('un VIEWER legge tutto ma non riprova ne annulla', async () => {
      ruolo = 'VIEWER'
      ruoloEffettivo.mockResolvedValue('VIEWER')
      await http().get('/conservazione/pacchetti').expect(200)
      await http().get(`/conservazione/pacchetti/${ID}`).expect(200)
      await http().get(`/conservazione/pacchetti/${ID}/indice`).expect(200)
      await http().get(`/conservazione/pacchetti/${ID}/rapporto`).expect(200)
      await http().get('/conservazione/riepilogo').expect(200)
      await http().post(`/conservazione/pacchetti/${ID}/riprova`).expect(403)
      await http().post(`/conservazione/pacchetti/${ID}/riscarica-xfir`).expect(403)
      await http()
        .post(`/conservazione/pacchetti/${ID}/annulla`)
        .send({ motivo: 'MANUALE' })
        .expect(403)
      expect(scrittura.riprova).not.toHaveBeenCalled()
      expect(scrittura.annulla).not.toHaveBeenCalled()
      expect(riscarica.riscarica).not.toHaveBeenCalled()
    })

    it('un ADMIN del token ma solo VIEWER nell azienda scelta non riprova ne annulla', async () => {
      ruoloEffettivo.mockResolvedValue('VIEWER')
      await http().post(`/conservazione/pacchetti/${ID}/riprova`).expect(403)
      await http().post(`/conservazione/pacchetti/${ID}/riscarica-xfir`).expect(403)
      await http()
        .post(`/conservazione/pacchetti/${ID}/annulla`)
        .send({ motivo: 'MANUALE' })
        .expect(403)
      expect(scrittura.riprova).not.toHaveBeenCalled()
      expect(scrittura.annulla).not.toHaveBeenCalled()
      expect(riscarica.riscarica).not.toHaveBeenCalled()
    })

    it('senza azienda selezionata: errore e servizi mai chiamati', async () => {
      const r = await http().get('/conservazione/pacchetti').set('x-senza-azienda', '1')
      expect(r.status).toBeGreaterThanOrEqual(400)
      expect(lettura.lista).not.toHaveBeenCalled()
    })

    it('id non UUID: 400', async () => {
      await http().get('/conservazione/pacchetti/non-un-uuid').expect(400)
      await http().post('/conservazione/pacchetti/non-un-uuid/riprova').expect(400)
      expect(lettura.dettaglio).not.toHaveBeenCalled()
      expect(scrittura.riprova).not.toHaveBeenCalled()
    })

    it('indice e rapporto: byte, Content-Type, nome file e intestazioni di sicurezza', async () => {
      const i = await http()
        .get(`/conservazione/pacchetti/${ID}/indice`)
        .buffer()
        .parse(binario)
        .expect(200)
      expect(i.headers['content-type']).toContain('application/xml')
      expect(i.headers['content-disposition']).toBe('attachment; filename="indice-x.xml"')
      expect(i.headers['x-content-type-options']).toBe('nosniff')
      expect(i.headers['cache-control']).toBe('no-store')
      expect(i.body.toString()).toBe('<a/>')
      const r = await http().get(`/conservazione/pacchetti/${ID}/rapporto`).expect(200)
      expect(r.headers['content-disposition']).toBe('attachment; filename="rapporto-x.xml"')
      expect(lettura.indice).toHaveBeenCalledWith(TENANT, ID)
      expect(lettura.rapporto).toHaveBeenCalledWith(TENANT, ID)
    })

    it('rapporto assente: il 404 del servizio arriva nel body', async () => {
      lettura.rapporto.mockRejectedValue(
        new NotFoundException({ error: 'RAPPORTO_ASSENTE', message: 'Manca' })
      )
      const r = await http().get(`/conservazione/pacchetti/${ID}/rapporto`)
      expect(r.status).toBe(404)
      expect(JSON.stringify(r.body)).toContain('RAPPORTO_ASSENTE')
    })

    it('riprova: azienda, utente e id al servizio; 201 e i 409 nel body', async () => {
      await http().post(`/conservazione/pacchetti/${ID}/riprova`).expect(201)
      expect(scrittura.riprova).toHaveBeenCalledWith(TENANT, 'utente-1', ID)
      scrittura.riprova.mockRejectedValue(
        new ConflictException({ error: 'NON_RIPROVABILE', message: 'No' })
      )
      const r = await http().post(`/conservazione/pacchetti/${ID}/riprova`)
      expect(r.status).toBe(409)
      expect(JSON.stringify(r.body)).toContain('NON_RIPROVABILE')
    })

    it('riscarica-xfir: azienda selezionata, utente e id al servizio; 201; i 409 e i 502 nel body; id non UUID 400', async () => {
      const r = await http().post(`/conservazione/pacchetti/${ID}/riscarica-xfir`).expect(201)
      expect(riscarica.riscarica).toHaveBeenCalledWith(TENANT, 'utente-1', ID)
      expect(r.body).toEqual({ xfirId: 'x-nuovo', riscarico: 1 })
      riscarica.riscarica.mockRejectedValue(
        new ConflictException({ error: 'XFIR_INTEGRO', message: 'Integro' })
      )
      const c = await http().post(`/conservazione/pacchetti/${ID}/riscarica-xfir`)
      expect(c.status).toBe(409)
      expect(JSON.stringify(c.body)).toContain('XFIR_INTEGRO')
      riscarica.riscarica.mockClear()
      await http().post('/conservazione/pacchetti/non-un-uuid/riscarica-xfir').expect(400)
      expect(riscarica.riscarica).not.toHaveBeenCalled()
    })

    it('annulla: solo i motivi MANUALE e SORGENTE_ALTERATA, nota facoltativa e corta', async () => {
      await http()
        .post(`/conservazione/pacchetti/${ID}/annulla`)
        .send({ motivo: 'MANUALE', nota: 'errore di configurazione' })
        .expect(200)
      expect(scrittura.annulla).toHaveBeenCalledWith(TENANT, 'utente-1', ID, {
        motivo: 'MANUALE',
        nota: 'errore di configurazione',
      })
      scrittura.annulla.mockClear()
      await http()
        .post(`/conservazione/pacchetti/${ID}/annulla`)
        .send({ motivo: 'SORGENTE_ALTERATA' })
        .expect(200)
      expect(scrittura.annulla).toHaveBeenCalledWith(TENANT, 'utente-1', ID, {
        motivo: 'SORGENTE_ALTERATA',
      })
      scrittura.annulla.mockClear()
      for (const corpo of [
        {},
        { motivo: 'CAMBIO_AMBIENTE' },
        { motivo: 'SORGENTE_SUPERATA' },
        { motivo: 'MANUALE', nota: 'x'.repeat(401) },
        { motivo: 'MANUALE', altro: 1 },
      ]) {
        await http().post(`/conservazione/pacchetti/${ID}/annulla`).send(corpo).expect(400)
      }
      expect(scrittura.annulla).not.toHaveBeenCalled()
    })

    it('annulla: il 409 NON_ANNULLABILE arriva nel body', async () => {
      scrittura.annulla.mockRejectedValue(
        new ConflictException({ error: 'NON_ANNULLABILE', message: 'No' })
      )
      const r = await http()
        .post(`/conservazione/pacchetti/${ID}/annulla`)
        .send({ motivo: 'MANUALE' })
      expect(r.status).toBe(409)
      expect(JSON.stringify(r.body)).toContain('NON_ANNULLABILE')
    })
  })
})
