import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { ScaricaXfirUseCase } from '../../application/rentri/scarica-xfir.use-case'
import { XfirRentriInMemoria } from '../../application/rentri/xfir-rentri.in-memoria'
import { TrasmissioniRentriInMemoria } from '../../application/rentri/trasmissioni-rentri.in-memoria'
import { TrasmettiFirPericolosoUseCase } from '../../application/rentri/trasmetti-fir-pericoloso.use-case'
import { AnnullaTrasmissioneFirUseCase } from '../../application/rentri/annulla-trasmissione-fir.use-case'
import { LeggiTrasmissioniFirUseCase } from '../../application/rentri/leggi-trasmissioni-fir.use-case'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

jest.setTimeout(60000)

/**
 * FIR in viaggio P12 — trasmissione dei dati dei FIR pericolosi, VERIFICATA contro la fake RENTRI in-process
 * (`creaApp()` + `app.inject()`): xFIR dell'archivio -> estrazione (asincrona, polling) -> invio con i dati estratti
 * dall'ente -> elenco e annullamento. I client sono quelli veri; solo il trasporto HTTP e' in-process.
 */
describe('trasmissione dei dati dei FIR pericolosi — contro la fake RENTRI (in-process)', () => {
  const NUMERO_FIR = 'BCDFGH00061ZH'
  const SITO_TRASP = 'OP5678DEF000003-CD0003'
  const SITO_PROD = 'OP1111AAA000001-AA0001'
  const CF_DEST = '01234567890'
  const CF_PROD = 'RSSMRA80A01F205X'
  const CF_TRASP = '09876543210'
  const T_DEST = 'tenant-destinatario'
  const T_TRASP = 'tenant-trasportatore'
  const SITO_DEST = 'OP1234ABC000002-AB0002'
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
    const cert = creaCertificatoDiTest('operatore-test-p12')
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
    return {
      trasmissioni: new RentriTrasmissioniClient(http, logger, metrics, config, auth, signature),
      xfir: new RentriXfirClient(http, logger, metrics, config, auth, signature),
    }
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

  function firDi(tenantId: string, cer = '150110*', statoLocale: any = 'Accettato'): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: cer, quantita: 100 },
      produttore: { ragioneSociale: 'Prod SRL', partitaIva: '11111111111', codiceFiscale: CF_PROD },
      trasportatore: { ragioneSociale: 'Trasp SRL', partitaIva: CF_TRASP },
      destinatario: { ragioneSociale: 'Dest SRL', partitaIva: CF_DEST },
    } as any)
    fir.emetti(`FIR-P12-${tenantId}`, { firmatario: 'P', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced(NUMERO_FIR)
    if (statoLocale) fir.applyRentriStato(statoLocale)
    return fir
  }

  const semina = (stato = 'Accettato') =>
    app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: {
        numero_fir: NUMERO_FIR,
        stato,
        produttore: 'Produttore SRL',
        soggetti_cf: {
          produttore: CF_PROD,
          destinatario: CF_DEST,
          trasportatori: [CF_TRASP],
          intermediari: [],
        },
        codice_eer: '150110*',
      },
    })

  const cfDi: Record<string, string> = { [T_DEST]: CF_DEST, [T_TRASP]: CF_TRASP }
  let vidimato = false
  const prisma: any = {
    tenant: {
      findUnique: jest.fn(async ({ where }: any) => ({
        codiceFiscale: null,
        partitaIva: cfDi[where.id],
      })),
    },
    rentriNumeroVidimato: { findFirst: jest.fn(async () => (vidimato ? { id: 'v' } : null)) },
  }

  function ambiente(cer = '150110*') {
    vidimato = false
    const firRepo = new FirRepoFake()
    const firDest = firDi(T_DEST, cer)
    const firTrasp = firDi(T_TRASP, cer)
    for (const f of [firDest, firTrasp]) firRepo.m.set(f.id, f)
    const client = creaClient()
    const xfirArchivio = new XfirRentriInMemoria()
    const scarica = new ScaricaXfirUseCase(firRepo as any, client.xfir, xfirArchivio, logger)
    const trasmissioni = new TrasmissioniRentriInMemoria()
    const unita = {
      getPrincipale: jest.fn(async (t: string) => ({
        numIscrSito: t === T_DEST ? SITO_DEST : SITO_TRASP,
      })),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
    const trasmetti = new TrasmettiFirPericolosoUseCase(
      firRepo as any,
      client.trasmissioni,
      scarica,
      xfirArchivio,
      trasmissioni,
      unita as any,
      moduli as any,
      prisma,
      { aziendaEDestinatario: jest.fn().mockResolvedValue(false) } as any,
      logger,
      { intervalloMs: 10, maxTentativi: 20 }
    )
    const annulla = new AnnullaTrasmissioneFirUseCase(
      firRepo as any,
      client.trasmissioni,
      trasmissioni,
      moduli as any,
      logger
    )
    const leggi = new LeggiTrasmissioniFirUseCase(firRepo as any, trasmissioni, prisma, {
      aziendaEDestinatarioLocale: jest.fn().mockResolvedValue(false),
    } as any)
    return { firDest, firTrasp, trasmissioni, trasmetti, annulla, leggi, client, xfirArchivio }
  }

  /** Cio' che l'ente ha registrato per l'unita' locale, con i filtri dell'elenco. */
  const elencoEnte = async (
    client: ReturnType<typeof creaClient>,
    sito: string,
    tenantId: string,
    filtri: object = {}
  ) => (await client.trasmissioni.elencaTrasmissioni(sito, filtri, tenantId)).risultati

  it("il destinatario trasmette: xFIR archiviato, estrazione, invio con i dati dell'ente, riga TRASMESSA", async () => {
    await semina()
    const { firDest, trasmetti, trasmissioni, xfirArchivio, client } = ambiente()

    const esito = await trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })

    expect(esito.trasmissione).toMatchObject({
      stato: 'TRASMESSA',
      numIscrSito: SITO_DEST,
      numeroFir: NUMERO_FIR,
      codiceEer: '150110*',
    })
    expect(esito.trasmissione.identificativoEnte).toEqual(expect.any(String))
    expect(esito.trasmissione.xfirSha256).toBe(
      (await xfirArchivio.ultimo(T_DEST, firDest.id))?.sha256
    )
    expect(trasmissioni.righe).toHaveLength(1)
    // L'ente ha davvero la trasmissione, con i dati che ha estratto lui (codice EER e soggetti dell'xFIR).
    const presso = await elencoEnte(client, SITO_DEST, T_DEST)
    expect(presso).toHaveLength(1)
    expect(presso[0]).toMatchObject({
      identificativo: esito.trasmissione.identificativoEnte,
      numero_fir: NUMERO_FIR,
      codice_eer: '150110*',
      stato: 'Attivo',
    })
    const dettaglio = await client.trasmissioni.dettaglioTrasmissione(
      SITO_DEST,
      esito.trasmissione.identificativoEnte as string,
      T_DEST
    )
    expect((dettaglio.formulario as any).dati_partenza.destinatario.codice_fiscale).toBe(CF_DEST)
  })

  it('ritrasmettere annulla e sostituisce la precedente, anche presso l ente', async () => {
    await semina()
    const { firDest, trasmetti, trasmissioni, client } = ambiente()
    const prima = await trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })

    await expect(trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })).rejects.toMatchObject({
      metadata: { rule: 'TRASMISSIONE_GIA_PRESENTE' },
    })

    const seconda = await trasmetti.execute({
      firId: firDest.id,
      tenantId: T_DEST,
      sostituisci: true,
    })
    expect(seconda.sostituita).toMatchObject({ id: prima.trasmissione.id, stato: 'ANNULLATA' })
    expect((await trasmissioni.inVigore(T_DEST, firDest.id))?.id).toBe(seconda.trasmissione.id)
    const attive = await elencoEnte(client, SITO_DEST, T_DEST, { stato: 'Attivo' })
    const annullate = await elencoEnte(client, SITO_DEST, T_DEST, { stato: 'Annullato' })
    expect(attive.map(t => t.identificativo)).toEqual([seconda.trasmissione.identificativoEnte])
    expect(annullate.map(t => t.identificativo)).toEqual([prima.trasmissione.identificativoEnte])
  })

  it('annullamento: DELETE presso l ente, riga ANNULLATA, e una seconda volta si allinea senza errore', async () => {
    await semina()
    const { firDest, trasmetti, annulla, trasmissioni, client } = ambiente()
    const { trasmissione } = await trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })

    const esito = await annulla.execute({
      trasmissioneId: trasmissione.id,
      tenantId: T_DEST,
      ruolo: 'ADMIN',
    })
    expect(esito.trasmissione.stato).toBe('ANNULLATA')
    expect(esito.giaAnnullataPressoEnte).toBe(false)
    expect(
      (await elencoEnte(client, SITO_DEST, T_DEST, { stato: 'Annullato' })).map(
        t => t.identificativo
      )
    ).toEqual([trasmissione.identificativoEnte])

    // Il registro locale perde l'annullamento (es. ripristino da backup): l'ente risponde 400 «gia annullata».
    const riga = trasmissioni.righe[0]
    riga.stato = 'TRASMESSA'
    riga.annullataIl = null
    const di_nuovo = await annulla.execute({
      trasmissioneId: trasmissione.id,
      tenantId: T_DEST,
      ruolo: 'ADMIN',
    })
    expect(di_nuovo).toMatchObject({ giaAnnullataPressoEnte: true })
    expect(di_nuovo.trasmissione.stato).toBe('ANNULLATA')
  })

  it('xFIR che l ente non accetta per l estrazione: nessuna trasmissione, il tentativo resta come ERRORE', async () => {
    await semina()
    const { firDest, trasmetti, trasmissioni, xfirArchivio } = ambiente()
    // Archivio con un contenuto che non e' un container valido: l'ente risponde con errore di validazione.
    await xfirArchivio.salva(T_DEST, firDest.id, {
      numeroFir: NUMERO_FIR,
      contenuto: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('guasto')]),
      sha256: 'b'.repeat(64),
      nomeFile: 'x.zip',
      statoFormulario: 'Accettato',
      origine: 'MANUALE',
    })

    await expect(trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })).rejects.toMatchObject({
      metadata: { rule: 'TRASMISSIONE_ESTRAZIONE_RIFIUTATA' },
    })
    // Il tentativo resta tracciato come ERRORE (riga riservata prima dell'estrazione) e non blocca il prossimo invio.
    expect(trasmissioni.righe.map(r => r.stato)).toEqual(['ERRORE'])
  })

  it('FIR non pericoloso o non accettato: rifiutato in locale, l ente non vede nulla', async () => {
    await semina()
    const npe = ambiente('150106')
    await expect(
      npe.trasmetti.execute({ firId: npe.firDest.id, tenantId: T_DEST })
    ).rejects.toMatchObject({
      metadata: { rule: 'TRASMISSIONE_NON_PERICOLOSO' },
    })
    expect(await elencoEnte(npe.client, SITO_DEST, T_DEST)).toHaveLength(0)
  })

  it('per conto del produttore: il primo trasportatore con numero vidimato; l ente riporta il sito del produttore', async () => {
    await semina()
    const a = ambiente()
    // Senza numero vidimato alla sua azienda: rifiutato prima della rete.
    await expect(
      a.trasmetti.execute({
        firId: a.firTrasp.id,
        tenantId: T_TRASP,
        numIscrSitoProduttore: SITO_PROD,
      })
    ).rejects.toMatchObject({ metadata: { rule: 'TRASMISSIONE_PER_CONTO_NON_AMMESSA' } })
    expect(await elencoEnte(a.client, SITO_TRASP, T_TRASP)).toHaveLength(0)

    vidimato = true
    const esito = await a.trasmetti.execute({
      firId: a.firTrasp.id,
      tenantId: T_TRASP,
      numIscrSitoProduttore: SITO_PROD,
    })
    expect(esito.trasmissione).toMatchObject({
      stato: 'TRASMESSA',
      numIscrSito: SITO_TRASP,
      numIscrSitoProduttore: SITO_PROD,
    })
    const presso = await elencoEnte(a.client, SITO_TRASP, T_TRASP)
    expect(presso[0].sito_trasportatore_per_conto_produttore?.num_iscr_sito).toBe(SITO_PROD)
  })

  it('lettura per FIR: l azienda destinataria puo trasmettere e vede la trasmissione in vigore', async () => {
    await semina()
    const { firDest, trasmetti, leggi } = ambiente()
    expect(await leggi.perFir(firDest.id, T_DEST)).toMatchObject({
      pericoloso: true,
      puoTrasmettere: true,
      inVigore: null,
    })
    const { trasmissione } = await trasmetti.execute({ firId: firDest.id, tenantId: T_DEST })
    expect((await leggi.perFir(firDest.id, T_DEST)).inVigore?.id).toBe(trasmissione.id)
  })
})
