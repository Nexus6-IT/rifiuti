import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RentriCopieClient } from './rentri-copie.client'
import { RentriXfirClient } from './xfir/rentri-xfir.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriSignatureService } from './rentri-signature.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { ScaricaXfirUseCase } from '../../application/rentri/scarica-xfir.use-case'
import { XfirRentriInMemoria } from '../../application/rentri/xfir-rentri.in-memoria'
import { CopieRentriInMemoria } from '../../application/rentri/copie-rentri.in-memoria'
import { CaricaQuartaCopiaUseCase } from '../../application/rentri/carica-quarta-copia.use-case'
import { AggiornaCopieRentriUseCase } from '../../application/rentri/aggiorna-copie-rentri.use-case'
import { ConfermaCopiaRicevutaUseCase } from '../../application/rentri/conferma-copia-ricevuta.use-case'
import { DestinatariSuccessiviInMemoria } from '../../application/rentri/destinatari-successivi.in-memoria'
import { RisolviDestinatarioCorrente } from '../../application/rentri/risolvi-destinatario-corrente'
import { LeggiCopieFirUseCase } from '../../application/rentri/leggi-copie-fir.use-case'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

jest.setTimeout(60000)

/**
 * FIR in viaggio P10 — quarta copia digitale, VERIFICATA contro la fake RENTRI in-process (`creaApp()` +
 * `app.inject()`): il destinatario restituisce la copia (xFIR del formulario chiuso), l'ente la rende disponibile a
 * produttore e trasportatore, ciascuno la conferma per il proprio ruolo; il 400 «gia caricata» si risolve cercando la
 * copia esistente. I client sono quelli veri; solo il trasporto HTTP e' in-process.
 */
describe('quarta copia digitale — contro la fake RENTRI (in-process)', () => {
  const NUMERO_FIR = 'BCDFGH00061ZH'
  const SITO_DEST = 'OP1234ABC000002-AB0002'
  const SITO_TRASP = 'OP5678DEF000003-CD0003'
  const CF_DEST = '01234567890'
  const CF_PROD = 'RSSMRA80A01F205X'
  const CF_TRASP = '09876543210'
  const T_DEST = 'tenant-destinatario'
  const T_TRASP = 'tenant-trasportatore'
  const T_PROD = 'tenant-produttore'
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
    return {
      copie: new RentriCopieClient(http, logger, metrics, config, auth, signature),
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

  function firDi(tenantId: string, statoLocale: any = 'Accettato'): FIR {
    const fir = FIR.create({
      produttoreId: 'p',
      trasportatoreId: 't',
      destinatarioId: 'd',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
      destinatario: { ragioneSociale: 'Dest SRL', partitaIva: CF_DEST },
    } as any)
    fir.emetti(`FIR-P10-${tenantId}`, { firmatario: 'P', timestamp: new Date(), certificato: 'c' })
    fir.markRENTRISynced(NUMERO_FIR)
    if (statoLocale) fir.applyRentriStato(statoLocale)
    return fir
  }

  const semina = (stato: string) =>
    app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: {
        numero_fir: NUMERO_FIR,
        stato,
        produttore: 'Produttore SRL',
        soggetti_cf: { produttore: CF_PROD, trasportatori: [CF_TRASP], intermediari: [] },
      },
    })

  const cfDi: Record<string, string> = { [T_DEST]: CF_DEST, [T_TRASP]: CF_TRASP, [T_PROD]: CF_PROD }
  const tracce: any[] = []
  const prisma: any = {
    tenant: {
      findUnique: jest.fn(async ({ where }: any) => ({
        codiceFiscale: null,
        partitaIva: cfDi[where.id],
      })),
    },
    activityLog: {
      create: jest.fn(async ({ data }: any) => {
        const riga = { id: `log-${tracce.length + 1}`, createdAt: new Date(), ...data }
        tracce.push(riga)
        return riga
      }),
      findMany: jest.fn(async ({ where }: any) =>
        tracce.filter(r => r.firId === where.firId && where.action.in.includes(r.action)).reverse()
      ),
    },
    // La copia registrata nel frattempo da un'altra richiesta: qui ogni ambiente ha una richiesta per volta.
    firCopiaRentri: { findFirst: jest.fn().mockResolvedValue(null) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  }

  function ambiente(statoLocale: any = 'Accettato') {
    const firRepo = new FirRepoFake()
    const firDest = firDi(T_DEST, statoLocale)
    const firTrasp = firDi(T_TRASP)
    const firProd = firDi(T_PROD)
    for (const f of [firDest, firTrasp, firProd]) firRepo.m.set(f.id, f)
    const client = creaClient()
    const xfirArchivio = new XfirRentriInMemoria()
    const scarica = new ScaricaXfirUseCase(firRepo as any, client.xfir, xfirArchivio, logger)
    const copie = new CopieRentriInMemoria()
    const unita = {
      getPrincipale: jest.fn(async (t: string) => ({
        numIscrSito: t === T_DEST ? SITO_DEST : SITO_TRASP,
      })),
      listForTenant: jest.fn(async (t: string) => [
        { numIscrSito: t === T_DEST ? SITO_DEST : SITO_TRASP },
      ]),
    }
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['rentri']) }
    const destinatarioCorrente = new RisolviDestinatarioCorrente(
      prisma,
      { leggiFormulario: jest.fn().mockRejectedValue(new Error('non letto')) } as any,
      { listForTenant: jest.fn().mockResolvedValue([]) },
      new DestinatariSuccessiviInMemoria(),
      logger
    )
    const carica = new CaricaQuartaCopiaUseCase(
      firRepo as any,
      client.copie,
      scarica,
      xfirArchivio,
      copie,
      unita as any,
      moduli as any,
      destinatarioCorrente,
      logger,
      prisma,
      { intervalloMs: 10, maxTentativi: 20 }
    )
    const aggiorna = new AggiornaCopieRentriUseCase(
      firRepo as any,
      client.copie,
      copie,
      prisma,
      logger
    )
    const conferma = new ConfermaCopiaRicevutaUseCase(
      firRepo as any,
      client.copie,
      copie,
      aggiorna,
      unita as any,
      moduli as any,
      logger
    )
    const leggi = new LeggiCopieFirUseCase(firRepo as any, copie, destinatarioCorrente)
    return { firDest, firTrasp, firProd, copie, carica, aggiorna, conferma, leggi, xfirArchivio }
  }

  const completamentoAutomatico = () =>
    app.inject({
      method: 'POST',
      url: '/__controllo/copie/completamento-automatico',
      payload: { attivo: true },
    })

  it('il destinatario restituisce la copia: ultimo xFIR caricato, attesa dell esito, copia registrata CARICATA', async () => {
    await semina('Accettato')
    await completamentoAutomatico()
    const { firDest, carica, copie, xfirArchivio } = ambiente()

    const esito = await carica.execute({ firId: firDest.id, tenantId: T_DEST })
    expect(esito.giaPresente).toBe(false)
    expect(esito.copia).toMatchObject({
      ruolo: 'DESTINATARIO',
      stato: 'CARICATA',
      numIscrSito: SITO_DEST,
    })
    expect(esito.copia.identificativoEnte).toEqual(expect.any(String))
    expect(copie.righe).toHaveLength(1)
    // L'xFIR restituito e' quello archiviato (hash).
    expect(esito.copia.xfirSha256).toBe((await xfirArchivio.ultimo(T_DEST, firDest.id))?.sha256)
  })

  it('una seconda richiesta non richiama l ente: la copia e gia registrata', async () => {
    await semina('Accettato')
    await completamentoAutomatico()
    const { firDest, carica } = ambiente()
    await carica.execute({ firId: firDest.id, tenantId: T_DEST })
    const seconda = await carica.execute({ firId: firDest.id, tenantId: T_DEST })
    expect(seconda.giaPresente).toBe(true)
  })

  it('400 «gia caricata» dell ente: cerca la copia esistente e la registra senza errore (stato locale perso)', async () => {
    await semina('Accettato')
    await completamentoAutomatico()
    const primo = ambiente()
    const originale = await primo.carica.execute({ firId: primo.firDest.id, tenantId: T_DEST })
    // Nuovo ambiente: registro locale e archivio xFIR vuoti, l'ente ha ancora la copia (e lo stesso xFIR).
    const secondo = ambiente()
    const esito = await secondo.carica.execute({ firId: secondo.firDest.id, tenantId: T_DEST })
    expect(esito.giaPresente).toBe(true)
    expect(esito.copia.identificativoEnte).toBe(originale.copia.identificativoEnte)
    expect(secondo.copie.righe).toHaveLength(1)
  })

  it('l ente rifiuta (formulario non finale presso l ente): 409 con il motivo, nulla registrato', async () => {
    await semina('InserimentoAccettazione')
    await completamentoAutomatico()
    const { firDest, carica, copie } = ambiente('Accettato') // localmente sembra chiuso, per l ente no
    await expect(carica.execute({ firId: firDest.id, tenantId: T_DEST })).rejects.toMatchObject({
      metadata: { rule: 'COPIA_RIFIUTATA_DALL_ENTE' },
    })
    expect(copie.righe).toHaveLength(0)
  })

  it('senza il completamento dell ente il polling si ferma: COPIA_ELABORAZIONE_NON_CONCLUSA', async () => {
    await semina('Accettato')
    const { firDest, carica, copie } = ambiente()
    await expect(carica.execute({ firId: firDest.id, tenantId: T_DEST })).rejects.toMatchObject({
      metadata: { rule: 'COPIA_ELABORAZIONE_NON_CONCLUSA' },
    })
    expect(copie.righe).toHaveLength(0)
  })

  it('il trasportatore e il produttore vedono la copia, la confermano ciascuno per il proprio ruolo, mai in automatico', async () => {
    await semina('Accettato')
    await completamentoAutomatico()
    const dest = ambiente()
    await dest.carica.execute({ firId: dest.firDest.id, tenantId: T_DEST })

    // Trasportatore: la riconciliazione la segnala, non la conferma.
    const trasp = ambiente()
    const aggiornato = await trasp.aggiorna.execute(T_TRASP)
    expect(aggiornato.daConfermare.map(c => c.ruolo)).toEqual(['TRASPORTATORE'])
    expect((await trasp.leggi.execute(trasp.firTrasp.id, T_TRASP)).ruoliDaConfermare).toEqual([
      'TRASPORTATORE',
    ])

    // Conferma: solo il suo ruolo.
    const esito = await trasp.conferma.execute({
      firId: trasp.firTrasp.id,
      tenantId: T_TRASP,
      ruolo: 'TRASPORTATORE',
    })
    expect(esito).toMatchObject({ giaConfermata: false, copia: { stato: 'CONFERMATA' } })
    const dopo = await trasp.aggiorna.execute(T_TRASP)
    expect(dopo.daConfermare).toEqual([])
    expect(trasp.copie.righe[0].stato).toBe('CONFERMATA')

    // Il produttore non ha confermato: per lui la copia e ancora da confermare.
    const prod = ambiente()
    const perProd = await prod.aggiorna.execute(T_PROD)
    expect(perProd.daConfermare.map(c => c.ruolo)).toEqual(['PRODUTTORE'])
  })

  it('la conferma data sul portale (altrove) si legge dall ente e chiude la voce locale', async () => {
    await semina('Accettato')
    await completamentoAutomatico()
    const dest = ambiente()
    const { copia } = await dest.carica.execute({ firId: dest.firDest.id, tenantId: T_DEST })
    const trasp = ambiente()
    await trasp.aggiorna.execute(T_TRASP) // DA_CONFERMARE locale
    // Conferma data all'ente fuori dal nostro flusso (ad esempio dal portale).
    const { copie } = creaClient()
    await copie.confermaCopiaDigitale(
      SITO_TRASP,
      copia.identificativoEnte,
      { ruolo: 'Trasportatore' },
      T_TRASP
    )
    const esito = await trasp.aggiorna.execute(T_TRASP)
    expect(esito.confermateDallEnte).toBe(1)
    expect(trasp.copie.righe[0].stato).toBe('CONFERMATA')
  })

  it('conferma senza una copia resa disponibile: COPIA_NON_DISPONIBILE', async () => {
    await semina('Accettato')
    const { firTrasp, conferma } = ambiente()
    await expect(
      conferma.execute({ firId: firTrasp.id, tenantId: T_TRASP, ruolo: 'TRASPORTATORE' })
    ).rejects.toMatchObject({ metadata: { rule: 'COPIA_NON_DISPONIBILE' } })
  })
})
