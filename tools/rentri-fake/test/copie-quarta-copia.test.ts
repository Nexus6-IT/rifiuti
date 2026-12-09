import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { Archivio } from '../src/stato/archivio'
import { creaCertificatoDiTest } from './aiuti/certificati'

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
const SITO_DEST = 'OP1234ABC000002-AB0002'
const CF_PRODUTTORE = 'RSSMRA80A01F205X'
const CF_TRASPORTATORE = '01234567890'
const CF_INTERMEDIARIO = '09876543210'

function corpo(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    num_iscr_sito: SITO_DEST,
    xfir: Buffer.from('xfir-di-prova').toString('base64'),
    ...extra,
  }
}

async function semina(app: any, over: Record<string, unknown> = {}): Promise<void> {
  const r = await app.inject({
    method: 'POST',
    url: '/__controllo/formulario',
    payload: {
      numero_fir: NUMERO_FIR,
      stato: 'Accettato',
      produttore: CF_PRODUTTORE,
      soggetti_cf: {
        produttore: CF_PRODUTTORE,
        trasportatori: [CF_TRASPORTATORE],
        intermediari: [CF_INTERMEDIARIO],
      },
      ...over,
    },
  })
  expect(r.statusCode).toBe(200)
}

async function carica(app: any, extra: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: `/formulari/v1.0/copia-digitale/caricamento/${NUMERO_FIR}`,
    headers: await intestazioni(),
    payload: corpo(extra),
  })
}

async function elenco(app: any, cf: string, query = '') {
  const r = await app.inject({
    method: 'GET',
    url: `/formulari/v1.0/copia-digitale/conferma/${cf}${query}`,
    headers: await intestazioni(),
  })
  expect(r.statusCode).toBe(200)
  return r.json() as any[]
}

async function conferma(app: any, id: string, ruolo: string, extra = '') {
  return app.inject({
    method: 'PUT',
    url: `/formulari/v1.0/copia-digitale/conferma/OP0000AAA000000-AA0000/${id}?ruolo=${ruolo}${extra}`,
    headers: await intestazioni(),
  })
}

/** Quarta copia digitale (FIR in viaggio P10): precondizioni del caricamento, soggetti e conferme per ruolo. */
describe('Copia FIR digitale — quarta copia (P10)', () => {
  describe('precondizioni del caricamento (formulari.yaml r. 3731)', () => {
    it('formulario non Accettato/RespintoAccettatoParzialmente: 400 problem+json', async () => {
      const app = creaApp()
      await semina(app, { stato: 'InserimentoAccettazione' })
      const r = await carica(app)
      expect(r.statusCode).toBe(400)
      expect(r.headers['content-type']).toContain('application/problem+json')
      await app.close()
    })

    it('RespintoAccettatoParzialmente e Accettato sono ammessi', async () => {
      const app = creaApp()
      await semina(app, { stato: 'RespintoAccettatoParzialmente' })
      expect((await carica(app)).statusCode).toBe(202)
      await app.close()
    })

    it('stesso xFIR caricato due volte per la stessa unita locale: 400; xFIR diverso: ammesso', async () => {
      const app = creaApp()
      await semina(app)
      expect((await carica(app)).statusCode).toBe(202)
      const doppia = await carica(app)
      expect(doppia.statusCode).toBe(400)
      expect(doppia.headers['content-type']).toContain('application/problem+json')
      const altro = await carica(app, { xfir: Buffer.from('altro-xfir').toString('base64') })
      expect(altro.statusCode).toBe(202)
      await app.close()
    })

    it('senza un formulario seminato il caricamento resta permissivo (divergenza dichiarata)', async () => {
      const app = creaApp()
      expect((await carica(app)).statusCode).toBe(202)
      await app.close()
    })
  })

  describe('la copia viene resa disponibile a produttore, trasportatori e intermediari', () => {
    it('ogni soggetto la vede con il proprio ruolo e il ruolo filtra l elenco', async () => {
      const app = creaApp()
      await semina(app)
      const { transazione_id: id } = (await carica(app)).json()

      const perTrasp = await elenco(app, CF_TRASPORTATORE)
      expect(perTrasp).toHaveLength(1)
      expect(perTrasp[0].identificativo).toBe(id)
      expect(perTrasp[0].trasportatori[0]).toMatchObject({
        identificativo: CF_TRASPORTATORE,
        data_conferma: null,
      })
      expect(perTrasp[0].produttore.identificativo).toBe(CF_PRODUTTORE)

      expect(await elenco(app, CF_INTERMEDIARIO)).toHaveLength(1)
      expect(await elenco(app, CF_TRASPORTATORE, '?ruolo=Trasportatore')).toHaveLength(1)
      expect(await elenco(app, CF_TRASPORTATORE, '?ruolo=Produttore')).toHaveLength(0)
      expect(await elenco(app, '99999999999')).toHaveLength(0)
      await app.close()
    })

    it('conferma di un ruolo: solo quel ruolo risulta confermato, gli altri restano da confermare', async () => {
      const app = creaApp()
      await semina(app)
      const { transazione_id: id } = (await carica(app)).json()

      expect((await conferma(app, id, 'Trasportatore')).statusCode).toBe(204)
      expect(await elenco(app, CF_TRASPORTATORE, '?confermate=false')).toHaveLength(0)
      const confermate = await elenco(app, CF_TRASPORTATORE, '?confermate=true')
      expect(confermate).toHaveLength(1)
      expect(confermate[0].trasportatori[0].data_conferma).not.toBeNull()
      // Il produttore non ha ancora dato la presa visione.
      const perProd = await elenco(app, CF_PRODUTTORE, '?confermate=false')
      expect(perProd).toHaveLength(1)
      expect(perProd[0].produttore.data_conferma).toBeNull()
      await app.close()
    })

    it('un soggetto con due ruoli resta da confermare finche non li conferma entrambi; respingi annulla', async () => {
      const app = creaApp()
      await semina(app, {
        soggetti_cf: {
          produttore: CF_TRASPORTATORE,
          trasportatori: [CF_TRASPORTATORE],
          intermediari: [],
        },
      })
      const { transazione_id: id } = (await carica(app)).json()

      await conferma(app, id, 'Produttore')
      expect(await elenco(app, CF_TRASPORTATORE, '?confermate=false')).toHaveLength(1)
      await conferma(app, id, 'Trasportatore')
      expect(await elenco(app, CF_TRASPORTATORE, '?confermate=false')).toHaveLength(0)
      await conferma(app, id, 'Trasportatore', '&respingi=true')
      expect(await elenco(app, CF_TRASPORTATORE, '?confermate=false')).toHaveLength(1)
      await app.close()
    })

    it('il formulario creato con un nuovo FIR porta i soggetti di dati_partenza', () => {
      const archivio = new Archivio()
      const id = archivio.creaTransazione({
        dati_partenza: {
          produttore: { codice_fiscale: CF_PRODUTTORE, denominazione: 'P' },
          destinatario: { codice_fiscale: '55555555555' },
          trasportatori: [{ codice_fiscale: CF_TRASPORTATORE }, { codice_fiscale: '77777777777' }],
          intermediari: [{ codice_fiscale: CF_INTERMEDIARIO }],
        },
      })
      archivio.completaTransazione(id, {
        esito: { numero_fir: NUMERO_FIR },
        tipo: 'Creazione',
        validazione: [],
        errore: false,
      } as any)
      expect(archivio.leggiFormulario(NUMERO_FIR)?.soggetti_cf).toEqual({
        produttore: CF_PRODUTTORE,
        // Il destinatario si registra (P12: dati estratti per la trasmissione) ma NON riceve la copia: la restituisce.
        destinatario: '55555555555',
        trasportatori: [CF_TRASPORTATORE, '77777777777'],
        intermediari: [CF_INTERMEDIARIO],
      })
    })
  })

  it('elenco per soggetto con un identificativo che non e un codice fiscale: 400', async () => {
    const app = creaApp()
    const r = await app.inject({
      method: 'GET',
      url: '/formulari/v1.0/copia-digitale/conferma/IT123',
      headers: await intestazioni(),
    })
    expect(r.statusCode).toBe(400)
    expect(r.headers['content-type']).toContain('application/problem+json')
    await app.close()
  })

  describe('canale di controllo', () => {
    it('completamento automatico: l esito porta l identificativo della copia', async () => {
      const app = creaApp()
      await semina(app)
      await app.inject({
        method: 'POST',
        url: '/__controllo/copie/completamento-automatico',
        payload: { attivo: true },
      })
      const { transazione_id: id } = (await carica(app)).json()
      const stato = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/${id}/status`,
        headers: await intestazioni(),
      })
      expect(stato.statusCode).toBe(303)
      const esito = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/${id}/result`,
        headers: await intestazioni(),
      })
      expect(esito.statusCode).toBe(200)
      expect(esito.json()).toMatchObject({ errore: false, esito: { identificativo: id } })
      await app.close()
    })

    it('di default la transazione resta in elaborazione (invariato)', async () => {
      const app = creaApp()
      await semina(app)
      const { transazione_id: id } = (await carica(app)).json()
      const stato = await app.inject({
        method: 'GET',
        url: `/formulari/v1.0/${id}/status`,
        headers: await intestazioni(),
      })
      expect(stato.statusCode).toBe(200)
      await app.close()
    })

    it('azzera le copie e il flag', async () => {
      const app = creaApp()
      await semina(app)
      await carica(app)
      await app.inject({ method: 'POST', url: '/__controllo/copie/azzera' })
      expect(await elenco(app, CF_PRODUTTORE)).toHaveLength(0)
      expect((await carica(app)).statusCode).toBe(202) // lo stesso xFIR non e' piu' «gia caricato»
      await app.close()
    })
  })
})

describe('copia digitale caricata da un altro soggetto (canale di controllo, solo e2e)', () => {
  const SITO_ALTRUI = 'OP9999ZZZ999999-ZZ9999'

  it('semina una copia leggibile dal produttore, ancora da confermare, e poi confermabile', async () => {
    const app = creaApp()
    const seme = await app.inject({
      method: 'POST',
      url: '/__controllo/copie/digitale',
      payload: {
        numero_fir: NUMERO_FIR,
        produttore_cf: CF_PRODUTTORE,
        trasportatori_cf: [CF_TRASPORTATORE],
      },
    })
    expect(seme.statusCode).toBe(201)
    const id = seme.json().identificativo
    expect(typeof id).toBe('string')

    const elenco = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/copia-digitale/conferma/${CF_PRODUTTORE}?confermate=false`,
      headers: await intestazioni(),
    })
    expect(elenco.statusCode).toBe(200)
    expect(elenco.json()).toHaveLength(1)
    expect(elenco.json()[0]).toMatchObject({ identificativo: id, numero_fir: NUMERO_FIR })
    expect(elenco.json()[0].produttore.data_conferma).toBeNull()

    const conferma = await app.inject({
      method: 'PUT',
      url: `/formulari/v1.0/copia-digitale/conferma/${SITO_ALTRUI}/${id}?ruolo=Produttore`,
      headers: await intestazioni(),
    })
    expect(conferma.statusCode).toBeLessThan(300)
    const dopo = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/copia-digitale/conferma/${CF_PRODUTTORE}/${id}`,
      headers: await intestazioni(),
    })
    expect(dopo.json().produttore.data_conferma).not.toBeNull()
    await app.close()
  })

  it('senza numero_fir o produttore_cf risponde 400 e non semina nulla', async () => {
    const app = creaApp()
    const r = await app.inject({
      method: 'POST',
      url: '/__controllo/copie/digitale',
      payload: { numero_fir: NUMERO_FIR },
    })
    expect(r.statusCode).toBe(400)
    await app.close()
  })

  it('azzera cancella anche le copie digitali seminate', async () => {
    const app = creaApp()
    await app.inject({
      method: 'POST',
      url: '/__controllo/copie/digitale',
      payload: { numero_fir: NUMERO_FIR, produttore_cf: CF_PRODUTTORE },
    })
    await app.inject({ method: 'POST', url: '/__controllo/copie/azzera' })
    const elenco = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/copia-digitale/conferma/${CF_PRODUTTORE}`,
      headers: await intestazioni(),
    })
    expect(elenco.json()).toEqual([])
    await app.close()
  })
})
