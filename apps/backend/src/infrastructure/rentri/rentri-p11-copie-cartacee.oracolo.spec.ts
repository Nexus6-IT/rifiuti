import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RentriCopieClient } from './rentri-copie.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { CopieCartaceeRentriInMemoria } from '../../application/rentri/copie-cartacee-rentri.in-memoria'
import { CopieRentriInMemoria } from '../../application/rentri/copie-rentri.in-memoria'
import { CaricaCopiaCartaceaUseCase } from '../../application/rentri/carica-copia-cartacea.use-case'
import { AggiornaCopieCartaceeRentriUseCase } from '../../application/rentri/aggiorna-copie-cartacee-rentri.use-case'
import { ConfermaCopiaCartaceaUseCase } from '../../application/rentri/conferma-copia-cartacea.use-case'
import { ScaricaCopiaCartaceaUseCase } from '../../application/rentri/scarica-copia-cartacea.use-case'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

jest.setTimeout(60000)

/**
 * FIR in viaggio P11 — copie cartacee, VERIFICATE contro la fake RENTRI in-process (`creaApp()` + `app.inject()`): il
 * trasportatore carica la scansione, l'ente la rende disponibile al produttore, che la vede, la scarica, la conferma e
 * la respinge; le condizioni sul file si fermano in locale, quelle dell'ente (copia digitale gia' caricata) diventano
 * un 409 col motivo. I client sono quelli veri; solo il trasporto HTTP e' in-process.
 */
describe('copie cartacee — contro la fake RENTRI (in-process)', () => {
  const NUMERO_FIR = 'BCDFGH00061ZH'
  const SITO_TRASP = 'OP5678DEF000003-CD0003'
  const SITO_DEST = 'OP1234ABC000002-AB0002'
  const CF_DEST = '09876543217'
  const CF_PROD = '12345678903'
  const CF_TRASP = '01234567897'
  const T_DEST = 'tenant-destinatario'
  const T_TRASP = 'tenant-trasportatore'
  const T_PROD = 'tenant-produttore'
  const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione di prova')])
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
    await app.inject({ method: 'POST', url: '/__controllo/copie/azzera' })
  })

  const logger: any = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }

  function adatta(risposta: any): AxiosResponse {
    return {
      data: risposta.payload ? risposta.json() : undefined,
      status: risposta.statusCode,
      statusText: '',
      headers: risposta.headers as Record<string, string>,
      config: {} as any,
    }
  }

  /** Trasporto HTTP in-process: stesse convenzioni di axios (errore su >= 400, o secondo `validateStatus`). */
  function httpService() {
    const chiama = (
      method: string,
      url: string,
      headers: Record<string, string>,
      payload: unknown,
      validateStatus?: (s: number) => boolean
    ) =>
      new Observable<AxiosResponse>(subscriber => {
        const u = new URL(url)
        app
          .inject({ method, url: `${u.pathname}${u.search}`, headers, payload: payload as any })
          .then((r: any) => {
            const risposta = adatta(r)
            const ok = validateStatus ? validateStatus(risposta.status) : risposta.status < 400
            if (!ok) {
              const e: any = new Error(`status ${risposta.status}`)
              e.response = risposta
              subscriber.error(e)
              return
            }
            subscriber.next(risposta)
            subscriber.complete()
          })
          .catch((e: unknown) => subscriber.error(e))
      })
    return {
      post: (url: string, body: unknown, o: { headers: Record<string, string> }) =>
        chiama('POST', url, o.headers, body),
      get: (url: string, o: { headers: Record<string, string>; validateStatus?: any }) =>
        chiama('GET', url, o.headers, undefined, o.validateStatus),
      put: (url: string, body: unknown, o: { headers: Record<string, string> }) =>
        chiama('PUT', url, o.headers, body),
      delete: (url: string, o: { headers: Record<string, string> }) =>
        chiama('DELETE', url, o.headers, undefined),
    }
  }

  function creaClient() {
    const cert = creaCertificatoDiTest('operatore-test-p10')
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
    const credentialService = {
      getForTenant: jest.fn().mockResolvedValue({
        clientId: config.clientId,
        certificatePem: config.certificatePem,
        privateKeyPem: config.privateKeyPem,
        algorithm: config.algorithm,
        environment: 'demo',
      }),
    }
    const resolver = new RentriCredentialResolver(credentialService as any, config)
    const auth = new RentriAuthService(resolver, config, logger)
    const signature = new RentriSignatureService(config, resolver)
    const metrics: any = {
      rentriApiRequestDuration: { observe: jest.fn() },
      rentriApiErrors: { inc: jest.fn() },
      rentriTenantLocked: { set: jest.fn() },
    }
    const http: any = httpService()
    return { copie: new RentriCopieClient(http, logger, metrics, config, auth, signature) }
  }

  class FirRepoFake {
    readonly m = new Map<string, FIR>()
    async findById(id: string) {
      return this.m.get(id) ?? null
    }
    async findByRentriNumeroFir(tenantId: string, numero: string) {
      return (
        [...this.m.values()].find(f => f.tenantId === tenantId && f.rentriNumeroFir === numero) ??
        null
      )
    }
    async save(f: FIR) {
      this.m.set(f.id, f)
    }
  }

  const cfDi: Record<string, string> = { [T_DEST]: CF_DEST, [T_TRASP]: CF_TRASP, [T_PROD]: CF_PROD }
  const prisma: any = {
    // Nessun numero vidimato consumato in locale: i FIR di questa prova portano il numero dell'ente.
    $queryRaw: jest.fn().mockResolvedValue([]),
    tenant: {
      findUnique: jest.fn(async ({ where }: any) => ({
        codiceFiscale: null,
        partitaIva: cfDi[where.id],
      })),
    },
    activityLog: { create: jest.fn().mockResolvedValue({}) },
  }

  function ambiente() {
    const firRepo = new FirRepoFake()
    const client = creaClient()
    const cartacee = new CopieCartaceeRentriInMemoria()
    const digitali = new CopieRentriInMemoria()
    const unita = {
      getPrincipale: jest.fn(async (t: string) => ({
        numIscrSito: t === T_DEST ? SITO_DEST : SITO_TRASP,
      })),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
    const carica = new CaricaCopiaCartaceaUseCase(
      firRepo as any,
      client.copie,
      cartacee,
      digitali,
      unita as any,
      moduli as any,
      prisma,
      logger,
      { intervalloMs: 10, maxTentativi: 20 }
    )
    const aggiorna = new AggiornaCopieCartaceeRentriUseCase(
      firRepo as any,
      client.copie,
      cartacee,
      prisma,
      logger
    )
    const conferma = new ConfermaCopiaCartaceaUseCase(
      firRepo as any,
      client.copie,
      cartacee,
      unita as any,
      moduli as any,
      prisma,
      logger
    )
    const scarica = new ScaricaCopiaCartaceaUseCase(
      client.copie,
      cartacee,
      moduli as any,
      prisma,
      unita as any
    )
    return { carica, aggiorna, conferma, scarica, cartacee, client }
  }

  const completamentoAutomatico = () =>
    app.inject({
      method: 'POST',
      url: '/__controllo/copie/completamento-automatico',
      payload: { attivo: true },
    })

  const comando = (extra: Record<string, unknown> = {}) => ({
    tenantId: T_TRASP,
    file: { nomeFile: 'scansione.pdf', contenuto: PDF, mimeDichiarato: 'application/pdf' },
    numeroFir: NUMERO_FIR,
    dataEmissione: new Date('2026-11-20T00:00:00Z'),
    produttore: { codiceFiscale: CF_PROD, denominazione: 'Produttore SRL' },
    trasportatori: [{ codiceFiscale: CF_TRASP, denominazione: 'Trasporti SRL' }],
    ...extra,
  })

  it('il trasportatore carica la scansione: attesa dell esito, copia CARICATA, nessun file in locale', async () => {
    await completamentoAutomatico()
    const { carica, cartacee } = ambiente()
    const esito = await carica.execute(comando())
    expect(esito.giaPresente).toBe(false)
    expect(esito.copia).toMatchObject({
      verso: 'CARICATA',
      stato: 'CARICATA',
      numIscrSito: SITO_TRASP,
      firId: null, // formulario cartaceo che in WasteFlow non c'e'
    })
    expect(esito.copia.identificativoEnte).toEqual(expect.any(String))
    expect(JSON.stringify(cartacee.righe)).not.toContain(PDF.toString('base64'))
  })

  it('una seconda richiesta con la stessa scansione non richiama l ente', async () => {
    await completamentoAutomatico()
    const { carica } = ambiente()
    await carica.execute(comando())
    const seconda = await carica.execute(comando())
    expect(seconda.giaPresente).toBe(true)
  })

  it('un file che non e PDF/JPG/PNG si ferma in locale: l ente non riceve nulla', async () => {
    await completamentoAutomatico()
    const { carica, client } = ambiente()
    await expect(
      carica.execute(
        comando({ file: { nomeFile: 'a.pdf', contenuto: Buffer.from('MZ\x90eseguibile') } })
      )
    ).rejects.toMatchObject({ metadata: { rule: 'COPIA_CARTACEA_TIPO_NON_AMMESSO' } })
    const elenco = await client.copie.elencaCopieCartaceeCaricate(SITO_TRASP, undefined, T_TRASP)
    expect(elenco.risultati).toEqual([])
  })

  it('l ente rifiuta (copia digitale gia caricata per un FIR accettato): 409 col motivo, nessuna copia registrata', async () => {
    await completamentoAutomatico()
    await app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: { numero_fir: NUMERO_FIR, stato: 'Accettato', produttore: 'Produttore SRL' },
    })
    const { client, carica, cartacee } = ambiente()
    await client.copie.caricaCopiaDigitale(
      NUMERO_FIR,
      SITO_DEST,
      Buffer.from('xfir').toString('base64'),
      undefined,
      T_DEST
    )
    const e = await carica.execute(comando()).catch(x => x)
    expect(e.metadata.rule).toBe('COPIA_CARTACEA_RIFIUTATA_DALL_ENTE')
    expect(e.metadata.details).toMatch(/copia digitale/i)
    // Resta la riga provvisoria liberata: nessuna copia e nessun invio in sospeso.
    expect(cartacee.righe.map(r => r.caricataIl)).toEqual([null])
    expect(cartacee.righe.filter(r => !r.identificativoEnte.startsWith('incerta:'))).toEqual([])
  })

  it('senza il completamento dell ente il polling si ferma: COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA', async () => {
    const { carica, cartacee } = ambiente()
    await expect(carica.execute(comando())).rejects.toMatchObject({
      metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
    })
    expect(cartacee.righe).toHaveLength(1) // riga provvisoria
  })

  it('il produttore la vede (mai in automatico confermata), la scarica, la conferma e poi la respinge', async () => {
    await completamentoAutomatico()
    const mittente = ambiente()
    await mittente.carica.execute(comando())

    const prod = ambiente()
    const aggiornato = await prod.aggiorna.execute(T_PROD)
    expect(aggiornato.daConfermare).toHaveLength(1)
    expect(prod.cartacee.righe[0]).toMatchObject({
      verso: 'RICEVUTA',
      ruolo: 'PRODUTTORE',
      stato: 'DA_CONFERMARE',
      firId: null,
    })
    const id = prod.cartacee.righe[0].id

    const doc = await prod.scarica.execute(T_PROD, id)
    expect(doc).toMatchObject({ mime: 'application/pdf', nomeFile: 'scansione.pdf' })
    expect(doc.contenuto.equals(PDF)).toBe(true)

    const confermata = await prod.conferma.execute({ tenantId: T_PROD, copiaId: id })
    expect(confermata).toMatchObject({ giaDecisa: false, copia: { stato: 'CONFERMATA' } })
    // Una lettura successiva dell'ente la mostra confermata: nessun ritorno a «da confermare».
    expect((await prod.aggiorna.execute(T_PROD)).daConfermare).toEqual([])
    expect(prod.cartacee.righe[0].stato).toBe('CONFERMATA')

    const respinta = await prod.conferma.execute({ tenantId: T_PROD, copiaId: id, respingi: true })
    expect(respinta.copia).toMatchObject({ stato: 'RESPINTA', confermataIl: null })
    // L'ente non la considera piu' confermata, ma la scelta dell'utente resta.
    await prod.aggiorna.execute(T_PROD)
    expect(prod.cartacee.righe[0].stato).toBe('RESPINTA')
    // Respingere di nuovo non ha nulla da annullare: 409 locale, nessuna richiesta non valida all'ente.
    await expect(
      prod.conferma.execute({ tenantId: T_PROD, copiaId: id, respingi: true })
    ).rejects.toMatchObject({ metadata: { rule: 'COPIA_CARTACEA_NON_CONFERMATA' } })
  })

  it('esito incerto: polling scaduto, poi l utente riconosce la copia presso l ente, senza un secondo POST', async () => {
    const mittente = ambiente()
    // L'ente accetta il POST ma non completa in tempo.
    await expect(mittente.carica.execute(comando())).rejects.toMatchObject({
      metadata: { rule: 'COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA' },
    })
    expect(mittente.cartacee.righe).toHaveLength(1) // riga provvisoria
    const elenco1 = await mittente.client.copie.elencaCopieCartaceeCaricate(
      SITO_TRASP,
      undefined,
      T_TRASP
    )
    expect(elenco1.risultati).toHaveLength(1)
    // L'ente ha completato e il margine e' passato: il nuovo tentativo non carica di nuovo, chiede se e' quella.
    await completamentoAutomatico()
    mittente.cartacee.righe[0].caricataIl = new Date(Date.now() - 11 * 60_000)
    const e = await mittente.carica.execute(comando()).catch(x => x)
    expect(e.metadata.rule).toBe('COPIA_CARTACEA_DA_VERIFICARE')
    const [{ identificativo }] = e.metadata.copie
    expect((await mittente.scarica.daRiconoscere(T_TRASP, identificativo)).contenuto).toEqual(PDF)
    const ripresa = await mittente.carica.execute(
      comando({ conferma: { userId: null, copiaRiconosciuta: identificativo } })
    )
    expect(ripresa.giaPresente).toBe(true)
    const elenco2 = await mittente.client.copie.elencaCopieCartaceeCaricate(
      SITO_TRASP,
      undefined,
      T_TRASP
    )
    expect(elenco2.risultati).toHaveLength(1)
    expect(mittente.cartacee.righe).toHaveLength(1)
    expect(mittente.cartacee.righe[0].identificativoEnte).not.toMatch(/^incerta:/)
  })

  it('la conferma data sul portale (altrove) si legge dall ente e chiude la voce locale', async () => {
    await completamentoAutomatico()
    const mittente = ambiente()
    const { copia } = await mittente.carica.execute(comando())
    const prod = ambiente()
    await prod.aggiorna.execute(T_PROD)
    await prod.client.copie.confermaCopiaCartacea(
      CF_PROD,
      { identificativo: copia.identificativoEnte, ruolo: 'Produttore' },
      T_PROD
    )
    const esito = await prod.aggiorna.execute(T_PROD)
    expect(esito.confermateDallEnte).toBe(1)
    expect(prod.cartacee.righe[0].stato).toBe('CONFERMATA')
  })

  it('un soggetto che non e fra i destinatari non vede la copia', async () => {
    await completamentoAutomatico()
    await ambiente().carica.execute(comando())
    const dest = ambiente()
    const esito = await dest.aggiorna.execute(T_DEST)
    expect(esito.lette).toBe(0)
    expect(dest.cartacee.righe).toEqual([])
  })

  it('una copia caricata da un altro trasportatore (canale di controllo) arriva al produttore', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/copie/cartacea',
      payload: {
        numero_fir: NUMERO_FIR,
        produttore: { codice_fiscale: CF_PROD, denominazione: 'Produttore SRL' },
      },
    })
    const prod = ambiente()
    await prod.aggiorna.execute(T_PROD)
    expect(prod.cartacee.righe).toHaveLength(1)
  })
})
