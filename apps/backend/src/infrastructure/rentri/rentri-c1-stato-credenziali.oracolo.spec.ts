import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

// Codici fiscali SINTETICI: mai dati di persone reali.
const CF_ROSSI = 'RSSMRA80A01H501U'

/**
 * C1 (T2) contro la fake RENTRI, in-process: `GET /ca-rentri/v1.0/credentials/{id}/status`
 * (ca-rentri.yaml:754) mappato in esiti tipizzati, e `user_name` mai nei log.
 */
describe('C1 — stato delle credenziali di firma contro la fake RENTRI (in-process)', () => {
  let app: any
  let logger: any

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

  const registra = (corpo: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/__controllo/ca-rentri/credenziali', payload: corpo })

  function creaClient(): RENTRIApiClient {
    const cert = creaCertificatoDiTest('operatore-test-p1')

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
    }

    // Ogni azienda del test ha un certificato proprio (uguale a quello di prova): la
    // credenziale env e' legata a una sola azienda (RENTRI_ENV_TENANT_ID).
    const credentialService = {
      getForTenant: jest.fn().mockResolvedValue({
        clientId: config.clientId,
        certificatePem: config.certificatePem,
        privateKeyPem: config.privateKeyPem,
        algorithm: config.algorithm,
        environment: 'demo',
      }),
    }
    logger = creaLogger()
    const auth = new RentriAuthService(
      new RentriCredentialResolver(credentialService as any, config),
      config,
      logger
    )
    const signature = { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) }
    const metrics: any = {
      rentriApiRequestDuration: { observe: jest.fn() },
      rentriApiErrors: { inc: jest.fn() },
      rentriTenantLocked: { set: jest.fn() },
    }

    const httpService: any = {
      post: (
        url: string,
        body: unknown,
        opts: { headers: Record<string, string>; validateStatus?: (status: number) => boolean }
      ) =>
        new Observable<AxiosResponse>(subscriber => {
          const parsedUrl = new URL(url)
          app
            .inject({
              method: 'POST',
              url: `${parsedUrl.pathname}${parsedUrl.search}`,
              headers: opts.headers,
              payload: body as any,
            })
            .then((risposta: any) => emetti(subscriber, risposta, opts))
            .catch((errore: unknown) => subscriber.error(errore))
        }),
      get: (url: string, opts: { headers: Record<string, string>; validateStatus?: any }) =>
        new Observable<AxiosResponse>(subscriber => {
          const parsedUrl = new URL(url)
          app
            .inject({
              method: 'GET',
              url: `${parsedUrl.pathname}${parsedUrl.search}`,
              headers: opts.headers,
            })
            .then((risposta: any) => emetti(subscriber, risposta, opts))
            .catch((errore: unknown) => subscriber.error(errore))
        }),
    }

    return new RENTRIApiClient(httpService, logger, metrics, config, auth, signature as any)
  }

  /** Stessa fedeltà axios di `rentri-firma-operazione.oracolo.spec.ts`: v. lì per il perché. */
  function emetti(
    subscriber: {
      next: (r: AxiosResponse) => void
      error: (e: unknown) => void
      complete: () => void
    },
    risposta: any,
    opts?: { validateStatus?: (status: number) => boolean }
  ): void {
    const risposaAdattata: AxiosResponse = {
      data: risposta.payload ? risposta.json() : undefined,
      status: risposta.statusCode,
      statusText: '',
      headers: risposta.headers as Record<string, string>,
      config: {} as any,
    }

    const accettabile = opts?.validateStatus
      ? opts.validateStatus(risposaAdattata.status)
      : risposaAdattata.status < 400

    if (!accettabile) {
      const errore: any = new Error(`Richiesta fallita con status ${risposaAdattata.status}`)
      errore.response = risposaAdattata
      subscriber.error(errore)
      return
    }
    subscriber.next(risposaAdattata)
    subscriber.complete()
  }

  function creaLogger(): any {
    return {
      setContext: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
  }

  it('credenziale attiva: esito trovata con stato, siti e codice fiscale', async () => {
    await registra({
      credentials_id: 'PERS00001',
      user_name: CF_ROSSI,
      nome_cognome: 'Mario Rossi',
      siti: [{ num_iscr_sito: 'NUM-1' }, { num_iscr_sito: 'NUM-2' }],
    })

    const esito = await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'PERS00001')

    expect(esito).toEqual({
      esito: 'TROVATA',
      userName: CF_ROSSI,
      stato: 'Attivo',
      siti: 2,
      abbinataSoloSoggetto: false,
    })
  })

  it('credenziale abbinata solo al soggetto: user_name nullo e flag vero', async () => {
    await registra({
      credentials_id: 'PERS00002',
      user_name: null,
      is_abbinato_solo_soggetto: true,
    })

    const esito = await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'PERS00002')

    expect(esito).toMatchObject({ esito: 'TROVATA', userName: null, abbinataSoloSoggetto: true })
  })

  it('credenziale Revocata: stato riportato, non un errore', async () => {
    await registra({ credentials_id: 'PERS00003', user_name: CF_ROSSI, stato: 'Revocato' })

    const esito = await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'PERS00003')

    expect(esito).toMatchObject({ esito: 'TROVATA', stato: 'Revocato' })
  })

  it('credenziale sconosciuta: NON_TROVATA (404)', async () => {
    expect(await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'NONESISTE')).toEqual({
      esito: 'NON_TROVATA',
    })
  })

  it("credentials_id di lunghezza errata: NON_VALIDA (400), senza chiamare l'ente", async () => {
    expect(await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'CORTO')).toEqual({
      esito: 'NON_VALIDA',
    })
  })

  it("JWT rifiutato dall'ente: NON_CONSENTITA (403)", async () => {
    const client = creaClient()
    // un percorso che la fake non conosce nel suo prefisso non basta: si forza un 403 con un token alterato
    jest
      .spyOn(client as any, 'buildAuthHeaders')
      .mockResolvedValue({ authorization: 'Bearer non-valido' })

    expect(await client.leggiStatoCredenzialiFirma('tenant-1', 'PERS00004')).toEqual({
      esito: 'NON_CONSENTITA',
    })
  })

  it('il codice fiscale (user_name) non finisce mai nei log', async () => {
    await registra({
      credentials_id: 'PERS00005',
      user_name: CF_ROSSI,
      nome_cognome: 'Mario Rossi',
    })

    await creaClient().leggiStatoCredenzialiFirma('tenant-1', 'PERS00005')

    const tutto = JSON.stringify(
      ['debug', 'info', 'warn', 'error'].flatMap(livello => logger[livello].mock.calls)
    )
    expect(tutto).not.toContain(CF_ROSSI)
    expect(tutto).not.toContain('Mario Rossi')
  })
})
