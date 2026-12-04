import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { creaCertificatoDiTest } from './aiuti/certificati'
import { validaTrasmissioneDati } from '../src/dominio/trasmissione-dati'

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
const SITO = 'OP1234ABC000002-AB0002'
const SITO_ALTRO = 'OP9999XYZ000009-ZZ9999'
const PREFISSO = '/formulari/v1.0'

async function semina(app: any, over: Record<string, unknown> = {}): Promise<void> {
  const r = await app.inject({
    method: 'POST',
    url: '/__controllo/formulario',
    payload: {
      numero_fir: NUMERO_FIR,
      stato: 'Accettato',
      produttore: 'Produttore SRL',
      soggetti_cf: {
        produttore: 'RSSMRA80A01F205X',
        destinatario: '01234567890',
        trasportatori: ['09876543210'],
        intermediari: [],
      },
      codice_eer: '150110*',
      ...over,
    },
  })
  expect(r.statusCode).toBe(200)
}

async function xfirValido(app: any): Promise<string> {
  const r = await app.inject({
    method: 'GET',
    url: `${PREFISSO}/${NUMERO_FIR}/xfir`,
    headers: await intestazioni(),
  })
  expect(r.statusCode).toBe(200)
  return r.json().content as string
}

async function estrai(app: any, xfir: string, sito = SITO, numeroFir = NUMERO_FIR) {
  return app.inject({
    method: 'POST',
    url: `${PREFISSO}/trasmissioni/operatore/${sito}/${numeroFir}/estrai`,
    headers: await intestazioni(),
    payload: { xfir },
  })
}

async function esitoDi(app: any, transazioneId: string) {
  const stato = await app.inject({
    method: 'GET',
    url: `${PREFISSO}/${transazioneId}/status`,
    headers: await intestazioni(),
  })
  const risultato = await app.inject({
    method: 'GET',
    url: `${PREFISSO}/${transazioneId}/result`,
    headers: await intestazioni(),
  })
  return { stato, risultato }
}

/** Trasmissione dei dati dei FIR pericolosi (FIR in viaggio P12): estrazione dall'xFIR, invio, sostituzione. */
describe('Trasmissione dati FIR pericolosi (P12)', () => {
  describe('estrai su un formulario noto', () => {
    it("conclude subito: 303 sullo status e, nel risultato, i dati estratti che superano il validatore dell'invio", async () => {
      const app = creaApp()
      await semina(app)
      const r = await estrai(app, await xfirValido(app))
      expect(r.statusCode).toBe(202)
      const { stato, risultato } = await esitoDi(app, r.json().transazione_id)
      expect(stato.statusCode).toBe(303)
      expect(risultato.statusCode).toBe(200)
      const corpo = risultato.json()
      expect(corpo).toMatchObject({ errore: false, tipo: 'EstrazioneDatiXfir' })
      const formulario = corpo.esito.formulario
      expect(formulario.dati_partenza).toMatchObject({
        numero_fir: NUMERO_FIR,
        rifiuto: { codice_eer: '150110*', caratteristiche_pericolo: ['HP04'] },
        destinatario: { codice_fiscale: '01234567890' },
        produttore: { codice_fiscale: 'RSSMRA80A01F205X' },
      })
      expect(formulario.dati_partenza.trasportatori[0]).toMatchObject({
        codice_fiscale: '09876543210',
        tipo_trasporto: 'Terrestre',
      })
      expect(validaTrasmissioneDati(formulario)).toBeNull()
      await app.close()
    })

    it('xFIR non valido: esito con errore e messaggi di validazione, nessun dato estratto', async () => {
      const app = creaApp()
      await semina(app)
      const r = await estrai(app, Buffer.from('non-uno-zip').toString('base64'))
      expect(r.statusCode).toBe(202)
      const { risultato } = await esitoDi(app, r.json().transazione_id)
      const corpo = risultato.json()
      expect(corpo.errore).toBe(true)
      expect(corpo.validazione[0]).toMatchObject({ campo: 'xfir', tipo: 'Errore' })
      expect(corpo.esito.formulario).toBeNull()
      await app.close()
    })

    it('un formulario senza i soggetti dichiarati usa segnaposto validi, mai un corpo rifiutato dall’invio', async () => {
      const app = creaApp()
      await semina(app, { soggetti_cf: undefined, codice_eer: undefined })
      const { risultato } = await esitoDi(
        app,
        (await estrai(app, await xfirValido(app))).json().transazione_id
      )
      expect(validaTrasmissioneDati(risultato.json().esito.formulario)).toBeNull()
      await app.close()
    })
  })

  describe('trasmissioni ripetute: annulla e sostituisce (formulari.yaml r. 5302)', () => {
    async function trasmetti(app: any, sito: string, perConto?: string) {
      const dati = await estrai(app, await xfirValido(app), sito)
      const { risultato } = await esitoDi(app, dati.json().transazione_id)
      const url = `${PREFISSO}/trasmissioni/operatore/${sito}${perConto ? `?num_iscr_sito_produttore=${perConto}` : ''}`
      const invio = await app.inject({
        method: 'POST',
        url,
        headers: await intestazioni(),
        payload: risultato.json().esito.formulario,
      })
      expect(invio.statusCode).toBe(201)
      return invio.json().identificativo as string
    }

    async function statoDi(app: any, sito: string, id: string): Promise<string> {
      const r = await app.inject({
        method: 'GET',
        url: `${PREFISSO}/trasmissioni/operatore/${sito}/${id}`,
        headers: await intestazioni(),
      })
      return r.json().stato
    }

    it('la nuova trasmissione dello stesso FIR e della stessa unita locale annulla la precedente', async () => {
      const app = creaApp()
      await semina(app)
      const prima = await trasmetti(app, SITO)
      expect(await statoDi(app, SITO, prima)).toBe('Attivo')
      const seconda = await trasmetti(app, SITO)
      expect(await statoDi(app, SITO, prima)).toBe('Annullato')
      expect(await statoDi(app, SITO, seconda)).toBe('Attivo')
      await app.close()
    })

    it('un’altra unita locale non viene toccata', async () => {
      const app = creaApp()
      await semina(app)
      const dellAltro = await trasmetti(app, SITO_ALTRO)
      await trasmetti(app, SITO)
      expect(await statoDi(app, SITO_ALTRO, dellAltro)).toBe('Attivo')
      await app.close()
    })

    it('l’elenco filtra per stato: dopo la sostituzione una sola Attiva e una Annullata', async () => {
      const app = creaApp()
      await semina(app)
      await trasmetti(app, SITO)
      await trasmetti(app, SITO)
      const elenco = async (stato: string) =>
        (
          await app.inject({
            method: 'GET',
            url: `${PREFISSO}/trasmissioni/operatore/${SITO}?stato=${stato}`,
            headers: await intestazioni(),
          })
        ).json() as unknown[]
      expect(await elenco('Attivo')).toHaveLength(1)
      expect(await elenco('Annullato')).toHaveLength(1)
      await app.close()
    })

    it('per conto del produttore: la trasmissione compare con il sito del produttore', async () => {
      const app = creaApp()
      await semina(app)
      const id = await trasmetti(app, SITO, SITO_ALTRO)
      const dettaglio = await app.inject({
        method: 'GET',
        url: `${PREFISSO}/trasmissioni/operatore/${SITO}/${id}`,
        headers: await intestazioni(),
      })
      expect(dettaglio.json().sito_trasportatore_per_conto_produttore.num_iscr_sito).toBe(
        SITO_ALTRO
      )
      await app.close()
    })
  })
})
