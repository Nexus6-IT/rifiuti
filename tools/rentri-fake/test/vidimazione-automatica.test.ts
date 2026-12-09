import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { numeroFirValido } from '../src/dominio/numero-fir'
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

const PREFISSO = '/vidimazione-formulari/v1.0'
const BLOCCO = 'VDMBLK'

async function registraBlocco(app: ReturnType<typeof creaApp>): Promise<void> {
  const r = await app.inject({
    method: 'POST',
    url: '/__controllo/vidimazione/blocco',
    payload: { codice_blocco: BLOCCO, identificativo_soggetto: '12345678903' },
  })
  expect(r.statusCode).toBe(200)
}

describe('Vidimazione automatica (completamento automatico, solo e2e)', () => {
  it('di default la transazione resta in elaborazione: decide il test', async () => {
    const app = creaApp()
    await registraBlocco(app)
    const post = await app.inject({
      method: 'POST',
      url: `${PREFISSO}/${BLOCCO}`,
      headers: await intestazioni(),
    })
    const id = post.json().transazione_id
    const status = await app.inject({
      method: 'GET',
      url: `${PREFISSO}/${id}/status`,
      headers: await intestazioni(),
    })
    expect(status.statusCode).toBe(200)
    await app.close()
  })

  it('il canale di controllo lo accende e lo spegne', async () => {
    const app = creaApp()
    const acceso = await app.inject({
      method: 'POST',
      url: '/__controllo/vidimazione/completamento-automatico',
      payload: { attivo: true },
    })
    expect(acceso.json()).toEqual({ attivo: true })
    const spento = await app.inject({
      method: 'POST',
      url: '/__controllo/vidimazione/completamento-automatico',
      payload: { attivo: false },
    })
    expect(spento.json()).toEqual({ attivo: false })
    await app.close()
  })

  it('acceso, ogni vidimazione si conclude da sola con un numero FIR del formato del contratto', async () => {
    const app = creaApp()
    await registraBlocco(app)
    await app.inject({
      method: 'POST',
      url: '/__controllo/vidimazione/completamento-automatico',
      payload: { attivo: true },
    })
    const numeri: string[] = []
    for (let i = 0; i < 2; i++) {
      const post = await app.inject({
        method: 'POST',
        url: `${PREFISSO}/${BLOCCO}`,
        headers: await intestazioni(),
      })
      const id = post.json().transazione_id
      const status = await app.inject({
        method: 'GET',
        url: `${PREFISSO}/${id}/status`,
        headers: await intestazioni(),
      })
      expect(status.statusCode).toBe(303)
      const result = await app.inject({
        method: 'GET',
        url: `${PREFISSO}/${id}/result`,
        headers: await intestazioni(),
      })
      expect(result.json().errore).toBe(false)
      numeri.push(result.json().esito.numero_fir)
    }
    expect(new Set(numeri).size).toBe(2)
    for (const numero of numeri) {
      expect(numero.startsWith(BLOCCO)).toBe(true)
      expect(numeroFirValido(numero)).toBe(true)
    }
    await app.close()
  })

  it('accetta il POST senza corpo che il client del backend manda con il tipo form-urlencoded predefinito di axios', async () => {
    const app = creaApp()
    await registraBlocco(app)
    const post = await app.inject({
      method: 'POST',
      url: `${PREFISSO}/${BLOCCO}`,
      headers: {
        ...(await intestazioni()),
        'content-type': 'application/x-www-form-urlencoded',
      },
    })
    expect(post.statusCode).toBe(202)
    await app.close()
  })
})
