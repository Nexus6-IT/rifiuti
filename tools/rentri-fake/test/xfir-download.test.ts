import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { creaCertificatoDiTest } from './aiuti/certificati'
import { validaAsicE } from '../src/xfir/validatore-asice'
import JSZip from 'jszip'

jest.setTimeout(30000)

const NUMERO_FIR = 'TSTB12345XY'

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

// formulari.yaml righe 2625-2680, "Download xFIR": GET sincrono, DownloadableBaseResponse.
describe('GET /{numero_fir}/xfir (download xFIR della fake)', () => {
  async function semina(app: ReturnType<typeof creaApp>, stato: string) {
    await app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: { numero_fir: NUMERO_FIR, stato, produttore: 'Produttore SRL' },
    })
  }

  it('restituisce un container ASiC-E che passa il validatore della fake, con stato e numero nel documento', async () => {
    const app = creaApp()
    await semina(app, 'Accettato')
    const r = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/${NUMERO_FIR}/xfir`,
      headers: await intestazioni(),
    })
    expect(r.statusCode).toBe(200)
    const corpo = r.json()
    expect(corpo).toMatchObject({ nome_file: `xFIR-${NUMERO_FIR}.zip`, mime: 'application/zip' })
    const zip = Buffer.from(corpo.content, 'base64')
    expect((await validaAsicE(zip)).valido).toBe(true)
    const xml = await (await JSZip.loadAsync(zip)).file('formulario.xml')!.async('string')
    expect(xml).toContain(`numero_fir="${NUMERO_FIR}"`)
    expect(xml).toContain('stato="Accettato"')
    await app.close()
  })

  it('cambia con lo stato del formulario (l xFIR cambia a ogni firma) ed e identico a stato invariato', async () => {
    const app = creaApp()
    await semina(app, 'InserimentoAccettazione')
    // Un token nuovo a ogni richiesta: il JTI non si riusa (protezione dal replay).
    const leggi = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/formulari/v1.0/${NUMERO_FIR}/xfir`,
          headers: await intestazioni(),
        })
      ).json().content as string
    const a = await leggi()
    expect(await leggi()).toBe(a)
    await semina(app, 'Accettato')
    expect(await leggi()).not.toBe(a)
    await app.close()
  })

  it('identificativo_destinatario rende l xFIR parziale; oltre 20 caratteri: 400', async () => {
    const app = creaApp()
    await semina(app, 'Accettato')
    const r = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/${NUMERO_FIR}/xfir?identificativo_destinatario=01234567890`,
      headers: await intestazioni(),
    })
    expect(r.statusCode).toBe(200)
    const xml = await (await JSZip.loadAsync(Buffer.from(r.json().content, 'base64')))
      .file('formulario.xml')!
      .async('string')
    expect(xml).toContain('filtro_destinatario="01234567890"')
    const lungo = await app.inject({
      method: 'GET',
      url: `/formulari/v1.0/${NUMERO_FIR}/xfir?identificativo_destinatario=${'A'.repeat(21)}`,
      headers: await intestazioni(),
    })
    expect(lungo.statusCode).toBe(400)
    await app.close()
  })

  it('formulario inesistente: 404; numero FIR malformato: 400; senza token: 403', async () => {
    const app = creaApp()
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/formulari/v1.0/${NUMERO_FIR}/xfir`,
          headers: await intestazioni(),
        })
      ).statusCode
    ).toBe(404)
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/formulari/v1.0/xx/xfir',
          headers: await intestazioni(),
        })
      ).statusCode
    ).toBe(400)
    expect(
      (await app.inject({ method: 'GET', url: `/formulari/v1.0/${NUMERO_FIR}/xfir` })).statusCode
    ).toBe(403)
    await app.close()
  })
})
