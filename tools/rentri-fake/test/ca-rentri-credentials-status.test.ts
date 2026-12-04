import { readFileSync } from 'fs'
import { join } from 'path'
import { load } from 'js-yaml'
import forge from 'node-forge'
import { creaApp } from '../src/app'
import { creaValidatoreContratto } from '../src/dominio/validatore-contratto'
import { tokenValido } from './aiuti/token'

const schemi = (
  load(
    readFileSync(
      join(__dirname, '..', '..', '..', 'docs', 'contracts', 'rentri', 'ca-rentri.yaml'),
      'utf8'
    )
  ) as { components: { schemas: Record<string, Record<string, unknown>> } }
).components.schemas

/** Guardia sulla RISPOSTA: `CredentialsStatusResponse` ha `additionalProperties: false`. */
const rispettaStatusResponse = creaValidatoreContratto(schemi.CredentialsStatusResponse, schemi)

// Codici fiscali SINTETICI: mai dati di persone reali.
const CF_ROSSI = 'RSSMRA80A01H501U'

async function intest() {
  return { authorization: `Bearer ${await tokenValido()}` }
}

async function registra(app: ReturnType<typeof creaApp>, corpo: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: '/__controllo/ca-rentri/credenziali', payload: corpo })
}

async function stato(app: ReturnType<typeof creaApp>, id: string, headers?: Record<string, string>) {
  return app.inject({
    method: 'GET',
    url: `/ca-rentri/v1.0/credentials/${id}/status`,
    headers: headers ?? (await intest()),
  })
}

describe('ca-rentri: credentials/{credentials_id}/status', () => {
  it('credenziale registrata: 200 con la forma di CredentialsStatusResponse', async () => {
    const app = creaApp()
    await registra(app, {
      credentials_id: 'PERS00001',
      user_name: CF_ROSSI,
      nome_cognome: 'Mario Rossi',
      siti: [{ num_iscr_sito: 'NUM-1', nome: 'Sede' }],
    })

    const risposta = await stato(app, 'PERS00001')

    expect(risposta.statusCode).toBe(200)
    const corpo = risposta.json()
    expect(rispettaStatusResponse(corpo)).toBeNull()
    expect(corpo).toMatchObject({
      identifier: 'PERS00001',
      user_name: CF_ROSSI,
      utente_nome_cognome: 'Mario Rossi',
      stato: 'Attivo',
      is_abbinato_solo_soggetto: false,
    })
    expect(corpo.siti).toHaveLength(1)
  })

  it('stato e abbinamento al solo soggetto sono pilotabili', async () => {
    const app = creaApp()
    await registra(app, {
      credentials_id: 'PERS00002',
      user_name: null,
      stato: 'Inattivo',
      is_abbinato_solo_soggetto: true,
    })

    const corpo = (await stato(app, 'PERS00002')).json()

    expect(rispettaStatusResponse(corpo)).toBeNull()
    expect(corpo.stato).toBe('Inattivo')
    expect(corpo.is_abbinato_solo_soggetto).toBe(true)
  })

  it('credentials_id non registrata: 404', async () => {
    const risposta = await stato(creaApp(), 'NONESISTE')
    expect(risposta.statusCode).toBe(404)
  })

  it('credentials_id di lunghezza diversa da 9: 400', async () => {
    const risposta = await stato(creaApp(), 'CORTO')
    expect(risposta.statusCode).toBe(400)
  })

  it('senza JWT valido: 403, mai 401', async () => {
    const app = creaApp()
    await registra(app, { credentials_id: 'PERS00003', user_name: CF_ROSSI })

    const risposta = await stato(app, 'PERS00003', { authorization: 'Bearer non-valido' })

    expect(risposta.statusCode).toBe(403)
  })

  it('la registrazione rifiuta un credentials_id che non e di 9 caratteri', async () => {
    const risposta = await registra(creaApp(), { credentials_id: 'X', user_name: CF_ROSSI })
    expect(risposta.statusCode).toBe(400)
  })

  it('azzera toglie le credenziali registrate', async () => {
    const app = creaApp()
    await registra(app, { credentials_id: 'PERS00004', user_name: CF_ROSSI })
    await app.inject({ method: 'POST', url: '/__controllo/azzera' })

    expect((await stato(app, 'PERS00004')).statusCode).toBe(404)
  })
})

describe('ca-rentri: la credenziale personale ha materiale proprio', () => {
  async function certificatoDi(app: ReturnType<typeof creaApp>, id: string): Promise<string> {
    const r = await app.inject({
      method: 'GET',
      url: `/ca-rentri/v1.0/credentials/info?credentials_id=${id}&cert_info=true&certificates=Single`,
      headers: await intest(),
    })
    return r.json().cert.certificates[0]
  }

  it('credentials/info serve un certificato distinto da quello unico, con CN e serialNumber', async () => {
    const app = creaApp()
    const unico = await certificatoDi(app, 'AZIENDA01')
    await registra(app, {
      credentials_id: 'PERS00005',
      user_name: CF_ROSSI,
      nome_cognome: 'Mario Rossi',
    })

    const personale = await certificatoDi(app, 'PERS00005')

    expect(personale).not.toBe(unico)
    const cert = forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(personale)))
    expect(cert.subject.getField('CN').value).toBe('Mario Rossi')
    expect(cert.subject.getField({ type: '2.5.4.5' }).value).toBe(`TINIT-${CF_ROSSI}`)
  })

  it('senza registrazione resta il materiale unico di sempre', async () => {
    const app = creaApp()
    expect(await certificatoDi(app, 'AZIENDA01')).toBe(await certificatoDi(app, 'AZIENDA02'))
  })

  it('il canale di controllo elenca le sessioni con handle e credenziale, per poterle confermare', async () => {
    const app = creaApp()
    await registra(app, { credentials_id: 'PERS00009', user_name: CF_ROSSI })
    const hash = Buffer.from('c'.repeat(32)).toString('base64')
    const { handle } = await cicloFirma(app, 'PERS00009', hash)

    const r = (await app.inject({ method: 'GET', url: '/__controllo/ca-rentri/sessioni' })).json()

    expect(r.sessioni).toEqual([{ handle, credentials_id: 'PERS00009', stato: 'IN_ATTESA' }])
  })

  async function cicloFirma(app: ReturnType<typeof creaApp>, id: string, hash: string) {
    const h = await intest()
    const auth = await app.inject({
      method: 'POST',
      url: '/ca-rentri/v1.0/credentials/authorize',
      headers: h,
      payload: { credentials_id: id, num_signatures: 1, hashes: [hash], hash_algo: '2.16.840.1.101.3.4.2.1', description: 'prova' },
    })
    const handle = auth.json().handle as string
    return { auth, handle }
  }

  it('authorize su credenziale Inattiva o Revocata: 400 «credenziali non attive»', async () => {
    const app = creaApp()
    for (const [id, st] of [['PERS00006', 'Inattivo'], ['PERS00007', 'Revocato']]) {
      await registra(app, { credentials_id: id, user_name: CF_ROSSI, stato: st })
      const { auth } = await cicloFirma(app, id, Buffer.from('a'.repeat(32)).toString('base64'))
      expect(auth.statusCode).toBe(400)
      expect(JSON.stringify(auth.json())).toContain('credenziali non attive')
    }
  })

  it('ogni sign-hash registra il credentials_id e il materiale e quello della credenziale', async () => {
    const app = creaApp()
    await registra(app, { credentials_id: 'PERS00008', user_name: CF_ROSSI, nome_cognome: 'Mario Rossi' })
    const hash = Buffer.from('b'.repeat(32)).toString('base64')
    const { handle } = await cicloFirma(app, 'PERS00008', hash)
    await app.inject({ method: 'POST', url: `/__controllo/ca-rentri/autorizza/${handle}` })
    const check = await app.inject({
      method: 'GET',
      url: `/ca-rentri/v1.0/credentials/authorize-check/${handle}`,
      headers: await intest(),
    })
    const sign = await app.inject({
      method: 'POST',
      url: '/ca-rentri/v1.0/signatures/sign-hash',
      headers: await intest(),
      payload: { credentials_id: 'PERS00008', sad: check.json().sad, hashes: [hash], sign_algo: '1.2.840.10045.4.3.2' },
    })

    expect(sign.statusCode).toBe(200)
    const firme = (await app.inject({ method: 'GET', url: '/__controllo/ca-rentri/firme' })).json()
    expect(firme.firme).toEqual([expect.objectContaining({ credentials_id: 'PERS00008' })])

    // la firma si verifica con la chiave del certificato PERSONALE
    const info = await app.inject({
      method: 'GET',
      url: '/ca-rentri/v1.0/credentials/info?credentials_id=PERS00008&cert_info=true',
      headers: await intest(),
    })
    const cert = forge.pki.certificateFromAsn1(
      forge.asn1.fromDer(forge.util.decode64(info.json().cert.certificates[0]))
    )
    const md = forge.md.sha256.create()
    md.update(forge.util.decode64(hash))
    const ok = (cert.publicKey as forge.pki.rsa.PublicKey).verify(
      md.digest().getBytes(),
      forge.util.decode64(sign.json().signatures[0])
    )
    expect(ok).toBe(true)
  })
})
