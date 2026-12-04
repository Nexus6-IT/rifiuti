import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { GetAzioniDisponibiliUseCase } from '../../application/rentri/get-azioni-disponibili.use-case'
import { CompletaOperazioneConFirmaUseCase } from '../../application/rentri/completa-operazione-con-firma.use-case'
import { RollbackEResetFirRentriUseCase } from '../../application/rentri/rollback-e-reset-fir-rentri.use-case'
import { EventiFirRentriInMemoria } from '../../application/rentri/eventi-fir-rentri.in-memoria'
import { SessioniFirmaRentriInMemoria } from '../../application/rentri/sessioni-firma-rentri.in-memoria'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

/**
 * App campo C1 (T4) contro la fake RENTRI, in-process come le altre `*.oracolo.spec.ts`:
 * - persona con credenziale attiva: la fake vede firmare il SUO `credentials_id`, salvato sulla sessione;
 * - senza credenziale personale: firma l'azienda;
 * - ripresa da un'altra persona: vale la credenziale della SESSIONE, non quella di chi riprende;
 * - credenziale personale revocata presso l'ente: CREDENZIALE_PERSONA_NON_ATTIVA, mai ricaduta sull'azienda.
 */
describe('C1 (T4) — credenziale CA-RENTRI per persona nel ciclo di firma, contro la fake RENTRI (in-process)', () => {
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
    const logger = creaLogger()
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

  function seminaFormulario(payload: {
    numero_fir: string
    stato: string
    identificativo_soggetto: string
  }): Promise<unknown> {
    return app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: { produttore: 'Produttore di prova SRL', ...payload },
    })
  }

  class FIRRepositoryFake {
    private readonly memoria = new Map<string, FIR>()
    async findById(id: string): Promise<FIR | null> {
      return this.memoria.get(id) ?? null
    }
    async save(fir: FIR): Promise<void> {
      this.memoria.set(fir.id, fir)
    }
  }

  function creaFIRLegato(tenantId: string, numeroFir: string): FIR {
    const fir = FIR.create({
      produttoreId: 'produttore-oracolo-p1',
      trasportatoreId: 'trasportatore-oracolo-p1',
      destinatarioId: 'destinatario-oracolo-p1',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
    })
    fir.emetti('FIR-ORACOLO-P1-000001', {
      firmatario: 'Produttore di prova SRL',
      timestamp: new Date(),
      certificato: 'certificato-di-prova',
    })
    fir.markRENTRISynced(numeroFir)
    return fir
  }

  function creaRateLimiter() {
    const rilascia = jest.fn().mockResolvedValue(undefined)
    const acquisisci = jest.fn().mockResolvedValue({ rilascia })
    return { acquisisci, rilascia, servizio: { acquisisci } as any }
  }

  function creaServizi(
    firRepository: FIRRepositoryFake,
    client: RENTRIApiClient,
    cf: string,
    sessioni: SessioniFirmaRentriInMemoria,
    risolvi?: (tenantId: string, utenteId?: string | null) => Promise<any>
  ) {
    const prisma: any = {
      tenant: { findUnique: jest.fn().mockResolvedValue({ codiceFiscale: cf }) },
    }
    const getAzioni = new GetAzioniDisponibiliUseCase(
      prisma,
      firRepository as any,
      client,
      creaLogger()
    )
    const completa = new CompletaOperazioneConFirmaUseCase(
      firRepository as any,
      { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('P1CRED001') } as any,
      client,
      creaRateLimiter().servizio,
      sessioni,
      creaLogger(),
      risolvi ? ({ risolvi } as any) : undefined
    )
    const rollbackReset = new RollbackEResetFirRentriUseCase(
      firRepository as any,
      getAzioni,
      client,
      sessioni,
      creaLogger(),
      new EventiFirRentriInMemoria()
    )
    return { completa, rollbackReset }
  }

  /**
   * Completa ogni transazione NONBLOCK_PULL aperta: `/hash` (nessun contesto di dominio) con digest e
   * token; tutte le altre con esito vuoto, in errore se l'operazione e' in `inErrore`.
   */
  function avviaCompletatore(inErrore: string[] = []): { ferma: () => void } {
    let attivo = true
    const gestite = new Set<string>()
    const giro = async (): Promise<void> => {
      while (attivo) {
        const mappa: Map<string, any> = (app.archivio as any).transazioni
        for (const t of [...mappa.values()]) {
          if (t.stato !== 'in_elaborazione' || gestite.has(t.id)) continue
          gestite.add(t.id)
          const operazione = t.contestoOperazione?.operazione as string | undefined
          const errore = operazione !== undefined && inErrore.includes(operazione)
          await app.inject({
            method: 'POST',
            url: '/__controllo/completa-transazione',
            payload: {
              transazione_id: t.id,
              errore,
              validazione: errore ? [{ tipo: 'Errore', codice_messaggio: 'FIR-996' }] : [],
              esito:
                operazione === undefined
                  ? {
                      hash_algorithm: '2.16.840.1.101.3.4.2.1',
                      digest_to_sign: DIGEST,
                      token: TOKEN,
                      versione: 1,
                    }
                  : {},
            },
          })
        }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    void giro()
    return { ferma: () => (attivo = false) }
  }

  /** Simula la conferma dell'utente sul proprio dispositivo al primo 202 osservato (v. firma-operazione). */
  function agganciaConfermaAutomatica(client: RENTRIApiClient): void {
    let confermata = false
    const originale = client.verificaAutorizzazioneFirma.bind(client)
    jest
      .spyOn(client, 'verificaAutorizzazioneFirma')
      .mockImplementation(async (tenant: string, handle: string) => {
        const esito = await originale(tenant, handle)
        if (esito.stato === 'IN_ATTESA' && !confermata) {
          confermata = true
          await app.inject({
            method: 'POST',
            url: `/__controllo/ca-rentri/autorizza/${handle}`,
          })
        }
        return esito
      })
  }

  const DIGEST = Buffer.from('digest-oracolo-p1').toString('base64')
  const TOKEN = 'token-oracolo-p1'
  const CF = 'RSSMRA80A01H501U'

  async function preparaAnnullaInAttesa(numeroFir: string, tenantId: string) {
    await seminaFormulario({
      numero_fir: numeroFir,
      stato: 'InserimentoQuantita',
      identificativo_soggetto: CF,
    })
    const firRepository = new FIRRepositoryFake()
    const fir = creaFIRLegato(tenantId, numeroFir)
    await firRepository.save(fir)
    const client = creaClient()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const servizi = creaServizi(firRepository, client, CF, sessioni)
    // Porta il formulario in FirmaAnnullamento (dato inserito, non ancora firmato).
    const completatore = avviaCompletatore()
    try {
      const esito = await client.annullaFormulario(tenantId, numeroFir)
      expect(esito.errore).toBe(false)
    } finally {
      completatore.ferma()
    }
    return { fir, firRepository, client, sessioni, ...servizi }
  }

  const CF_PERSONA = 'VRDLGU85M10F205X'
  const registra = (corpo: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/__controllo/ca-rentri/credenziali', payload: corpo })
  const firmeDellaFake = async (): Promise<string[]> =>
    (
      (await app.inject({ method: 'GET', url: '/__controllo/ca-rentri/firme' })).json() as {
        firme: Array<{ credentials_id: string }>
      }
    ).firme.map(f => f.credentials_id)

  const scelte = {
    persona: async () => ({
      credentialsId: 'PERS00001',
      origine: 'PERSONA',
      credenzialePersonaId: 'cred-persona-1',
    }),
    azienda: async () => ({ credentialsId: 'P1CRED001', origine: 'AZIENDA' }),
  }

  async function preparaConRisolutore(
    numeroFir: string,
    tenantId: string,
    risolvi: (tenantId: string, utenteId?: string | null) => Promise<any>
  ) {
    await seminaFormulario({
      numero_fir: numeroFir,
      stato: 'InserimentoQuantita',
      identificativo_soggetto: CF,
    })
    const firRepository = new FIRRepositoryFake()
    const fir = creaFIRLegato(tenantId, numeroFir)
    await firRepository.save(fir)
    const client = creaClient()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const servizi = creaServizi(firRepository, client, CF, sessioni, risolvi)
    const completatore = avviaCompletatore()
    try {
      expect((await client.annullaFormulario(tenantId, numeroFir)).errore).toBe(false)
    } finally {
      completatore.ferma()
    }
    return { fir, client, sessioni, ...servizi }
  }

  it('persona con credenziale attiva: la fake vede firmare il suo credentials_id, salvato sulla sessione', async () => {
    const tenantId = 'tenant-oracolo-c1-1'
    await registra({
      credentials_id: 'PERS00001',
      user_name: CF_PERSONA,
      nome_cognome: 'Luigi Verdi',
    })
    const { fir, client, sessioni, completa } = await preparaConRisolutore(
      'BCDFGH00040ZH',
      tenantId,
      scelte.persona
    )
    agganciaConfermaAutomatica(client)
    const completatore = avviaCompletatore()
    try {
      const esito = await completa.execute({
        firId: fir.id,
        tenantId,
        tipoOperazione: 'ANNULLAMENTO',
        utenteId: 'utente-1',
        intervalloPollingMs: 5,
        attesaMassimaMs: 2000,
      })

      expect(esito).toEqual({
        esito: 'COMPLETATA',
        statoFormulario: 'Annullato',
        credenziale: { origine: 'PERSONA', credenzialePersonaId: 'cred-persona-1' },
      })
      expect(await firmeDellaFake()).toEqual(['PERS00001'])
      expect(sessioni.righe[0]).toMatchObject({
        credentialsId: 'PERS00001',
        credenzialePersonaId: 'cred-persona-1',
        stato: 'COMPLETATA',
      })
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it("senza credenziale personale firma l'azienda: la fake vede quella dell'azienda, esito invariato", async () => {
    const tenantId = 'tenant-oracolo-c1-2'
    const { fir, client, sessioni, completa } = await preparaConRisolutore(
      'BCDFGH00041ZB',
      tenantId,
      scelte.azienda
    )
    agganciaConfermaAutomatica(client)
    const completatore = avviaCompletatore()
    try {
      const esito = await completa.execute({
        firId: fir.id,
        tenantId,
        tipoOperazione: 'ANNULLAMENTO',
        utenteId: 'utente-2',
        intervalloPollingMs: 5,
        attesaMassimaMs: 2000,
      })

      expect(esito).toEqual({ esito: 'COMPLETATA', statoFormulario: 'Annullato' })
      expect(await firmeDellaFake()).toEqual(['P1CRED001'])
      expect(sessioni.righe[0]).toMatchObject({
        credentialsId: 'P1CRED001',
        credenzialePersonaId: null,
      })
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it("ripresa da un'altra persona: vale la credenziale della sessione", async () => {
    const tenantId = 'tenant-oracolo-c1-3'
    await registra({
      credentials_id: 'PERS00001',
      user_name: CF_PERSONA,
      nome_cognome: 'Luigi Verdi',
    })
    let chiamate = 0
    // La prima richiesta e' della persona; chi riprende avrebbe la credenziale dell'azienda.
    const risolvi = async (t: string, u?: string | null) =>
      ++chiamate === 1 ? scelte.persona() : scelte.azienda()
    const { fir, sessioni, completa } = await preparaConRisolutore(
      'BCDFGH00041ZC',
      tenantId,
      risolvi
    )
    const completatore = avviaCompletatore()
    try {
      const comando = {
        firId: fir.id,
        tenantId,
        tipoOperazione: 'ANNULLAMENTO',
        intervalloPollingMs: 5,
        attesaMassimaMs: 100,
      }
      const prima = await completa.execute({ ...comando, utenteId: 'utente-persona' })
      expect(prima.esito).toBe('IN_ATTESA')
      expect(prima.credenziale).toEqual({
        origine: 'PERSONA',
        credenzialePersonaId: 'cred-persona-1',
      })
      await app.inject({
        method: 'POST',
        url: `/__controllo/ca-rentri/autorizza/${(prima as { handle: string }).handle}`,
      })

      const seconda = await completa.execute({ ...comando, utenteId: 'utente-collega' })

      expect(seconda).toMatchObject({ esito: 'COMPLETATA', credenziale: { origine: 'PERSONA' } })
      expect(await firmeDellaFake()).toEqual(['PERS00001'])
      expect(sessioni.righe).toHaveLength(1)
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it("credenziale personale revocata presso l'ente: CREDENZIALE_PERSONA_NON_ATTIVA e nessuna ricaduta sull'azienda", async () => {
    const tenantId = 'tenant-oracolo-c1-4'
    await registra({
      credentials_id: 'PERS00001',
      user_name: CF_PERSONA,
      nome_cognome: 'Luigi Verdi',
      stato: 'Revocato',
    })
    const { fir, client, sessioni, completa } = await preparaConRisolutore(
      'BCDFGH00041ZD',
      tenantId,
      scelte.persona
    )
    const authorize = jest.spyOn(client, 'autorizzaFirmaRemota')
    const completatore = avviaCompletatore()
    try {
      await expect(
        completa.execute({
          firId: fir.id,
          tenantId,
          tipoOperazione: 'ANNULLAMENTO',
          utenteId: 'utente-1',
          intervalloPollingMs: 5,
          attesaMassimaMs: 100,
        })
      ).rejects.toMatchObject({ metadata: { rule: 'CREDENZIALE_PERSONA_NON_ATTIVA' } })

      // Una sola richiesta, con la credenziale personale: nessun secondo tentativo con quella dell'azienda.
      expect(authorize).toHaveBeenCalledTimes(1)
      expect(authorize.mock.calls[0][1].credentialsId).toBe('PERS00001')
      expect(await firmeDellaFake()).toEqual([])
      expect(sessioni.righe.map(s => s.stato)).toEqual(['ANNULLATA'])
    } finally {
      completatore.ferma()
    }
  }, 60000)
})
