import { Archivio } from '../src/stato/archivio'
import { creaApp } from '../src/app'
import { intestazioniAutenticate } from './aiuti/token'

/**
 * «Autorizzazione automatica»: l'utente che conferma sul telefono, simulato dalla CI e2e. Spenta di default:
 * senza, una spec non distinguerebbe «confermato» da «non ancora confermato» (e il test dell'attesa, T9,
 * non avrebbe nulla da attendere).
 */
const DIGEST = Buffer.from('digest-di-prova').toString('base64')

const corpoAuthorize = {
  credentials_id: 'CRED00001',
  num_signatures: 1,
  hashes: [DIGEST],
  hash_algo: '2.16.840.1.101.3.4.2.1',
  description: 'Firma del formulario',
  auth_data: null,
  client_data: null,
}

async function richiedi(app: ReturnType<typeof creaApp>) {
  const r = await app.inject({
    method: 'POST',
    url: '/ca-rentri/v1.0/credentials/authorize',
    headers: await intestazioniAutenticate(),
    payload: corpoAuthorize as never,
  })
  return r.json().handle as string
}

async function controlla(app: ReturnType<typeof creaApp>, handle: string) {
  return app.inject({
    method: 'GET',
    url: `/ca-rentri/v1.0/credentials/authorize-check/${handle}`,
    headers: await intestazioniAutenticate(),
  })
}

describe('Autorizzazione automatica (solo CI e2e)', () => {
  afterEach(() => {
    delete process.env.RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA
  })

  it('di default la sessione resta in attesa: decide il test', async () => {
    expect(new Archivio().autorizzazioneAutomatica).toBe(false)
    const app = creaApp()
    const handle = await richiedi(app)
    expect((await controlla(app, handle)).statusCode).toBe(202)
    await app.close()
  })

  it('acceso da variabile d ambiente, la sessione nasce gia autorizzata (200 con sad)', async () => {
    process.env.RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA = '1'
    const app = creaApp()
    const handle = await richiedi(app)
    const r = await controlla(app, handle)
    expect(r.statusCode).toBe(200)
    expect(typeof r.json().sad).toBe('string')
    await app.close()
  })

  it('il canale di controllo lo accende e lo spegne senza riavviare la fake', async () => {
    const app = creaApp()
    const acceso = await app.inject({
      method: 'POST',
      url: '/__controllo/autorizzazione-automatica',
      payload: { attivo: true },
    })
    expect(acceso.json()).toEqual({ attivo: true })
    expect((await controlla(app, await richiedi(app))).statusCode).toBe(200)

    const spento = await app.inject({
      method: 'POST',
      url: '/__controllo/autorizzazione-automatica',
      payload: { attivo: false },
    })
    expect(spento.json()).toEqual({ attivo: false })
    expect((await controlla(app, await richiedi(app))).statusCode).toBe(202)
    await app.close()
  })

  it('una sessione acceso-automatico resta rifiutabile dal canale di controllo', async () => {
    const app = creaApp()
    await app.inject({
      method: 'POST',
      url: '/__controllo/autorizzazione-automatica',
      payload: { attivo: true },
    })
    const handle = await richiedi(app)
    await app.inject({ method: 'POST', url: `/__controllo/ca-rentri/rifiuta/${handle}` })
    expect((await controlla(app, handle)).statusCode).toBe(403)
    await app.close()
  })
})
