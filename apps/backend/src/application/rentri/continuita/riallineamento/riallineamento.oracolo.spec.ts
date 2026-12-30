import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RENTRIApiClient } from '../../../../infrastructure/rentri/rentri-api.client'
import { RentriAuthService } from '../../../../infrastructure/rentri/rentri-auth.service'
import { RentriCredentialResolver } from '../../../../infrastructure/rentri/rentri-credential.resolver'
import { RentriConfig } from '../../../../infrastructure/rentri/rentri-config'
import { RentriRiallineamentoJob } from '../../../../infrastructure/jobs/rentri-riallineamento.job'
import type { ServizioRentri, StatoEnte } from '../../../../domain/rentri/continuita/codici'
import { EseguiVoceUseCase } from './esegui-voce.use-case'
import { creaEsecutori, type PorteRiallineamento, type StatoFirDigitale } from './esecutori'
import type {
  ChiusuraVoce,
  EsitoScrittura,
  ErroreVoce,
  VoceEsecuzione,
} from './esecuzione-riallineamento.repository'
import { MAX_TENTATIVI_VOCE } from './esecuzione-riallineamento.repository'
import { PorteRiallineamentoRentri } from './porte-riallineamento'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  creaCertificatoDiTest,
} = require('../../../../../../../tools/rentri-fake/test/aiuti/certificati') // eslint-disable-line @typescript-eslint/no-var-requires

/**
 * K8b: l'esecuzione del riallineamento contro la fake RENTRI (`tools/rentri-fake`, in-process), col client REALE
 * (firma, resilienza, 404) e `PorteRiallineamentoRentri.formularioPressoEnte` vera. Sono doppi: lo stato delle voci
 * (un archivio in memoria con la stessa semantica del lock: presa in carico atomica, possesso del lock, scadenza) e
 * le letture/scritture sul FIR (il Postgres vero lo copre `esegui-voce.postgres.spec.ts`). Il job e' quello vero.
 */
const T = 'azienda-k8b'
const NUMERO = 'BCDFGH00001JK'

type Riga = VoceEsecuzione & {
  motivoChiusura: string | null
  ultimoErroreCodice: string | null
}

class ArchivioVoci {
  readonly voci = new Map<string, Riga>()
  private n = 0

  aggiungi(tipo: VoceEsecuzione['tipo'], oggettoId: string): string {
    const id = `voce-${++this.n}`
    this.voci.set(id, {
      id,
      tenantId: T,
      periodoId: 'p1',
      tipo,
      oggettoTipo: tipo === 'TRASMISSIONE_REGISTRO' ? 'REGISTRO' : 'FIR',
      oggettoId,
      stato: 'DA_FARE',
      scadenza: null,
      tentativi: 0,
      bloccataFino: null,
      riferimento: null,
      motivoChiusura: null,
      ultimoErroreCodice: null,
    })
    return id
  }

  private aperta(r: Riga, adesso = new Date()): boolean {
    return (
      r.stato === 'DA_FARE' ||
      (r.stato === 'IN_CORSO' && (!r.bloccataFino || r.bloccataFino < adesso))
    )
  }

  // --- stessa interfaccia di EsecuzioneRiallineamentoRepository ---
  async tenantConVociAperte(adesso: Date): Promise<string[]> {
    return (await this.vociAperte(T, adesso)).length > 0 ? [T] : []
  }
  async tenantConElenchiDaRigenerare(): Promise<string[]> {
    return []
  }
  async periodiChiusiSenzaElenco(): Promise<string[]> {
    return []
  }
  async vociAperte(_t: string, adesso: Date): Promise<VoceEsecuzione[]> {
    return [...this.voci.values()]
      .filter(
        r => this.aperta(r, adesso) || (r.stato === 'IN_ERRORE' && r.tipo === 'COPIA_CARTACEA')
      )
      .map(r => ({ ...r }))
  }
  async prendiInCarico(_t: string, id: string, durataMs: number): Promise<Date | null> {
    const r = this.voci.get(id)
    if (!r || !this.aperta(r)) return null
    r.stato = 'IN_CORSO'
    r.bloccataFino = new Date(Date.now() + durataMs)
    return r.bloccataFino
  }
  private nostra(id: string, lock: Date): Riga | null {
    const r = this.voci.get(id)
    return r && r.stato === 'IN_CORSO' && r.bloccataFino?.getTime() === lock.getTime() ? r : null
  }
  async chiudi(_t: string, id: string, lock: Date, c: ChiusuraVoce): Promise<EsitoScrittura> {
    const r = this.nostra(id, lock)
    if (!r) return 'PERSA'
    r.stato = c.stato
    r.motivoChiusura = c.motivo
    r.bloccataFino = null
    return 'SCRITTA'
  }
  async registraErrore(_t: string, id: string, lock: Date, e: ErroreVoce) {
    const r = this.nostra(id, lock)
    if (!r) return { esito: 'PERSA' as const, stato: null }
    r.tentativi++
    r.stato = e.definitivo || r.tentativi >= MAX_TENTATIVI_VOCE ? 'IN_ERRORE' : 'DA_FARE'
    r.ultimoErroreCodice = e.codice
    r.bloccataFino = null
    return { esito: 'SCRITTA' as const, stato: r.stato }
  }
  async rilascia(_t: string, id: string, lock: Date): Promise<EsitoScrittura> {
    const r = this.nostra(id, lock)
    if (!r) return 'PERSA'
    r.stato = 'DA_FARE'
    r.bloccataFino = null
    return 'SCRITTA'
  }
  async chiudiLocale(_t: string, id: string, c: ChiusuraVoce): Promise<EsitoScrittura> {
    const r = this.voci.get(id)
    if (!r || !['DA_FARE', 'IN_ERRORE'].includes(r.stato)) return 'PERSA'
    r.stato = c.stato
    r.motivoChiusura = c.motivo
    return 'SCRITTA'
  }
}

describe('Riallineamento RENTRI contro la fake (K8b, oracolo)', () => {
  let app: any
  let richiesteAllEnte: number

  beforeAll(async () => {
    app = creaApp()
    await app.ready()
  })
  afterAll(async () => {
    await app.close()
  })

  let archivio: ArchivioVoci
  let firLocali: Map<string, StatoFirDigitale>
  let adozioni: Array<{ firId: string; numero: string }>
  let stato: Partial<Record<ServizioRentri, StatoEnte>>

  beforeEach(async () => {
    await app.inject({ method: 'POST', url: '/__controllo/azzera' })
    richiesteAllEnte = 0
    archivio = new ArchivioVoci()
    firLocali = new Map()
    adozioni = []
    stato = {}
  })

  function creaClientReale(): RENTRIApiClient {
    const cert = creaCertificatoDiTest('operatore-test')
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
    const logger: any = {
      setContext: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }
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
      rentriRateLimiterWaitSeconds: { observe: jest.fn() },
    }

    const httpService: any = {
      post: (url: string, body: unknown, opts: { headers: Record<string, string> }) =>
        new Observable<AxiosResponse>(subscriber => {
          const path = new URL(url).pathname
          richiesteAllEnte++
          app
            .inject({ method: 'POST', url: path, headers: opts.headers, payload: body as any })
            .then((risposta: any) => emetti(subscriber, risposta, undefined))
            .catch((errore: unknown) => subscriber.error(errore))
        }),
      get: (
        url: string,
        opts: { headers: Record<string, string>; validateStatus?: (status: number) => boolean }
      ) =>
        new Observable<AxiosResponse>(subscriber => {
          const path = new URL(url).pathname
          richiesteAllEnte++
          app
            .inject({ method: 'GET', url: path, headers: opts.headers })
            .then((risposta: any) => emetti(subscriber, risposta, opts.validateStatus))
            .catch((errore: unknown) => subscriber.error(errore))
        }),
    }

    // Nessun rate limiter iniettato: quel livello è già verificato sotto
    // carico reale in `rentri-rate-limiter.oracolo.spec.ts` (Step 1) e
    // `rentri-api.client.resilienza.oracolo.spec.ts` (Step 2) — qui
    // l'oggetto in prova è la riconciliazione, non il limitatore.
    return new RENTRIApiClient(httpService, logger, metrics, config, auth, signature as any)
  }

  function emetti(
    subscriber: {
      next: (r: AxiosResponse) => void
      error: (e: unknown) => void
      complete: () => void
    },
    risposta: any,
    validateStatus?: (status: number) => boolean
  ): void {
    const risposaAdattata: AxiosResponse = {
      data: risposta.payload ? risposta.json() : undefined,
      status: risposta.statusCode,
      statusText: '',
      headers: risposta.headers as Record<string, string>,
      config: {} as any,
    }
    const okComunque = validateStatus?.(risposaAdattata.status) ?? false
    if (risposaAdattata.status >= 400 && !okComunque) {
      const errore: any = new Error(`Richiesta fallita con status ${risposaAdattata.status}`)
      errore.response = risposaAdattata
      subscriber.error(errore)
      return
    }
    subscriber.next(risposaAdattata)
    subscriber.complete()
  }

  function creaPorte(): PorteRiallineamento {
    const client = creaClientReale()
    const porte = new PorteRiallineamentoRentri(
      {} as never,
      client,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    )
    // Solo il lato Postgres e' un doppio: `formularioPressoEnte` e' quello vero, sul client vero.
    return Object.assign(porte, {
      leggiFirDigitale: async (_t: string, firId: string) => firLocali.get(firId) ?? null,
      firAnnullato: async (_t: string, firId: string) =>
        firLocali.get(firId)?.status === 'CANCELLED',
      copiaCartaceaRegistrata: async () => false,
      adottaFormulario: async (_t: string, firId: string, numero: string) => {
        adozioni.push({ firId, numero })
        return true
      },
    })
  }

  function costruisciJob(opzioniPorte?: PorteRiallineamento) {
    const porte = opzioniPorte ?? creaPorte()
    const esegui = new EseguiVoceUseCase(archivio as never, porte, creaEsecutori(porte), 60_000)
    const disponibilita = {
      leggiStato: jest.fn(async (s: ServizioRentri) => ({
        stato: stato[s] ?? 'OPERATIVO',
        dal: new Date(Date.now() - 3_600_000),
      })),
    }
    return new RentriRiallineamentoJob(
      archivio as never,
      esegui,
      {
        execute: jest.fn(),
        ricostruisciPerAnnulliMancanti: jest.fn().mockResolvedValue([]),
      } as never,
      { perTenant: jest.fn().mockResolvedValue(null) } as never,
      { tenantConModulo: jest.fn(async (ids: string[]) => new Set(ids)) } as never,
      disponibilita as never
    )
  }

  const firIncerto = (o: Partial<StatoFirDigitale> = {}): StatoFirDigitale => ({
    status: 'AWAITING_CARRIER',
    syncStatus: 'PERMANENTLY_FAILED',
    numeroFir: null,
    numeroProposto: null,
    modalita: 'AUTOMATICA',
    transazioneInAttesa: null,
    syncAvviatoAt: null,
    erroreCodice: 'RENTRI_TRASMISSIONE_INCERTA',
    numeroVidimato: NUMERO,
    ...o,
  })

  const seminaFormulario = (numero_fir: string) =>
    app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: {
        numero_fir,
        stato: 'Accettato',
        produttore: 'Produttore SRL',
        identificativo_soggetto: '12345678901',
      },
    })

  it("ente giu: nessuna voce toccata e nessuna richiesta all'ente", async () => {
    await app.inject({
      method: 'POST',
      url: '/__controllo/guasto',
      payload: { stato: 503, volte: -1 },
    })
    stato = { FORMULARI: 'NON_DISPONIBILE', DATI_REGISTRI: 'NON_DISPONIBILE' }
    firLocali.set('f1', firIncerto())
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    const v = archivio.voci.get(id) as Riga
    expect([v.stato, v.tentativi]).toEqual(['DA_FARE', 0])
    expect(richiesteAllEnte).toBe(0)
    expect(adozioni).toHaveLength(0)
  })

  it('ente in ripresa: ancora nessuna chiamata; poi operativo: la voce parte', async () => {
    stato = { FORMULARI: 'IN_RIPRESA' }
    await seminaFormulario(NUMERO)
    firLocali.set('f1', firIncerto())
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    const job = costruisciJob()
    await job.giro()
    expect(richiesteAllEnte).toBe(0)
    expect(archivio.voci.get(id)?.stato).toBe('DA_FARE')
    stato = {}
    await job.giro()
    expect(archivio.voci.get(id)?.stato).toBe('FATTA')
  })

  it('ente tornato, due giri concorrenti (due istanze del job): il formulario si adotta una sola volta', async () => {
    await seminaFormulario(NUMERO)
    firLocali.set('f1', firIncerto())
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    const a = costruisciJob()
    const b = costruisciJob()
    await Promise.all([a.giro(), b.giro()])
    expect(adozioni).toEqual([{ firId: 'f1', numero: NUMERO }])
    const v = archivio.voci.get(id) as Riga
    expect(v.stato).toBe('FATTA')
    expect(v.motivoChiusura).toMatch(/adottato/)
    // Un altro giro non rifa nulla.
    await a.giro()
    expect(adozioni).toHaveLength(1)
  })

  it('esito incerto: la ricerca trova il formulario creato (ma di cui non e arrivata la risposta) e lo adotta, nessun doppione', async () => {
    // La POST era arrivata all'ente (il formulario esiste) ma la risposta si e persa: il FIR e INCERTA.
    await seminaFormulario(NUMERO)
    firLocali.set('f1', firIncerto({ erroreCodice: 'RENTRI_TRASMISSIONE_INCERTA' }))
    archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    expect(adozioni).toHaveLength(1)
  })

  it("l'ente non ha il formulario (404): IN_ERRORE per una persona, nessuna adozione e nessuna nuova creazione", async () => {
    firLocali.set('f1', firIncerto())
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    const v = archivio.voci.get(id) as Riga
    expect([v.stato, v.ultimoErroreCodice]).toEqual(['IN_ERRORE', 'RENTRI_FORMULARIO_NON_TROVATO'])
    expect(adozioni).toHaveLength(0)
  })

  it("I5: FIR annullato in locale con esito incerto e formulario presente presso l'ente: IN_ERRORE, mai adozione", async () => {
    await seminaFormulario(NUMERO)
    firLocali.set('f1', firIncerto({ status: 'CANCELLED' }))
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    const v = archivio.voci.get(id) as Riga
    expect([v.stato, v.ultimoErroreCodice]).toEqual([
      'IN_ERRORE',
      'RENTRI_FORMULARIO_PRESENTE_FIR_ANNULLATO',
    ])
    expect(adozioni).toHaveLength(0)
  })

  it('I5: FIR annullato con esito incerto e formulario assente: NON_DOVUTA', async () => {
    firLocali.set('f1', firIncerto({ status: 'CANCELLED' }))
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    expect(archivio.voci.get(id)?.stato).toBe('NON_DOVUTA')
  })

  it("dato gia presente (FIR legato, p.es. dal portale): FATTA_ALTROVE, senza chiamare l'ente", async () => {
    firLocali.set('f1', firIncerto({ syncStatus: 'SYNCED', erroreCodice: null, numeroFir: NUMERO }))
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    expect(archivio.voci.get(id)?.stato).toBe('FATTA_ALTROVE')
    expect(richiesteAllEnte).toBe(0)
  })

  it('numero diverso da quello vidimato: IN_ERRORE con RENTRI_NUMERO_FIR_DIVERSO', async () => {
    firLocali.set(
      'f1',
      firIncerto({ erroreCodice: 'RENTRI_NUMERO_FIR_DIVERSO', numeroFir: 'ALTRO 999999/24 ZZ9' })
    )
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    await costruisciJob().giro()
    const v = archivio.voci.get(id) as Riga
    expect([v.stato, v.ultimoErroreCodice]).toEqual(['IN_ERRORE', 'RENTRI_NUMERO_FIR_DIVERSO'])
    expect(richiesteAllEnte).toBe(0)
  })

  it('worker interrotto a meta: la voce IN_CORSO si riprende dopo la scadenza del lock', async () => {
    await seminaFormulario(NUMERO)
    firLocali.set('f1', firIncerto())
    const id = archivio.aggiungi('FIR_DIGITALE_DA_VERIFICARE', 'f1')
    // Un worker prende la voce e muore: IN_CORSO con il lock ancora valido.
    await archivio.prendiInCarico(T, id, 60_000)
    const job = costruisciJob()
    await job.giro()
    expect(archivio.voci.get(id)?.stato).toBe('IN_CORSO') // lock valido: nessuno la tocca
    expect(adozioni).toHaveLength(0)
    ;(archivio.voci.get(id) as Riga).bloccataFino = new Date(Date.now() - 1_000)
    await job.giro()
    expect(archivio.voci.get(id)?.stato).toBe('FATTA')
    expect(adozioni).toHaveLength(1)
  })

  it('le voci a gesto (annullo, pericoloso cartaceo, copia) non partono mai, nemmeno a ente operativo', async () => {
    const ids = [
      archivio.aggiungi('NUMERO_DA_ANNULLARE', 'f1'),
      archivio.aggiungi('TRASMISSIONE_PERICOLOSO', 'f2'),
      archivio.aggiungi('COPIA_CARTACEA', 'f3'),
    ]
    await costruisciJob().giro()
    for (const id of ids) expect(archivio.voci.get(id)?.stato).toBe('DA_FARE')
    expect(richiesteAllEnte).toBe(0)
  })
})
