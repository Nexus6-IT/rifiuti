import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RentriStatusClient, esitoSonda, type EsitoStatus } from './rentri-status.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { SERVIZI_RENTRI } from '../../domain/rentri/continuita/codici'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

const TENANT_ENV = 'azienda-pilota'

/**
 * `GET /<servizio>/v1.0/status` contro la fake RENTRI (K1), in-process: tutti i servizi richiedono il
 * Bearer; senza credenziale d'ambiente la sonda non parte; 401/403 non e' un guasto dell'ente.
 */
describe('Sonda /status contro la fake RENTRI (in-process)', () => {
  let app: any

  beforeAll(async () => {
    app = creaApp()
    await app.ready()
  })
  afterAll(async () => {
    await app.close()
  })
  afterEach(async () => {
    await app.inject({ method: 'POST', url: '/__controllo/azzera' })
  })

  function emetti(
    subscriber: {
      next: (r: AxiosResponse) => void
      error: (e: unknown) => void
      complete: () => void
    },
    risposta: any,
    opts?: { validateStatus?: (status: number) => boolean }
  ): void {
    const adattata: AxiosResponse = {
      data: risposta.payload ? risposta.json() : undefined,
      status: risposta.statusCode,
      statusText: '',
      headers: risposta.headers as Record<string, string>,
      config: {} as any,
    }
    const accettabile = opts?.validateStatus
      ? opts.validateStatus(adattata.status)
      : adattata.status < 400
    if (!accettabile) {
      const errore: any = new Error(`Richiesta fallita con status ${adattata.status}`)
      errore.response = adattata
      subscriber.error(errore)
      return
    }
    subscriber.next(adattata)
    subscriber.complete()
  }

  function creaClient(conCredenziale: boolean): RentriStatusClient {
    const cert = creaCertificatoDiTest('operatore-test-sonda')
    const config: RentriConfig = {
      baseUrl: 'https://demoapi.rentri.gov.it',
      clientId: 'operatore-test',
      audience: 'rentrigov.demo.api',
      signatureAudience: 'https://demoapi.rentri.gov.it',
      certificatePem: `-----BEGIN CERTIFICATE-----\n${cert.certificatoBase64Der}\n-----END CERTIFICATE-----`,
      privateKeyPem: cert.chiavePrivataPem,
      algorithm: 'RS256',
      jwtTtlSeconds: 300,
      credentialEncKey: 'test-enc-key',
      envTenantId: conCredenziale ? TENANT_ENV : undefined,
    }
    const credentialService = { getForTenant: jest.fn().mockResolvedValue(null) }
    const auth = new RentriAuthService(
      new RentriCredentialResolver(credentialService as any, config),
      config,
      { setContext: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } as any
    )
    const http: any = {
      get: (url: string, opts: { headers: Record<string, string>; validateStatus?: any }) =>
        new Observable<AxiosResponse>(subscriber => {
          const u = new URL(url)
          app
            .inject({ method: 'GET', url: `${u.pathname}${u.search}`, headers: opts.headers })
            .then((r: any) => emetti(subscriber, r, opts))
            .catch((e: unknown) => subscriber.error(e))
        }),
    }
    return new RentriStatusClient(http, config, auth)
  }

  it.each(SERVIZI_RENTRI)('%s: Ok con la credenziale d ambiente', async servizio => {
    const esito = await creaClient(true).leggi(servizio)
    expect(esito).toMatchObject({ tipo: 'RISPOSTA', status: 200, stato: 'Ok' })
    expect(esitoSonda(esito, 5000)).toEqual(expect.objectContaining({ esito: 'OK' }))
  })

  it('senza credenziale d ambiente (RENTRI_ENV_TENANT_ID assente) non chiama l ente: NON_VALUTABILE', async () => {
    const esito = await creaClient(false).leggi('FORMULARI')
    expect(esito).toEqual({ tipo: 'NON_ESEGUITA', motivo: 'CREDENZIALE_ASSENTE' })
    expect(esitoSonda(esito, 5000).esito).toBe('NON_VALUTABILE')
  })

  it('guasto 503 su formulari -> FALLITA, gli altri servizi restano OK', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { stato: 503, volte: -1, servizio: '/formulari' },
    })
    const client = creaClient(true)
    expect(esitoSonda(await client.leggi('FORMULARI'), 5000).esito).toBe('FALLITA')
    expect(esitoSonda(await client.leggi('CA_RENTRI'), 5000).esito).toBe('OK')
  })

  it('guasto 403 (credenziale non valida per l ente) -> NON_VALUTABILE, mai FALLITA', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { stato: 403, volte: -1, servizio: '/formulari' },
    })
    const esito = await creaClient(true).leggi('FORMULARI')
    expect(esito).toMatchObject({ tipo: 'RISPOSTA', status: 403 })
    expect(esitoSonda(esito, 5000).esito).toBe('NON_VALUTABILE')
  })

  it('ritardo oltre la soglia -> LENTA', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { ritardo_ms: 120, volte: -1, servizio: '/codifiche' },
    })
    const esito = await creaClient(true).leggi('CODIFICHE')
    expect(esito).toMatchObject({ tipo: 'RISPOSTA', status: 200 })
    expect((esito as Extract<EsitoStatus, { tipo: 'RISPOSTA' }>).durataMs).toBeGreaterThanOrEqual(
      100
    )
    expect(esitoSonda(esito, 50).esito).toBe('LENTA')
    expect(esitoSonda(esito, 5000).esito).toBe('OK')
  })

  it('Warning -> LENTA con i testi; Planned -> OK con la manutenzione annunciata', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/stato-api',
      payload: { servizio: 'dati-registri', status: 'Warning', warnings: ['Rallentamenti'] },
    })
    await app.inject({
      method: 'POST',
      url: '/__controllo/stato-api',
      payload: {
        servizio: 'anagrafiche',
        status: 'Planned',
        planned_notices: ['Manutenzione sabato 20:00-22:00'],
      },
    })
    const client = creaClient(true)
    const warn = esitoSonda(await client.leggi('DATI_REGISTRI'), 5000)
    expect(warn).toMatchObject({ esito: 'LENTA', warnings: ['Rallentamenti'] })
    const plan = esitoSonda(await client.leggi('ANAGRAFICHE'), 5000)
    expect(plan).toMatchObject({ esito: 'OK', planned: ['Manutenzione sabato 20:00-22:00'] })
  })

  it('guasto di connessione: errore di rete -> FALLITA', async () => {
    const client = creaClient(true)
    // La fake distrugge il socket: con inject l'errore arriva come rifiuto senza `response`.
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { tipo: 'connessione', volte: -1, servizio: '/ca-rentri' },
    })
    const esito = await client.leggi('CA_RENTRI')
    expect(['ERRORE_RETE', 'RISPOSTA']).toContain(esito.tipo)
    if (esito.tipo === 'ERRORE_RETE') expect(esitoSonda(esito, 5000).esito).toBe('FALLITA')
  })
})
