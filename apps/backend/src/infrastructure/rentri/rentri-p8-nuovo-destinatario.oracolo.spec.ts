import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { GetAzioniDisponibiliUseCase } from '../../application/rentri/get-azioni-disponibili.use-case'
import { CompletaOperazioneConFirmaUseCase } from '../../application/rentri/completa-operazione-con-firma.use-case'
import { TrasmissioneRentriIncertaError } from './rentri-api.client'
import { RollbackEResetFirRentriUseCase } from '../../application/rentri/rollback-e-reset-fir-rentri.use-case'
import { NuovoDestinatarioRentriUseCase } from '../../application/rentri/nuovo-destinatario-rentri.use-case'
import { AccettaORespingiFIRUseCase } from '../../application/rentri/accetta-o-respingi-fir.use-case'
import { DestinatariSuccessiviInMemoria } from '../../application/rentri/destinatari-successivi.in-memoria'
import { EventiFirRentriInMemoria } from '../../application/rentri/eventi-fir-rentri.in-memoria'
import { SessioniFirmaRentriInMemoria } from '../../application/rentri/sessioni-firma-rentri.in-memoria'
import { FIR, FIRStato } from '../../domain/fir/aggregates/fir.aggregate'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

/**
 * FIR in viaggio P8 contro la fake RENTRI, in-process come le altre `*.oracolo.spec.ts`:
 * - nuovo destinatario: `/azioni` lo propone da `RespintoAccettatoParzialmente`, il corpo e' quello del contratto
 *   (validato dalla fake), il formulario passa a `FirmaDestinatarioSuccessivo` e SOLO ALLORA nasce lo snapshot
 *   locale; il FIR torna IN_TRANSITO;
 * - la firma dei suoi dati: una sola `authorize`, stato `InserimentoAccettazione`;
 * - percorso completo respinto -> nuovo destinatario -> firma -> accettazione del nuovo destinatario
 *   (`FirmaAccettazioneSuccessiva`) -> `Accettato`, con il FIR di nuovo CONSEGNATO;
 * - ente che rifiuta e POST perso: nessuno snapshot finche' l'ente non lo mostra; il reset lo toglie.
 *
 * La macchina degli stati della fake per `destinatario` e' un'ipotesi dedotta dai nomi degli stati
 * (FEDELTA.md §8.7): da verificare sulla demo.
 */
describe('P8 — nuovo destinatario contro la fake RENTRI (in-process)', () => {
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
    const cert = creaCertificatoDiTest('operatore-test-p8')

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

  /** Il trasportatore che ha in carico il rifiuto e indica il nuovo destinatario (CF del tenant mittente). */
  const CF = 'RSSMRA80A01H501U'
  const CF_NUOVO = '01234567890'
  const DEST_ID = 'destinatario-nuovo-p8'
  const DIGEST = Buffer.from('digest-oracolo-p8').toString('base64')
  const TOKEN = 'token-oracolo-p8'
  const CORPO = {
    denominazione: 'Recuperi Nord Srl',
    codice_fiscale: CF_NUOVO,
    indirizzo: { citta: { comune_id: '015146' }, indirizzo: 'Via Roma', civico: '1', cap: '20100' },
  }
  const RISOLTO = {
    destinatarioId: DEST_ID,
    sedeId: 'sede-p8',
    denominazione: 'Recuperi Nord Srl',
    codiceFiscale: CF_NUOVO,
    indirizzo: 'Via Roma 1, 20100 Milano (MI)',
    corpo: CORPO,
  }

  /** FIR del mittente (trasportatore) emesso e legato all'ente. */
  function creaFIRLegato(tenantId: string, numeroFir: string, cfTrasportatore = CF): FIR {
    const fir = FIR.create({
      produttoreId: 'produttore-oracolo-p8',
      trasportatoreId: 'trasportatore-oracolo-p8',
      destinatarioId: 'destinatario-oracolo-p8',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
      trasportatore: {
        ragioneSociale: 'Trasporti di prova SRL',
        partitaIva: '',
        codiceFiscale: cfTrasportatore,
      },
    })
    fir.emetti('FIR-ORACOLO-P8-000001', {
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
    sessioni: SessioniFirmaRentriInMemoria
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
      { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('P8CRED001') } as any,
      client,
      creaRateLimiter().servizio,
      sessioni,
      creaLogger()
    )
    const eventi = new EventiFirRentriInMemoria()
    const destinatari = new DestinatariSuccessiviInMemoria()
    const moduli = { moduliAttivi: jest.fn().mockResolvedValue(['fir', 'rentri']) } as any
    const nuovo = new NuovoDestinatarioRentriUseCase(
      firRepository as any,
      getAzioni,
      client,
      completa,
      eventi,
      creaLogger(),
      sessioni,
      moduli,
      prisma,
      { risolvi: jest.fn().mockResolvedValue(RISOLTO) } as any,
      destinatari
    )
    const accetta = new AccettaORespingiFIRUseCase(
      firRepository as any,
      getAzioni,
      client,
      completa,
      creaLogger()
    )
    const reset = new RollbackEResetFirRentriUseCase(
      firRepository as any,
      getAzioni,
      client,
      sessioni,
      creaLogger(),
      eventi,
      destinatari
    )
    return { completa, nuovo, accetta, reset, eventi, destinatari }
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

  /** Un'azienda con il suo FIR legato e i suoi servizi, sul formulario `numeroFir` gia' seminato nella fake. */
  async function azienda(numeroFir: string, tenantId: string, cf: string) {
    const firRepository = new FIRRepositoryFake()
    const fir = creaFIRLegato(tenantId, numeroFir, cf)
    // Il primo destinatario ha respinto: il FIR e' CONSEGNATO fino a un destinatario successivo.
    fir.applyRentriStato('RespintoAccettatoParzialmente')
    await firRepository.save(fir)
    const client = creaClient()
    const sessioni = new SessioniFirmaRentriInMemoria()
    return {
      fir,
      firRepository,
      client,
      sessioni,
      ...creaServizi(firRepository, client, cf, sessioni),
    }
  }

  async function preparaMittente(numeroFir: string, tenantId: string, stato: string) {
    await seminaFormulario({ numero_fir: numeroFir, stato, identificativo_soggetto: CF })
    return azienda(numeroFir, tenantId, CF)
  }

  const TEMPI = { intervalloPollingMs: 5, attesaMassimaMs: 2000 }

  const storico = async (eventi: EventiFirRentriInMemoria, tenantId: string, firId: string) =>
    (await eventi.elenca(tenantId, firId)).reverse().map(e => [e.operazione, e.esito])

  const statoDellEnte = async (client: RENTRIApiClient, tenantId: string, numeroFir: string) =>
    (await client.leggiStato(tenantId, numeroFir)).stato_formulario

  it('respinto -> nuovo destinatario: corpo del contratto, snapshot SOLO dopo l ente, FIR di nuovo IN_TRANSITO, storico', async () => {
    const tenantId = 'tenant-oracolo-p8-invio'
    const numeroFir = 'BCDFGH00090ZH'
    const { fir, client, nuovo, eventi, destinatari } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    expect(fir.stato).toBe(FIRStato.CONSEGNATO)
    const invia = jest.spyOn(client, 'inviaNuovoDestinatario')
    const completatore = avviaCompletatore()

    try {
      const esito = await nuovo.invia({
        firId: fir.id,
        tenantId,
        destinatarioId: DEST_ID,
        utenteId: 'u-1',
      })

      expect(esito).toMatchObject({
        operazione: 'NuovoDestinatario',
        statoFormulario: 'FirmaDestinatarioSuccessivo',
        destinatarioLocaleCreato: true,
      })
      // Il corpo e' quello del contratto: la fake lo ha validato e accettato.
      expect(invia).toHaveBeenCalledWith(tenantId, numeroFir, CORPO)
      expect(await statoDellEnte(client, tenantId, numeroFir)).toBe('FirmaDestinatarioSuccessivo')
      expect(destinatari.righe).toEqual([
        expect.objectContaining({ ordine: 1, codiceFiscale: CF_NUOVO, annullato: false }),
      ])
      expect(fir.stato).toBe(FIRStato.IN_TRANSITO)
      expect(await storico(eventi, tenantId, fir.id)).toEqual([
        ['NuovoDestinatario', 'INVIATA'],
        ['NuovoDestinatario', 'ACCETTATA'],
      ])
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('Accettato: il nuovo destinatario non e proposto, 409 OPERAZIONE_NON_DISPONIBILE, nessuno snapshot', async () => {
    const tenantId = 'tenant-oracolo-p8-acc'
    const { fir, client, nuovo, destinatari } = await preparaMittente(
      'BCDFGH00091ZH',
      tenantId,
      'Accettato'
    )
    const invia = jest.spyOn(client, 'inviaNuovoDestinatario')

    await expect(
      nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
    ).rejects.toMatchObject({ metadata: { rule: 'OPERAZIONE_NON_DISPONIBILE' } })

    expect(invia).not.toHaveBeenCalled()
    expect(destinatari.righe).toEqual([])
  })

  it('l ente rifiuta il destinatario (esito in errore): 400 RIFIUTATO, RIFIUTATA nello storico, stato invariato, NESSUNO snapshot', async () => {
    const tenantId = 'tenant-oracolo-p8-rif'
    const numeroFir = 'BCDFGH00092ZH'
    const { fir, client, nuovo, eventi, destinatari } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    const completatore = avviaCompletatore(['NuovoDestinatario'])

    try {
      await expect(
        nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
      ).rejects.toMatchObject({ metadata: { rule: 'NUOVO_DESTINATARIO_RENTRI_RIFIUTATO' } })

      expect(await statoDellEnte(client, tenantId, numeroFir)).toBe('RespintoAccettatoParzialmente')
      expect(destinatari.righe).toEqual([])
      expect(fir.stato).toBe(FIRStato.CONSEGNATO)
      expect(await storico(eventi, tenantId, fir.id)).toEqual([
        ['NuovoDestinatario', 'INVIATA'],
        ['NuovoDestinatario', 'RIFIUTATA'],
      ])
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('nuovo destinatario -> firma con UNA authorize -> InserimentoAccettazione', async () => {
    const tenantId = 'tenant-oracolo-p8-firma'
    const numeroFir = 'BCDFGH00093ZH'
    const { fir, client, nuovo, sessioni } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    const completatore = avviaCompletatore()
    agganciaConfermaAutomatica(client)
    const authorize = jest.spyOn(client, 'autorizzaFirmaRemota')

    try {
      await nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
      const firma = await nuovo.firma({ firId: fir.id, tenantId, utenteId: 'u-1', ...TEMPI })

      expect(firma.esito).toBe('COMPLETATA')
      expect(authorize).toHaveBeenCalledTimes(1)
      expect(await statoDellEnte(client, tenantId, numeroFir)).toBe('InserimentoAccettazione')
      expect(fir.stato).toBe(FIRStato.IN_TRANSITO)
      expect(await sessioni.trovaAperta(tenantId, fir.id)).toBeNull()
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('percorso completo: respinto -> nuovo destinatario -> firma -> accettazione del nuovo destinatario -> Accettato', async () => {
    const tenantId = 'tenant-oracolo-p8-mittente'
    const tenantNuovo = 'tenant-oracolo-p8-nuovo'
    const numeroFir = 'BCDFGH00094ZH'
    const mittente = await preparaMittente(numeroFir, tenantId, 'RespintoAccettatoParzialmente')
    // L'azienda del nuovo destinatario ha il suo FIR legato allo stesso formulario (CF = quello indicato).
    const destinatarioNuovo = await azienda(numeroFir, tenantNuovo, CF_NUOVO)
    const completatore = avviaCompletatore()
    agganciaConfermaAutomatica(mittente.client)
    agganciaConfermaAutomatica(destinatarioNuovo.client)

    try {
      await mittente.nuovo.invia({ firId: mittente.fir.id, tenantId, destinatarioId: DEST_ID })
      await mittente.nuovo.firma({ firId: mittente.fir.id, tenantId, ...TEMPI })
      expect(await statoDellEnte(mittente.client, tenantId, numeroFir)).toBe(
        'InserimentoAccettazione'
      )

      // L'accettazione esistente funziona anche come «accettazione successiva» del nuovo destinatario.
      const accettazione = await destinatarioNuovo.accetta.execute({
        firId: destinatarioNuovo.fir.id,
        tenantId: tenantNuovo,
        tipoAccettazione: 'A',
        quantitaAccettataKg: 100,
      })

      expect(accettazione.esitoFirma.esito).toBe('COMPLETATA')
      expect(await statoDellEnte(mittente.client, tenantId, numeroFir)).toBe('Accettato')
      expect(destinatarioNuovo.fir.stato).toBe(FIRStato.CONSEGNATO)
      // Il mittente rilegge lo stato dell'ente: l'esito finale richiude anche il suo FIR.
      mittente.fir.applyRentriStato('Accettato')
      expect(mittente.fir.stato).toBe(FIRStato.CONSEGNATO)
    } finally {
      completatore.ferma()
    }
  }, 90000)

  it('invio perso (esito incerto): nessuno snapshot; «verifica» lo crea quando l ente mostra il destinatario, una volta sola', async () => {
    const tenantId = 'tenant-oracolo-p8-incerto'
    const numeroFir = 'BCDFGH00095ZH'
    const { fir, client, nuovo, eventi, destinatari } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    const completatore = avviaCompletatore()
    // La richiesta arriva all'ente (che la registra) ma la risposta si perde.
    const vero = client.inviaNuovoDestinatario.bind(client)
    jest.spyOn(client, 'inviaNuovoDestinatario').mockImplementationOnce(async (...args) => {
      await vero(...args)
      throw new TrasmissioneRentriIncertaError('NESSUNA_RISPOSTA', undefined, 'nuovo destinatario')
    })

    try {
      await expect(
        nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
      ).rejects.toMatchObject({ metadata: { rule: 'NUOVO_DESTINATARIO_ESITO_INCERTO' } })
      expect(destinatari.righe).toEqual([])
      expect(fir.stato).toBe(FIRStato.CONSEGNATO)

      // Finestra di attesa trascorsa: l'ente mostra il destinatario, la copia locale nasce ora.
      for (const e of eventi.righe) e.createdAt = new Date(Date.now() - 60 * 60 * 1000)
      const r = await nuovo.verifica({ firId: fir.id, tenantId })

      expect(r).toMatchObject({ esito: 'PRESENTE', destinatarioLocaleCreato: true })
      expect(destinatari.righe).toHaveLength(1)
      expect(fir.stato).toBe(FIRStato.IN_TRANSITO)
      expect((await nuovo.verifica({ firId: fir.id, tenantId })).esito).toBe('NIENTE_DA_VERIFICARE')
      expect(destinatari.righe).toHaveLength(1)
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('risposta persa prima dell ente e finestra passata: l invio chiede, confermato un solo destinatario nella fake', async () => {
    const tenantId = 'tenant-oracolo-p8-persa'
    const numeroFir = 'BCDFGH00097ZH'
    const { fir, client, nuovo, eventi, destinatari } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    const completatore = avviaCompletatore()
    // Il POST non arriva all'ente.
    const invia = jest
      .spyOn(client, 'inviaNuovoDestinatario')
      .mockRejectedValueOnce(
        new TrasmissioneRentriIncertaError('NESSUNA_RISPOSTA', undefined, 'nuovo destinatario')
      )
    const comando = { firId: fir.id, tenantId, destinatarioId: DEST_ID }

    try {
      await expect(nuovo.invia(comando)).rejects.toMatchObject({
        metadata: { rule: 'NUOVO_DESTINATARIO_ESITO_INCERTO' },
      })
      await expect(nuovo.invia(comando)).rejects.toMatchObject({
        metadata: { rule: 'NUOVO_DESTINATARIO_IN_VERIFICA' },
      })
      for (const e of eventi.righe) e.createdAt = new Date(Date.now() - 60 * 60 * 1000)

      const domanda = await nuovo.invia(comando).catch(e => e)
      expect(domanda.metadata.rule).toBe('NUOVO_DESTINATARIO_REINVIO_DA_CONFERMARE')
      expect(invia).toHaveBeenCalledTimes(1)

      await nuovo.invia({ ...comando, reinvioConfermato: domanda.metadata.conferma })

      expect(invia).toHaveBeenCalledTimes(2)
      const det = (await client.leggiFormulario(tenantId, numeroFir)) as any
      expect(det.dati_destinazioni_successive).toHaveLength(1)
      expect(destinatari.righe).toHaveLength(1)
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('il reset presso l ente toglie il destinatario non firmato: torna RespintoAccettatoParzialmente e se ne puo indicare un altro', async () => {
    const tenantId = 'tenant-oracolo-p8-reset'
    const numeroFir = 'BCDFGH00096ZH'
    const { fir, client, nuovo, reset, destinatari } = await preparaMittente(
      numeroFir,
      tenantId,
      'RespintoAccettatoParzialmente'
    )
    const completatore = avviaCompletatore()

    try {
      await nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
      expect(await statoDellEnte(client, tenantId, numeroFir)).toBe('FirmaDestinatarioSuccessivo')

      await reset.execute({ firId: fir.id, tenantId, operazione: 'Reset' })

      expect(await statoDellEnte(client, tenantId, numeroFir)).toBe('RespintoAccettatoParzialmente')
      expect(fir.stato).toBe(FIRStato.CONSEGNATO)
      expect(destinatari.righe).toEqual([expect.objectContaining({ ordine: 1, annullato: true })])

      // Un nuovo invio e' di nuovo possibile e prende l'ordine dopo l'annullato.
      await nuovo.invia({ firId: fir.id, tenantId, destinatarioId: DEST_ID })
      expect(destinatari.righe.map(r => [r.ordine, r.annullato])).toEqual([
        [1, true],
        [2, false],
      ])
    } finally {
      completatore.ferma()
    }
  }, 60000)
})
