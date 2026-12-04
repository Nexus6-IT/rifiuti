import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { createHash } from 'crypto'
import JSZip from 'jszip'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { ScaricaXfirUseCase } from '../../application/rentri/scarica-xfir.use-case'
import { ValidaXfirUseCase } from '../../application/rentri/valida-xfir.use-case'
import { ArchiviaXfirAEsitoFinale } from '../../application/rentri/archivia-xfir-a-esito-finale'
import { XfirRentriInMemoria } from '../../application/rentri/xfir-rentri.in-memoria'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

jest.setTimeout(60000)

/**
 * FIR in viaggio P9 — xFIR collegato al flusso, VERIFICATO contro la fake RENTRI in-process (`creaApp()` +
 * `app.inject()`, stesso schema degli altri oracoli): download dell'xFIR di un formulario, archiviazione con dedup
 * sull'hash, nuova versione quando lo stato cambia (l'xFIR cambia a ogni firma), validazione dell'ente con polling,
 * e il download automatico all'esito finale. Il client e' quello vero; solo il trasporto HTTP e' in-process.
 */
describe('xFIR collegato al flusso — contro la fake RENTRI (in-process)', () => {
  const TENANT = 'tenant-oracolo-xfir'
  const NUMERO_FIR = 'BCDFGH00051ZH'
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

  function creaClient(): RentriXfirClient {
    const cert = creaCertificatoDiTest('operatore-test-p9')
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
    const httpService: any = {
      post: (url: string, body: unknown, opts: { headers: Record<string, string> }) =>
        new Observable<AxiosResponse>(subscriber => {
          app
            .inject({
              method: 'POST',
              url: new URL(url).pathname,
              headers: opts.headers,
              payload: body as any,
            })
            .then((r: any) => {
              subscriber.next(adatta(r))
              subscriber.complete()
            })
            .catch((e: unknown) => subscriber.error(e))
        }),
      get: (url: string, opts: { headers: Record<string, string>; validateStatus?: any }) =>
        new Observable<AxiosResponse>(subscriber => {
          const u = new URL(url)
          app
            .inject({ method: 'GET', url: `${u.pathname}${u.search}`, headers: opts.headers })
            .then((r: any) => {
              const risposta = adatta(r)
              const ok = opts.validateStatus
                ? opts.validateStatus(risposta.status)
                : risposta.status < 400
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
        }),
    }
    return new RentriXfirClient(httpService, logger, metrics, config, auth, signature)
  }

  class FirRepoFake {
    readonly m = new Map<string, FIR>()
    async findById(id: string) {
      return this.m.get(id) ?? null
    }
    async save(f: FIR) {
      this.m.set(f.id, f)
    }
  }

  function firLegato(): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId: TENANT,
      rifiuto: { cerCode: '150101', quantita: 100 },
    })
    fir.emetti('FIR-ORACOLO-XFIR-1', { firmatario: 'P', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced(NUMERO_FIR)
    return fir
  }

  const semina = (stato: string, extra: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: { numero_fir: NUMERO_FIR, stato, produttore: 'Produttore SRL', ...extra },
    })

  function ambiente() {
    const firRepo = new FirRepoFake()
    const fir = firLegato()
    firRepo.m.set(fir.id, fir)
    const client = creaClient()
    const archivio = new XfirRentriInMemoria()
    const scarica = new ScaricaXfirUseCase(firRepo as any, client, archivio, logger)
    const valida = new ValidaXfirUseCase(firRepo as any, client, archivio, scarica, logger, {
      intervalloMs: 10,
      maxTentativi: 20,
    })
    return { fir, firRepo, client, archivio, scarica, valida }
  }

  it('scarica lo ZIP dell ente, lo archivia tale e quale e il secondo download non crea una riga', async () => {
    await semina('Accettato')
    const { fir, scarica, archivio } = ambiente()

    const primo = await scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    expect(primo.creato).toBe(true)
    expect(primo.contenuto.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true)
    expect(primo.xfir?.sha256).toBe(createHash('sha256').update(primo.contenuto).digest('hex'))
    const xml = await (await JSZip.loadAsync(primo.contenuto))
      .file('formulario.xml')!
      .async('string')
    expect(xml).toContain(`numero_fir="${NUMERO_FIR}"`)

    const secondo = await scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    expect(secondo.creato).toBe(false)
    expect(archivio.righe).toHaveLength(1)
  })

  it('l xFIR cambia a ogni firma: con lo stato nuovo si archivia una seconda versione, l ultima e la piu recente', async () => {
    await semina('InserimentoAccettazione')
    const { fir, scarica, archivio } = ambiente()
    const v1 = await scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    await semina('Accettato')
    const v2 = await scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'AUTOMATICO' })
    expect(v2.creato).toBe(true)
    expect(v2.xfir?.sha256).not.toBe(v1.xfir?.sha256)
    expect(archivio.righe).toHaveLength(2)
    expect((await archivio.ultimo(TENANT, fir.id))?.sha256).toBe(v2.xfir?.sha256)
  })

  it('con identificativo_destinatario l xFIR e parziale: consegnato ma non archiviato', async () => {
    await semina('Accettato')
    const { fir, scarica, archivio } = ambiente()
    const r = await scarica.execute({
      firId: fir.id,
      tenantId: TENANT,
      origine: 'MANUALE',
      identificativoDestinatario: '01234567890',
    })
    expect(r.archiviato).toBe(false)
    const xml = await (await JSZip.loadAsync(r.contenuto)).file('formulario.xml')!.async('string')
    expect(xml).toContain('filtro_destinatario="01234567890"')
    expect(archivio.righe).toHaveLength(0)
  })

  it('formulario sconosciuto all ente: 404 diventa XFIR_NON_TROVATO, nulla in archivio', async () => {
    const { fir, scarica, archivio } = ambiente()
    await expect(
      scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    ).rejects.toMatchObject({ metadata: { rule: 'XFIR_NON_TROVATO' } })
    expect(archivio.righe).toHaveLength(0)
  })

  it('valida: l ente (la fake) conferma un xFIR proprio e l esito resta sulla versione', async () => {
    await semina('Accettato')
    const { fir, valida, archivio } = ambiente()
    const esito = await valida.execute({ firId: fir.id, tenantId: TENANT })
    expect(esito).toMatchObject({ valido: true, errore: false, scaricatoOra: true })
    expect(archivio.righe[0].esitoValidazione).toMatchObject({ errore: false, validazione: [] })
    expect(archivio.righe[0].esitoValidazione?.transazioneId).toEqual(expect.any(String))
  })

  it('valida: un xFIR manomesso in archivio riceve l errore dell ente e i suoi messaggi', async () => {
    await semina('Accettato')
    const { fir, valida, archivio, scarica } = ambiente()
    await scarica.execute({ firId: fir.id, tenantId: TENANT, origine: 'MANUALE' })
    // Manomissione dopo la firma: il documento cambia, il digest della firma no.
    const zip = await JSZip.loadAsync(archivio.righe[0].contenuto)
    zip.file('formulario.xml', '<formulario numero_fir="ALTRO" stato="Accettato" versione="0"/>')
    archivio.righe[0].contenuto = await zip.generateAsync({ type: 'nodebuffer' })
    const esito = await valida.execute({ firId: fir.id, tenantId: TENANT })
    expect(esito.valido).toBe(false)
    expect(esito.validazione.length).toBeGreaterThan(0)
    expect(archivio.righe[0].esitoValidazione?.errore).toBe(true)
  })

  it('esito finale: ArchiviaXfirAEsitoFinale scarica da solo, una volta sola per transizione', async () => {
    await semina('Accettato')
    const { fir, scarica, archivio } = ambiente()
    const automatico = new ArchiviaXfirAEsitoFinale(scarica, archivio, logger)
    await automatico.dopoCambioStato(
      { id: fir.id, tenantId: TENANT },
      'FirmaAccettazione',
      'Accettato'
    )
    expect(archivio.righe).toHaveLength(1)
    expect(archivio.righe[0].origine).toBe('AUTOMATICO')
    // Stato invariato e xFIR gia in archivio: nessuna seconda chiamata.
    await automatico.dopoCambioStato({ id: fir.id, tenantId: TENANT }, 'Accettato', 'Accettato')
    expect(archivio.righe).toHaveLength(1)
  })

  it('M2: ente giu alla transizione, poi su con stato invariato: la lettura successiva scarica', async () => {
    await semina('Accettato')
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { stato: 404, volte: 1 },
    })
    const { fir, scarica, archivio } = ambiente()
    const automatico = new ArchiviaXfirAEsitoFinale(scarica, archivio, logger)
    await automatico.dopoCambioStato(
      { id: fir.id, tenantId: TENANT },
      'FirmaAccettazione',
      'Accettato'
    )
    expect(archivio.righe).toHaveLength(0)
    await automatico.dopoCambioStato({ id: fir.id, tenantId: TENANT }, 'Accettato', 'Accettato')
    expect(archivio.righe).toHaveLength(1)
    expect(archivio.righe[0].origine).toBe('AUTOMATICO')
  })

  it('esito finale con l ente giu: l errore non esce, solo un avviso; si scarichera a mano', async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { stato: 404, volte: 1 },
    })
    const { fir, scarica, archivio } = ambiente()
    const automatico = new ArchiviaXfirAEsitoFinale(scarica, archivio, logger)
    await expect(
      automatico.dopoCambioStato({ id: fir.id, tenantId: TENANT }, 'FirmaAccettazione', 'Accettato')
    ).resolves.toBeUndefined()
    expect(archivio.righe).toHaveLength(0)
  })
})
