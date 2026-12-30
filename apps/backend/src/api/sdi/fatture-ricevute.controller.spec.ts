/**
 * FattureRicevuteController con pipe, guard dei ruoli, modulo commerciale, multer e filtro reali:
 * ruoli, azienda selezionata, intestazioni degli scarichi, limiti del caricamento, zip, un solo
 * caricamento alla volta. La lettura è finta (ha la sua spec su Postgres).
 */
import { ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_FILTER, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import JSZip from 'jszip'
import { request as richiestaHttp, type ClientRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import request from 'supertest'
import { ModuliAttiviService } from '../../application/admin/moduli-attivi.service'
import { ArchiviaFattureRicevuteService } from '../../application/sdi/ricevute/archivia-fatture-ricevute.service'
import { LetturaFattureRicevuteService } from '../../application/sdi/ricevute/lettura-fatture-ricevute.service'
import { RisolviArrivoScartatoService } from '../../application/sdi/ricevute/risolvi-arrivo-scartato.service'
import { ROLES_KEY } from '../../auth/decorators/roles.decorator'
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard'
import { HttpExceptionFilter } from '../../core/filters/http-exception.filter'
import { ModuloAttivoInterceptor } from '../../core/interceptors/modulo-attivo.interceptor'
import { RuoloEffettivoService } from '../me/ruolo-effettivo.service'
import { SemaforoCaricamentoFatture } from './fatture-ricevute-upload'
import { FattureRicevuteController } from './fatture-ricevute.controller'

const TENANT_TOKEN = '5a5a5a5a-0000-4000-8000-00000000000a'
const TENANT = '5a5a5a5a-0000-4000-8000-00000000000b'
const UTENTE = 'e1e1e1e1-0000-4000-8000-000000000003'
const ID = '7e7e7e7e-0000-4000-8000-000000000004'
const MB = 1024 * 1024

const archiviato = (nomeFile: string) => ({
  nomeFile,
  esito: 'ARCHIVIATO',
  motivo: null,
  motivi: [],
  fatture: [],
})

const pausa = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('FattureRicevuteController', () => {
  it('ogni rotta ha @Roles: lettura a tutti, scrittura senza VIEWER, scartate agli amministratori', () => {
    const reflector = new Reflector()
    const proto = FattureRicevuteController.prototype as any
    const ruoli = (nome: string) => reflector.get<string[]>(ROLES_KEY, proto[nome])
    for (const nome of ['elenco', 'dettaglio', 'html', 'file', 'allegato']) {
      expect(ruoli(nome)).toEqual(['SUPER_ADMIN', 'ADMIN', 'OPERATOR', 'VIEWER'])
    }
    expect(ruoli('carica')).toEqual(['SUPER_ADMIN', 'ADMIN', 'OPERATOR'])
    expect(ruoli('scartate')).toEqual(['SUPER_ADMIN', 'ADMIN'])
    expect(ruoli('risolvi')).toEqual(['SUPER_ADMIN', 'ADMIN'])
  })

  describe('HTTP', () => {
    let app: INestApplication
    let ruolo: string
    let ruoloNellAzienda: string
    let ruoloDaHeader: string | undefined
    let moduli: jest.Mock
    let lettura: Record<string, jest.Mock>
    let archivia: jest.Mock
    let risolvi: jest.Mock
    let semaforo: SemaforoCaricamentoFatture

    beforeEach(async () => {
      ruolo = 'OPERATOR'
      ruoloNellAzienda = 'OPERATOR'
      ruoloDaHeader = undefined
      moduli = jest.fn().mockResolvedValue(['sdi'])
      lettura = {
        elenco: jest.fn().mockResolvedValue({ elementi: [], totale: 0 }),
        scartate: jest.fn().mockResolvedValue({ elementi: [], totale: 0 }),
        dettaglio: jest.fn().mockResolvedValue({ id: ID }),
        html: jest.fn().mockResolvedValue('<!doctype html><p>città</p>'),
        originale: jest
          .fn()
          .mockResolvedValue({ nomeFile: 'fattura "1".xml', contenuto: Buffer.from('<x/>') }),
        allegato: jest
          .fn()
          .mockResolvedValue({ nomeFile: 'città\r\n"x".pdf', contenuto: Buffer.from('PDF') }),
      }
      // Per difetto l'archiviazione vera: sui file non ammessi si ferma prima del database.
      const vera = new ArchiviaFattureRicevuteService({} as never)
      archivia = jest.fn((...args: Parameters<typeof vera.archivia>) => vera.archivia(...args))
      risolvi = jest.fn().mockResolvedValue(undefined)
      const logger: any = {
        setContext: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      }
      const moduleRef = await Test.createTestingModule({
        controllers: [FattureRicevuteController],
        providers: [
          SemaforoCaricamentoFatture,
          { provide: LetturaFattureRicevuteService, useValue: lettura },
          { provide: ArchiviaFattureRicevuteService, useValue: { archivia } },
          { provide: RisolviArrivoScartatoService, useValue: { risolvi } },
          {
            provide: RuoloEffettivoService,
            useValue: {
              accesso: jest.fn(async () => ruoloDaHeader ?? ruolo),
              ruoloEffettivo: jest.fn(async () => ruoloNellAzienda),
            },
          },
          { provide: ModuliAttiviService, useValue: { moduliAttivi: moduli } },
          { provide: APP_INTERCEPTOR, useClass: ModuloAttivoInterceptor },
          { provide: APP_FILTER, useValue: new HttpExceptionFilter(logger) },
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: ExecutionContext) => {
            const req = ctx.switchToHttp().getRequest()
            req.user = { id: UTENTE, tenantId: TENANT_TOKEN, role: ruolo }
            req.tenantId = TENANT
            return true
          },
        })
        .compile()
      app = moduleRef.createNestApplication()
      app.useGlobalPipes(
        new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
      )
      // Una sola porta per tutta la prova: le richieste in parallelo non ne aprono altre.
      await app.listen(0)
      semaforo = app.get(SemaforoCaricamentoFatture)
    })

    afterEach(async () => {
      await app.close()
    })

    const http = () => request(app.getHttpServer())
    const carica = (nome: string, contenuto: Buffer = Buffer.from('<x/>')) =>
      http().post('/fatture-ricevute/caricamento').attach('file', contenuto, nome)

    describe('consultazione', () => {
      it('elenco: azienda della richiesta, filtri e valori predefiniti', async () => {
        ruolo = 'VIEWER'
        await http()
          .get('/fatture-ricevute')
          .query({ q: '100%', tipo: 'TD16', dal: '2026-01-01', origine: 'PROVIDER', prova: 'SOLE' })
          .expect(200)
        expect(lettura.elenco).toHaveBeenCalledWith(TENANT, {
          q: '100%',
          tipo: 'TD16',
          dal: '2026-01-01',
          origine: 'PROVIDER',
          prova: 'SOLE',
          pagina: 1,
          perPagina: 25,
        })
      })

      it.each([
        { perPagina: 101 },
        { perPagina: 0 },
        { pagina: 0 },
        { tipo: 'fattura' },
        { origine: 'ALTRO' },
        { prova: 'true' },
        { dal: '2026-02-30' },
        { al: 'ieri' },
        { tenantId: TENANT_TOKEN },
      ])('elenco: %j → 400', async query => {
        await http().get('/fatture-ricevute').query(query).expect(400)
        expect(lettura.elenco).not.toHaveBeenCalled()
      })

      it('scartate: OPERATOR 403, ADMIN le vede (rotta statica, non un id)', async () => {
        await http().get('/fatture-ricevute/scartate').expect(403)
        ruolo = 'ADMIN'
        await http().get('/fatture-ricevute/scartate?pagina=2&perPagina=10').expect(200)
        expect(lettura.scartate).toHaveBeenCalledWith(TENANT, {
          pagina: 2,
          perPagina: 10,
          vista: 'APERTI',
        })
        await http().get('/fatture-ricevute/scartate?vista=RISOLTI').expect(200)
        expect(lettura.scartate).toHaveBeenLastCalledWith(
          TENANT,
          expect.objectContaining({ vista: 'RISOLTI' })
        )
        await http().get('/fatture-ricevute/scartate?vista=TUTTI').expect(400)
        expect(lettura.dettaglio).not.toHaveBeenCalled()
      })

      it('scartate: ADMIN nel token ma OPERATOR nell’azienda selezionata → 403', async () => {
        ruolo = 'ADMIN'
        ruoloDaHeader = 'OPERATOR'
        await http().get('/fatture-ricevute/scartate').set('X-Tenant-ID', TENANT).expect(403)
        expect(lettura.scartate).not.toHaveBeenCalled()
      })

      describe('segna come risolto', () => {
        const segna = (motivo: unknown, id = ID) =>
          http().post(`/fatture-ricevute/scartate/${id}/risolto`).send({ motivo })

        it('ADMIN: 204, con utente e motivo ripulito', async () => {
          ruolo = ruoloNellAzienda = 'ADMIN'
          await segna('  Caricata a mano ').expect(204)
          expect(risolvi).toHaveBeenCalledWith(TENANT, UTENTE, ID, 'Caricata a mano')
        })

        it('OPERATOR, o ADMIN solo nella propria azienda: 403', async () => {
          await segna('x').expect(403)
          ruolo = 'ADMIN'
          await segna('x').expect(403)
          expect(risolvi).not.toHaveBeenCalled()
        })

        it.each([undefined, '', '   ', 'x'.repeat(201), 'a\u0000b', 5])(
          'motivo %j → 400',
          async motivo => {
            ruolo = ruoloNellAzienda = 'ADMIN'
            await segna(motivo).expect(400)
            expect(risolvi).not.toHaveBeenCalled()
          }
        )

        it('id che non è un UUID → 404', async () => {
          ruolo = ruoloNellAzienda = 'ADMIN'
          await segna('x', 'abc').expect(404)
        })
      })

      it.each(['', '/html', '/file', '/allegati/0'])(
        'id che non è un UUID → 404 generico (%s)',
        async coda => {
          const r = await http().get(`/fatture-ricevute/abc${coda}`).expect(404)
          expect(r.body.error).toBe('FATTURA_RICEVUTA_NON_TROVATA')
        }
      )

      it.each(['-1', 'x', '1.5', '99999999'])('indice di allegato %s → 404', async indice => {
        const r = await http().get(`/fatture-ricevute/${ID}/allegati/${indice}`).expect(404)
        expect(r.body.error).toBe('ALLEGATO_NON_TROVATO')
        expect(lettura.allegato).not.toHaveBeenCalled()
      })

      it('html: tipo, CSP chiusa e nosniff', async () => {
        const r = await http().get(`/fatture-ricevute/${ID}/html`).expect(200)
        expect(r.headers['content-type']).toBe('text/html; charset=utf-8')
        expect(r.headers['content-security-policy']).toBe(
          "default-src 'none'; style-src 'unsafe-inline'"
        )
        expect(r.headers['x-content-type-options']).toBe('nosniff')
        expect(r.headers['cache-control']).toBe('private, no-store')
        expect(r.text).toContain('città')
      })

      it('scarico dell’originale: attachment binario, nessuna virgoletta che spezzi il nome', async () => {
        const r = await http().get(`/fatture-ricevute/${ID}/file`).expect(200)
        expect(r.headers['content-type']).toBe('application/octet-stream')
        expect(r.headers['x-content-type-options']).toBe('nosniff')
        expect(r.headers['content-disposition']).toBe(
          `attachment; filename="fattura _1_.xml"; filename*=UTF-8''fattura%20%221%22.xml`
        )
        expect(r.headers['cache-control']).toBe('private, no-store')
        expect(lettura.originale).toHaveBeenCalledWith(TENANT, ID)
      })

      it('scarico di un allegato: nome ostile ripulito', async () => {
        const r = await http().get(`/fatture-ricevute/${ID}/allegati/3`).expect(200)
        expect(lettura.allegato).toHaveBeenCalledWith(TENANT, ID, 3)
        expect(r.headers['cache-control']).toBe('private, no-store')
        expect(r.headers['content-type']).toBe('application/octet-stream')
        expect(r.headers['content-disposition']).toBe(
          `attachment; filename="citt__x_.pdf"; filename*=UTF-8''citt%C3%A0%22x%22.pdf`
        )
      })

      it('senza il modulo sdi: 403 MODULO_NON_ATTIVO, anche sul caricamento', async () => {
        moduli.mockResolvedValue([])
        for (const r of [await http().get('/fatture-ricevute'), await carica('a.xml')]) {
          expect(r.status).toBe(403)
          expect(r.body.error).toBe('MODULO_NON_ATTIVO')
        }
        expect(archivia).not.toHaveBeenCalled()
      })
    })

    describe('caricamento', () => {
      it('VIEWER → 403', async () => {
        ruolo = 'VIEWER'
        await carica('a.xml').expect(403)
        expect(archivia).not.toHaveBeenCalled()
      })

      it('ruolo effettivo nell’azienda insufficiente → 403', async () => {
        ruoloNellAzienda = 'VIEWER'
        await carica('a.xml').expect(403)
        expect(archivia).not.toHaveBeenCalled()
      })

      it('OPERATOR → 200, con azienda e utente della richiesta', async () => {
        archivia.mockResolvedValueOnce(archiviato('a.xml'))
        const r = await carica('a.xml').expect(200)
        expect(r.body).toEqual({
          esiti: [archiviato('a.xml')],
          ignorati: 0,
          nomiIgnorati: [],
        })
        expect(archivia).toHaveBeenCalledWith(
          TENANT,
          { nomeFile: 'a.xml', contenuto: Buffer.from('<x/>') },
          { tipo: 'CARICAMENTO', utenteId: UTENTE }
        )
      })

      it('confermaProva: arriva all’archivio, anche per le voci di uno zip; altri valori → 400', async () => {
        const conferma = (valore: string, nome: string, contenuto: Buffer) =>
          http()
            .post('/fatture-ricevute/caricamento')
            .query({ confermaProva: valore })
            .attach('file', contenuto, nome)
        archivia.mockResolvedValue(archiviato('a.xml'))
        const zip = await new JSZip().file('a.xml', '<x/>').generateAsync({ type: 'nodebuffer' })
        await conferma('true', 'a.xml', Buffer.from('<x/>')).expect(200)
        await conferma('true', 'a.zip', zip).expect(200)
        expect(archivia).toHaveBeenCalledTimes(2)
        for (const [, , origine] of archivia.mock.calls) {
          expect(origine).toEqual({ tipo: 'CARICAMENTO', utenteId: UTENTE, confermaProva: true })
        }
        await conferma('forse', 'a.xml', Buffer.from('<x/>')).expect(400)
      })

      it.each(['a.xml_metaDato.xml', 'IT01_b.xml.p7m_METADATO.XML'])(
        'file di metadati da solo (%s): ignorato come nello zip',
        async nome => {
          const r = await carica(nome).expect(200)
          expect(r.body).toEqual({ esiti: [], ignorati: 1, nomiIgnorati: [] })
          expect(archivia).not.toHaveBeenCalled()
        }
      )

      it('.pdf → esito RIFIUTATO con il motivo', async () => {
        const r = await carica('a.pdf').expect(200)
        expect(r.body.esiti).toEqual([
          expect.objectContaining({ nomeFile: 'a.pdf', esito: 'RIFIUTATO' }),
        ])
        expect(r.body.esiti[0].motivi[0]).toContain('tipo di file non ammesso')
      })

      it('.xml di 5 MB + 1 → 413', async () => {
        const r = await carica('a.xml', Buffer.alloc(5 * MB + 1)).expect(413)
        expect(r.body.message).toBe('Il file supera 5 MB')
        expect(archivia).not.toHaveBeenCalled()
      })

      it('zip oltre 50 MB → 413', async () => {
        const r = await carica('a.zip', Buffer.alloc(50 * MB + 2))
        expect(r.status).toBe(413)
        expect(r.body.message).toBe('Lo zip supera 50 MB')
      })

      it('senza file o con un campo in più → 400', async () => {
        await http().post('/fatture-ricevute/caricamento').expect(400)
        await http()
          .post('/fatture-ricevute/caricamento')
          .field('tenantId', TENANT_TOKEN)
          .attach('file', Buffer.from('<x/>'), 'a.xml')
          .expect(400)
        expect(archivia).not.toHaveBeenCalled()
      })

      it('zip: un esito per voce, le saltate col motivo, una che fallisce non ferma le altre', async () => {
        const zip = new JSZip()
        zip.file('uno.xml', '<x/>')
        zip.file('note.txt', 'ciao')
        zip.file('due.xml', '<x/>')
        zip.file('tre.xml', '<x/>')
        archivia
          .mockResolvedValueOnce(archiviato('uno.xml'))
          .mockRejectedValueOnce(new Error('database giù'))
          .mockResolvedValueOnce(archiviato('tre.xml'))

        const r = await carica('lotto.zip', await zip.generateAsync({ type: 'nodebuffer' })).expect(
          200
        )

        expect(r.body.esiti.map((e: any) => [e.nomeFile, e.esito, e.motivi])).toEqual([
          ['uno.xml', 'ARCHIVIATO', []],
          ['due.xml', 'RIFIUTATO', ['archiviazione non riuscita, riprova']],
          ['tre.xml', 'ARCHIVIATO', []],
        ])
        expect(JSON.stringify(r.body)).not.toContain('database')
        expect(r.body.ignorati).toBe(1)
        expect(r.body.nomiIgnorati).toEqual(['note.txt'])
      })

      it('zip di soli file ignorati: nessun esito, il conteggio e nessuna archiviazione', async () => {
        const zip = new JSZip()
        zip.file('a.xml_metaDato.xml', '<m/>')
        zip.file('note.txt', 'ciao')

        const r = await carica('lotto.zip', await zip.generateAsync({ type: 'nodebuffer' })).expect(
          200
        )

        expect(r.body).toEqual({ esiti: [], ignorati: 2, nomiIgnorati: ['note.txt'] })
        expect(archivia).not.toHaveBeenCalled()
      })

      it.each([Buffer.from('non sono uno zip'), Buffer.from('PK\x03\x04rotto', 'latin1')])(
        'zip illeggibile → esito RIFIUTATO, non un errore',
        async contenuto => {
          const r = await carica('lotto.zip', contenuto).expect(200)
          expect(r.body.esiti).toEqual([
            {
              nomeFile: 'lotto.zip',
              esito: 'RIFIUTATO',
              motivo: 'FILE_NON_VALIDO',
              motivi: ['zip non leggibile'],
              fatture: [],
            },
          ])
        }
      )

      /** Archiviazione che resta in corso finché non la si sblocca. */
      function archiviazioneSospesa() {
        let sblocca!: () => void
        let avviata!: () => void
        const inCorso = new Promise<void>(r => (avviata = r))
        const fine = new Promise<void>(r => (sblocca = r))
        archivia.mockImplementationOnce(async () => {
          avviata()
          await fine
          return archiviato('a.xml')
        })
        return { inCorso, sblocca }
      }

      /** Invio multipart a mano, per poter chiudere la connessione quando serve. */
      function invioManuale(corpo: string, lunghezza = Buffer.byteLength(corpo)): ClientRequest {
        const { port } = app.getHttpServer().address() as AddressInfo
        const invio = richiestaHttp({
          port,
          method: 'POST',
          path: '/fatture-ricevute/caricamento',
          headers: {
            'content-type': 'multipart/form-data; boundary=x',
            'content-length': String(lunghezza),
          },
        })
        invio.on('error', () => undefined)
        invio.write(corpo)
        return invio
      }
      const INIZIO =
        '--x\r\nContent-Disposition: form-data; name="file"; filename="a.xml"\r\n\r\n<x/>'

      it('occupato oltre l’attesa → 503 CARICAMENTO_OCCUPATO con Retry-After, poi si riprende', async () => {
        semaforo.attesaMassimaMs = 50
        const { inCorso, sblocca } = archiviazioneSospesa()
        const primo = carica('a.xml').then(r => r)
        await inCorso

        const secondo = await carica('b.xml').expect(503)
        expect(secondo.body).toMatchObject({
          error: 'CARICAMENTO_OCCUPATO',
          message: 'Un altro caricamento è in corso: riprova fra poco.',
        })
        expect(secondo.headers['retry-after']).toBe('5')
        expect(archivia).toHaveBeenCalledTimes(1)

        sblocca()
        expect((await primo).status).toBe(200)
        archivia.mockResolvedValueOnce(archiviato('c.xml'))
        await carica('c.xml').expect(200)
      })

      it('un caricamento alla volta: chi aspetta poco passa quando il primo finisce', async () => {
        const { inCorso, sblocca } = archiviazioneSospesa()
        const primo = carica('a.xml').then(r => r)
        await inCorso
        archivia.mockResolvedValueOnce(archiviato('b.xml'))
        const secondo = carica('b.xml').then(r => r)
        await pausa(100)
        expect(archivia).toHaveBeenCalledTimes(1)

        sblocca()
        expect((await primo).status).toBe(200)
        expect((await secondo).status).toBe(200)
        expect(archivia).toHaveBeenCalledTimes(2)
      })

      it('un invio interrotto a metà non tiene occupato il posto', async () => {
        semaforo.attesaMassimaMs = 500
        const interrotta = invioManuale(INIZIO, 100_000)
        await pausa(100)
        interrotta.destroy()
        await pausa(100)

        archivia.mockResolvedValueOnce(archiviato('b.xml'))
        await carica('b.xml').expect(200)
        expect(archivia).toHaveBeenCalledTimes(1)
      })

      it('client che chiude durante l’archiviazione: il posto si libera solo quando finisce', async () => {
        semaforo.attesaMassimaMs = 50
        const { inCorso, sblocca } = archiviazioneSospesa()
        const abbandonata = invioManuale(`${INIZIO}\r\n--x--\r\n`)
        await inCorso
        abbandonata.destroy()
        await pausa(50)
        await carica('b.xml').expect(503)

        sblocca()
        await pausa(50)
        archivia.mockResolvedValueOnce(archiviato('c.xml'))
        await carica('c.xml').expect(200)
      })

      /** Aspetta che la condizione si avveri, al massimo un secondo. */
      async function finche(condizione: () => boolean) {
        for (let i = 0; i < 100 && !condizione(); i++) await pausa(10)
        expect(condizione()).toBe(true)
      }

      it('coda piena → subito 503 CARICAMENTO_OCCUPATO', async () => {
        semaforo.codaMassima = 0
        const { inCorso, sblocca } = archiviazioneSospesa()
        const primo = carica('a.xml').then(r => r)
        await inCorso

        const inizio = Date.now()
        const r = await carica('b.xml').expect(503)
        expect(Date.now() - inizio).toBeLessThan(semaforo.attesaMassimaMs / 2)
        expect(r.body.error).toBe('CARICAMENTO_OCCUPATO')
        expect(r.headers['retry-after']).toBe('5')

        sblocca()
        await primo
      })

      it.each([
        ['corpo completo', `${INIZIO}\r\n--x--\r\n`, undefined],
        ['corpo a metà', INIZIO, 10 * MB],
      ])('chi si disconnette esce subito dalla coda (%s)', async (_nome, corpo, lunghezza) => {
        const { inCorso, sblocca } = archiviazioneSospesa()
        const primo = carica('a.xml').then(r => r)
        await inCorso
        const inAttesa = invioManuale(corpo, lunghezza)
        await finche(() => semaforo.inAttesa === 1)
        inAttesa.destroy()
        await finche(() => semaforo.inAttesa === 0)

        sblocca()
        await primo
        expect(archivia).toHaveBeenCalledTimes(1)
      })

      it('chi chiude mentre aspetta il posto non lo trattiene', async () => {
        const { inCorso, sblocca } = archiviazioneSospesa()
        const primo = carica('a.xml').then(r => r)
        await inCorso
        const inAttesa = invioManuale(`${INIZIO}\r\n--x--\r\n`)
        await pausa(50)
        inAttesa.destroy()
        await pausa(50)

        sblocca()
        expect((await primo).status).toBe(200)
        semaforo.attesaMassimaMs = 500
        archivia.mockResolvedValueOnce(archiviato('c.xml'))
        await carica('c.xml').expect(200)
        expect(archivia).toHaveBeenCalledTimes(2)
      })
    })
  })
})
