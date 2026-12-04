import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { creaCertificatoDiTest } from './aiuti/certificati'

/** Copie cartacee (P11): condizioni sul file, completamento della transazione e copie di un altro trasportatore. */
async function intestazioni(): Promise<{ authorization: string }> {
  const { chiavePrivataPem, certificatoBase64Der } = creaCertificatoDiTest()
  const chiave = await importPKCS8(chiavePrivataPem, 'RS256')
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', x5c: [certificatoBase64Der] } as never)
    .setIssuer('operatore-test')
    .setSubject('operatore-test')
    .setAudience('rentrigov.demo.api')
    .setIssuedAt()
    .setExpirationTime('300s')
    .setJti(randomUUID())
    .sign(chiave)
  return { authorization: `Bearer ${token}` }
}

const NUMERO_FIR = 'TSTB12345XY'
const SITO_TRASP = 'OP1234ABC000002-AB0002'
const CF_PRODUTTORE = 'RSSMRA80A01F205X'
const CF_TRASPORTATORE = '01234567890'

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione')])
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('png'),
])

function corpo(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    numero_fir: NUMERO_FIR,
    data_emissione: '2026-11-20T10:00:00Z',
    file_content: PDF.toString('base64'),
    nome_file: 'scansione.pdf',
    mime: 'application/pdf',
    produttore: { codice_fiscale: CF_PRODUTTORE, denominazione: 'Produttore SRL' },
    trasportatori: [{ codice_fiscale: CF_TRASPORTATORE, denominazione: 'Trasporti SRL' }],
    ...extra,
  }
}

async function carica(app: any, extra: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: `/formulari/v1.0/copia-cartacea/caricamento/${SITO_TRASP}`,
    headers: await intestazioni(),
    payload: corpo(extra),
  })
}

describe('Copia FIR cartaceo (P11)', () => {
  describe('condizioni sul file (formulari.yaml r. 3001)', () => {
    it('accetta un PDF e un PNG coerenti con il MIME dichiarato', async () => {
      const app = creaApp()
      expect((await carica(app)).statusCode).toBe(202)
      const png = await carica(app, {
        file_content: PNG.toString('base64'),
        nome_file: 'a.png',
        mime: 'image/png',
      })
      expect(png.statusCode).toBe(202)
    })

    it('rifiuta un file che non e PDF/JPG/PNG anche se dichiarato PDF: 400', async () => {
      const app = creaApp()
      const r = await carica(app, {
        file_content: Buffer.from('MZ\x90\x00eseguibile').toString('base64'),
      })
      expect(r.statusCode).toBe(400)
      expect(r.json().detail).toMatch(/formati ammessi/)
    })

    it('rifiuta un MIME diverso dal contenuto: 400', async () => {
      const app = creaApp()
      const r = await carica(app, { mime: 'image/png' })
      expect(r.statusCode).toBe(400)
    })

    it('rifiuta oltre 5 MB, ammette esattamente 5 MB', async () => {
      const app = creaApp()
      const troppo = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)])
      expect((await carica(app, { file_content: troppo.toString('base64') })).statusCode).toBe(400)
      const esatto = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024 - 5)])
      expect((await carica(app, { file_content: esatto.toString('base64') })).statusCode).toBe(202)
    })

    it('rifiuta una data di emissione futura: 400', async () => {
      const app = creaApp()
      const r = await carica(app, { data_emissione: '2999-01-01T00:00:00Z' })
      expect(r.statusCode).toBe(400)
    })

    it('rifiuta la copia cartacea se per un FIR accettato c e gia la copia digitale: 400', async () => {
      const app = creaApp()
      await app.inject({
        method: 'POST',
        url: '/__controllo/formulario',
        payload: { numero_fir: NUMERO_FIR, stato: 'Accettato', produttore: CF_PRODUTTORE },
      })
      const dig = await app.inject({
        method: 'POST',
        url: `/formulari/v1.0/copia-digitale/caricamento/${NUMERO_FIR}`,
        headers: await intestazioni(),
        payload: { num_iscr_sito: SITO_TRASP, xfir: Buffer.from('xfir').toString('base64') },
      })
      expect(dig.statusCode).toBe(202)
      const r = await carica(app)
      expect(r.statusCode).toBe(400)
      expect(r.json().title).toMatch(/digitale/i)
    })
  })

  describe('completamento della transazione (canale di controllo)', () => {
    it('di default resta in elaborazione; con il completamento automatico porta l identificativo', async () => {
      const app = creaApp()
      const r1 = await carica(app)
      const st1 = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/${r1.json().transazione_id}/status`,
        headers: await intestazioni(),
      })
      expect(st1.statusCode).toBe(200)

      await app.inject({
        method: 'POST',
        url: '/__controllo/copie/completamento-automatico',
        payload: { attivo: true },
      })
      const r2 = await carica(app, { nome_file: 'b.pdf' })
      const id = r2.json().transazione_id
      const st2 = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/${id}/status`,
        headers: await intestazioni(),
      })
      expect(st2.statusCode).toBe(303)
      const esito = await app.inject({
        method: 'GET',
        url: st2.headers.location as string,
        headers: await intestazioni(),
      })
      expect(esito.json().esito).toEqual({ identificativo: id })
    })
  })

  describe('copia caricata da un altro trasportatore (canale di controllo)', () => {
    it('e visibile al produttore, che la conferma e la respinge; il documento e scaricabile', async () => {
      const app = creaApp()
      const seme = await app.inject({
        method: 'POST',
        url: '/__controllo/copie/cartacea',
        payload: {
          numero_fir: NUMERO_FIR,
          produttore: { codice_fiscale: CF_PRODUTTORE, denominazione: 'Produttore SRL' },
          trasportatori: [{ codice_fiscale: CF_TRASPORTATORE, denominazione: 'Trasporti SRL' }],
        },
      })
      expect(seme.statusCode).toBe(201)
      const id = seme.json().identificativo

      const elenco = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}?confermate=false`,
        headers: await intestazioni(),
      })
      expect(elenco.json()).toHaveLength(1)
      expect(elenco.json()[0].produttore.data_conferma).toBeNull()

      const conferma = await app.inject({
        method: 'PUT',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}`,
        headers: await intestazioni(),
        payload: { identificativo: id, ruolo: 'Produttore' },
      })
      expect(conferma.statusCode).toBe(204)
      const dopo = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}/${id}`,
        headers: await intestazioni(),
      })
      expect(dopo.json().produttore.data_conferma).not.toBeNull()

      const senzaConferma = await app.inject({
        method: 'PUT',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_TRASPORTATORE}`,
        headers: await intestazioni(),
        payload: { identificativo: id, ruolo: 'Trasportatore', respingi: true },
      })
      expect(senzaConferma.statusCode).toBe(400)

      const respinta = await app.inject({
        method: 'PUT',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}`,
        headers: await intestazioni(),
        payload: { identificativo: id, ruolo: 'Produttore', respingi: true },
      })
      expect(respinta.statusCode).toBe(204)
      const dopoRespinta = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}/${id}`,
        headers: await intestazioni(),
      })
      expect(dopoRespinta.json().produttore.data_conferma).toBeNull()

      const doc = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_PRODUTTORE}/${id}/documento`,
        headers: await intestazioni(),
      })
      expect(doc.json()).toMatchObject({ mime: 'application/pdf', nome_file: 'scansione.pdf' })
      expect(Buffer.from(doc.json().content, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    })

    it('un soggetto non pertinente non la vede (404)', async () => {
      const app = creaApp()
      const seme = await app.inject({
        method: 'POST',
        url: '/__controllo/copie/cartacea',
        payload: {
          numero_fir: NUMERO_FIR,
          produttore: { codice_fiscale: CF_PRODUTTORE, denominazione: 'P' },
        },
      })
      const r = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/conferma/${CF_TRASPORTATORE}/${seme.json().identificativo}`,
        headers: await intestazioni(),
      })
      expect(r.statusCode).toBe(404)
    })

    it('azzera cancella anche le copie cartacee', async () => {
      const app = creaApp()
      await carica(app)
      await app.inject({ method: 'POST', url: '/__controllo/copie/azzera' })
      const elenco = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/copia-cartacea/caricamento/${SITO_TRASP}`,
        headers: await intestazioni(),
      })
      expect(elenco.json()).toEqual([])
    })
  })
})
