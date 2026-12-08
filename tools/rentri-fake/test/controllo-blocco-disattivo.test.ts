import { randomUUID } from 'crypto'
import { importPKCS8, SignJWT } from 'jose'
import { creaApp } from '../src/app'
import { creaCertificatoDiTest } from './aiuti/certificati'

/**
 * Canale di controllo `POST /__controllo/vidimazione/blocco` con `disattivo` e `descrizione`: serve alla CI e2e per
 * avere un blocco disattivato (la pagina dei blocchi li mostra attenuati) accanto a uno attivo.
 */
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
const IDENTIFICATIVO = '12345678903'

describe('Canale di controllo: blocco disattivato', () => {
  it('un blocco registrato come disattivo compare solo con ancheDisattivi, con la descrizione', async () => {
    const app = creaApp()
    for (const [codice, disattivo] of [
      ['ATTIVO001', false],
      ['SPENTO001', true],
    ] as const) {
      const r = await app.inject({
        method: 'POST',
        url: '/__controllo/vidimazione/blocco',
        payload: {
          codice_blocco: codice,
          identificativo_soggetto: IDENTIFICATIVO,
          descrizione: `Blocco ${codice}`,
          disattivo,
        },
      })
      expect(r.statusCode).toBe(200)
    }

    const soloAttivi = await app.inject({
      method: 'GET',
      url: `${PREFISSO}/?identificativo=${IDENTIFICATIVO}`,
      headers: await intestazioni(),
    })
    expect(soloAttivi.json().map((b: { codice_blocco: string }) => b.codice_blocco)).toEqual([
      'ATTIVO001',
    ])

    const tutti = await app.inject({
      method: 'GET',
      url: `${PREFISSO}/?identificativo=${IDENTIFICATIVO}&anche_disattivi=true`,
      headers: await intestazioni(),
    })
    const elenco = tutti.json() as Array<{
      codice_blocco: string
      disattivo: boolean
      descrizione?: string
    }>
    expect(elenco.map(b => b.codice_blocco).sort()).toEqual(['ATTIVO001', 'SPENTO001'])
    expect(elenco.find(b => b.codice_blocco === 'SPENTO001')).toMatchObject({
      disattivo: true,
      descrizione: 'Blocco SPENTO001',
    })
    await app.close()
  })
})
