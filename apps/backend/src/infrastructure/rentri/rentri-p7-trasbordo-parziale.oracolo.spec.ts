import { Observable } from 'rxjs'
import { AxiosResponse } from 'axios'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriAuthService } from './rentri-auth.service'
import { RentriCredentialResolver } from './rentri-credential.resolver'
import { RentriConfig } from './rentri-config'
import { Result } from '../../core/application/result'
import { GetAzioniDisponibiliUseCase } from '../../application/rentri/get-azioni-disponibili.use-case'
import { CompletaOperazioneConFirmaUseCase } from '../../application/rentri/completa-operazione-con-firma.use-case'
import { TrasbordoParzialeRentriUseCase } from '../../application/rentri/trasbordo-parziale-rentri.use-case'
import { TrasbordoParzialeInMemoria } from '../../application/rentri/trasbordo-parziale.in-memoria'
import { EventiFirRentriInMemoria } from '../../application/rentri/eventi-fir-rentri.in-memoria'
import { SessioniFirmaRentriInMemoria } from '../../application/rentri/sessioni-firma-rentri.in-memoria'
import { mappaNuovoFormulario } from '../../application/rentri/mappatura/mappa-nuovo-formulario'
import { CreateFIRCommand } from '../../application/fir/commands/create-fir.command'
import { FIR, TipoTratta } from '../../domain/fir/aggregates/fir.aggregate'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaApp } = require('../../../../../tools/rentri-fake/src/app')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { creaCertificatoDiTest } = require('../../../../../tools/rentri-fake/test/aiuti/certificati')

/**
 * FIR in viaggio P7 contro la fake RENTRI, in-process come le altre `*.oracolo.spec.ts`:
 * - trasbordo parziale: `/azioni` lo propone, il formulario FIGLIO nasce davvero nella fake (corpo di creazione con
 *   `trasbordo_parziale_origine` e SENZA produttore, validato dal contratto) e SOLO DOPO si dichiara sull'origine
 *   (corpo del contratto, validato dalla fake): l'origine passa a `FirmaTrasbordoParziale` e, firmato, torna allo
 *   stato di prima, con il trasbordo nel suo `dati_trasbordi_parziali`;
 * - origine in `Accettato`: il trasbordo non e' proposto, nessun figlio nasce;
 * - l'ente rifiuta il trasbordo: il figlio RESTA nella fake, l'origine no; «Riprova» dichiara lo STESSO figlio e
 *   nella fake c'e' un solo figlio.
 *
 * La macchina degli stati della fake per `trasbordo-parziale` e' un'ipotesi dedotta dai nomi degli stati
 * (FEDELTA.md §8.6): da verificare sulla demo.
 */
describe('P7 — trasbordo parziale contro la fake RENTRI (in-process)', () => {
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
    const cert = creaCertificatoDiTest('operatore-test-p7')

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

  const CF = 'RSSMRA80A01H501U'
  const CF_NUOVO = '01234567890'
  const NUOVO_ID = 'trasportatore-nuovo-p7'
  const DIGEST = Buffer.from('digest-oracolo-p7').toString('base64')
  const TOKEN = 'token-oracolo-p7'
  const TEMPI = { intervalloPollingMs: 5, attesaMassimaMs: 2000 }
  const risolutoreComune = { risolvi: async () => '063049' }
  let contatoreFigli = 0

  const REGISTRO = (nome: string) => ({
    ragioneSociale: nome,
    partitaIVA: '12345678901',
    indirizzo: { via: 'Via Roma', civico: '1', cap: '80100', comune: 'Napoli', provincia: 'NA' },
  })

  class FIRRepositoryFake {
    readonly memoria = new Map<string, FIR>()
    async findById(id: string): Promise<FIR | null> {
      return this.memoria.get(id) ?? null
    }
    async save(fir: FIR): Promise<void> {
      this.memoria.set(fir.id, fir)
    }
  }

  function firOrigine(tenantId: string, numeroFir: string): FIR {
    const fir = FIR.create({
      produttoreId: 'produttore-oracolo-p7',
      trasportatoreId: 'trasportatore-oracolo-p7',
      destinatarioId: 'destinatario-oracolo-p7',
      tenantId,
      rifiuto: { cerCode: '150101', quantita: 100 },
      produttore: { ragioneSociale: 'Produttore Uno SRL', partitaIva: '12345678901' },
      trasportatore: {
        ragioneSociale: 'Trasporti di prova SRL',
        partitaIva: '',
        codiceFiscale: CF,
      },
    })
    fir.emetti('FIR-ORACOLO-P7-000001', {
      firmatario: 'Produttore di prova SRL',
      timestamp: new Date(),
      certificato: 'certificato-di-prova',
    })
    fir.markRENTRISynced(numeroFir)
    return fir
  }

  function seminaFormulario(payload: { numero_fir: string; stato: string }): Promise<unknown> {
    return app.inject({
      method: 'POST',
      url: '/__controllo/formulario',
      payload: { produttore: 'Produttore di prova SRL', identificativo_soggetto: CF, ...payload },
    })
  }

  /**
   * Completa ogni transazione NONBLOCK_PULL aperta: la CREAZIONE del figlio con un numero dell'ente, `/hash` con
   * digest e token, le operazioni di dominio con esito vuoto (in errore se l'operazione e' in `inErrore`).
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
          const creazione = t.richiestaCreazione !== undefined && operazione === undefined
          const errore = operazione !== undefined && inErrore.includes(operazione)
          await app.inject({
            method: 'POST',
            url: '/__controllo/completa-transazione',
            payload: {
              transazione_id: t.id,
              errore,
              validazione: errore ? [{ tipo: 'Errore', codice_messaggio: 'FIR-996' }] : [],
              esito: creazione
                ? { numero_fir: `BCDFGH0009${++contatoreFigli}ZH` }
                : operazione === undefined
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

  /** Simula la conferma dell'utente sul proprio dispositivo al primo 202 osservato. */
  function agganciaConfermaAutomatica(client: RENTRIApiClient): void {
    let confermata = false
    const originale = client.verificaAutorizzazioneFirma.bind(client)
    jest
      .spyOn(client, 'verificaAutorizzazioneFirma')
      .mockImplementation(async (tenant: string, handle: string) => {
        const esito = await originale(tenant, handle)
        if (esito.stato === 'IN_ATTESA' && !confermata) {
          confermata = true
          await app.inject({ method: 'POST', url: `/__controllo/ca-rentri/autorizza/${handle}` })
        }
        return esito
      })
  }

  function creaRateLimiter() {
    const rilascia = jest.fn().mockResolvedValue(undefined)
    const acquisisci = jest.fn().mockResolvedValue({ rilascia })
    return { servizio: { acquisisci } as any }
  }

  /**
   * Un'azienda con il suo FIR d'origine legato, sul formulario `numeroFir` gia' seminato nella fake. La creazione, la
   * emissione e la trasmissione del figlio sono doppi che parlano alla fake con il client VERO e la mappatura VERA.
   */
  async function azienda(numeroFir: string, tenantId: string) {
    const firRepository = new FIRRepositoryFake()
    const origine = firOrigine(tenantId, numeroFir)
    await firRepository.save(origine)
    const client = creaClient()
    const sessioni = new SessioniFirmaRentriInMemoria()
    const trasbordi = new TrasbordoParzialeInMemoria()
    const eventi = new EventiFirRentriInMemoria()
    const prisma: any = {
      tenant: { findUnique: jest.fn().mockResolvedValue({ codiceFiscale: CF }) },
    }
    const getAzioni = new GetAzioniDisponibiliUseCase(
      prisma,
      firRepository as any,
      client,
      creaLogger()
    )
    const completa = new CompletaOperazioneConFirmaUseCase(
      firRepository as any,
      { getCredentialsIdFirmaRemota: jest.fn().mockResolvedValue('P7CRED001') } as any,
      client,
      creaRateLimiter().servizio,
      sessioni,
      creaLogger()
    )
    const anagrafica = {
      id: NUOVO_ID,
      ragioneSociale: 'Trasporti Verdi Srl',
      partitaIVA: { getValue: () => CF_NUOVO },
      codiceFiscale: undefined,
      numeroIscrizione: 'MI/7490',
    }
    const creaFiglio = {
      execute: jest.fn(async (c: CreateFIRCommand) => {
        const figlio = FIR.create({
          produttoreId: c.produttoreId,
          trasportatoreId: c.trasportatoreId,
          destinatarioId: c.destinatarioId,
          tenantId,
          rifiuto: { cerCode: c.rifiuto.cerCode, quantita: c.rifiuto.quantita },
          produttore: origine.produttore ?? undefined,
          trasportatore: { ragioneSociale: anagrafica.ragioneSociale, partitaIva: CF_NUOVO },
          tipoTrattaPrincipale: TipoTratta.TERRESTRE,
        })
        await firRepository.save(figlio)
        // Come il repository vero: il legame nasce con la creazione.
        if (c.trasbordoOrigine) {
          trasbordi.legami.set(figlio.id, { tenantId, ...c.trasbordoOrigine })
        }
        return Result.ok<FIR>(figlio)
      }),
    }
    const emettiFiglio = {
      execute: jest.fn(async (c: { firId: string }) => {
        const figlio = (await firRepository.findById(c.firId)) as FIR
        figlio.emetti(`FIR-FIGLIO-${++contatoreFigli}`, {
          firmatario: 'X',
          timestamp: new Date(),
          certificato: 'c',
        })
        return Result.ok<FIR>(figlio)
      }),
    }
    const sync = {
      execute: jest.fn(async (firId: string, tenant: string) => {
        const figlio = (await firRepository.findById(firId)) as FIR
        const legame = await trasbordi.leggiOrigine(tenant, firId)
        // Corpo VERO: figlio senza produttore, con l'origine; con quantita' e trasporto nasce pronto per la firma.
        const corpo = await mappaNuovoFormulario(
          {
            numIscrSito: 'OP1234ABC000001-AB0001',
            provenienza: 'S',
            tipoTrasporto: 'Terrestre',
            produttore: null,
            trasbordoParzialeOrigine: {
              numeroFirOrigine: legame!.origineNumero,
              produttoreOriginario: {
                denominazione: 'Produttore Uno SRL',
                codiceFiscale: '12345678901',
              },
              causale: legame!.causale,
            },
            destinatario: REGISTRO('Destinatario Due SPA'),
            trasportatori: [
              {
                ragioneSociale: 'Trasporti Verdi Srl',
                partitaIVA: CF_NUOVO,
                numeroIscrizione: 'MI/7490',
              },
            ],
            rifiuto: { cerCode: '150101', wastePhysicalState: 'SOLIDO', wasteDescription: 'Carta' },
            quantita: { valore: figlio.rifiuto.quantita.valore, unitaMisura: 'kg', rinfusa: true },
            datiTrasportoPartenza: {
              conducenteNome: 'Luca',
              conducenteCognome: 'Bianchi',
              targaAutomezzo: 'FG456HI',
              dataOraInizioTrasporto: new Date('2026-11-18T12:00:00Z'),
            },
          },
          risolutoreComune
        )
        const { transazioneId } = await client.creaFormulario(tenant, corpo as never)
        const esito = await client.attendiEsito(tenant, transazioneId, {
          intervalloMs: 5,
          maxTentativi: 400,
        })
        const numero = (esito.esito as { numero_fir?: string } | undefined)?.numero_fir
        if (!numero) return { success: false, error: 'nessun numero', attempts: 1 }
        figlio.markRENTRISynced(numero)
        return { success: true, protocolNumber: numero, attempts: 1 }
      }),
    }
    const useCase = new TrasbordoParzialeRentriUseCase(
      firRepository as any,
      getAzioni,
      client,
      completa,
      eventi,
      creaLogger(),
      sessioni,
      { moduliAttivi: jest.fn().mockResolvedValue(['fir', 'rentri']) } as any,
      prisma,
      { findById: jest.fn().mockResolvedValue(anagrafica) } as any,
      trasbordi,
      creaFiglio as any,
      emettiFiglio as any,
      sync as any,
      { perTenant: jest.fn().mockResolvedValue({ numIscrSito: 'OP1234ABC000001-AB0001' }) } as any
    )
    return {
      origine,
      firRepository,
      client,
      sessioni,
      trasbordi,
      eventi,
      useCase,
      creaFiglio,
      sync,
    }
  }

  const COMANDO = (firId: string, tenantId: string) => ({
    firId,
    tenantId,
    trasportatoreId: NUOVO_ID,
    quantitaTrasbordata: 40,
    causale: ' Guasto al mezzo ',
    utenteId: 'u-1',
    firmatario: 'Mario Rossi',
    ...TEMPI,
  })

  const storico = async (eventi: EventiFirRentriInMemoria, tenantId: string, firId: string) =>
    (await eventi.elenca(tenantId, firId)).reverse().map(e => [e.operazione, e.esito])

  const dettaglio = async (client: RENTRIApiClient, tenantId: string, numero: string) =>
    client.leggiFormulario(tenantId, numero)

  it.each(['InserimentoAccettazione', 'InserimentoTrasportoSuccessivo'])(
    'da %s: figlio creato nella fake (senza produttore, con l origine), POI trasbordo sull origine; firma e ritorno allo stato di prima',
    async partenza => {
      const tenantId = `tenant-oracolo-p7-${partenza}`
      const numeroFir = partenza === 'InserimentoAccettazione' ? 'BCDFGH00070ZH' : 'BCDFGH00070ZB'
      await seminaFormulario({ numero_fir: numeroFir, stato: partenza })
      const a = await azienda(numeroFir, tenantId)
      agganciaConfermaAutomatica(a.client)
      const invia = jest.spyOn(a.client, 'inviaTrasbordoParziale')
      const completatore = avviaCompletatore()

      try {
        const esito = await a.useCase.invia(COMANDO(a.origine.id, tenantId))

        // Il figlio esiste nella fake, nato senza produttore e pronto per la firma del trasportatore.
        const numeroFiglio = esito.figlio.numeroFir
        expect(numeroFiglio).toMatch(/^BCDFGH0009/)
        expect((await a.client.leggiStato(tenantId, numeroFiglio)).stato_formulario).toBe(
          'FirmaTrasportatoreIniziale'
        )
        // Il POST sull'origine e' dopo la creazione del figlio e porta il suo numero e la quantita' residua.
        expect(a.sync.execute.mock.invocationCallOrder[0]).toBeLessThan(
          invia.mock.invocationCallOrder[0]
        )
        expect(invia).toHaveBeenCalledWith(tenantId, numeroFir, {
          numero_fir: numeroFiglio,
          trasportatore: {
            denominazione: 'Trasporti Verdi Srl',
            codice_fiscale: CF_NUOVO,
            numero_iscrizione_albo: 'MI/007490',
          },
          quantita_residua: { valore: 60, unita_misura: 'kg' },
          causale: 'Guasto al mezzo',
        })
        // L'origine e' tornata allo stato di prima (la firma e' passata dal ciclo comune) e mostra il trasbordo firmato.
        expect(esito.firma).toMatchObject({ esito: 'COMPLETATA' })
        expect((await a.client.leggiStato(tenantId, numeroFir)).stato_formulario).toBe(partenza)
        const det = (await dettaglio(a.client, tenantId, numeroFir)) as any
        expect(det.dati_trasbordi_parziali).toEqual([
          expect.objectContaining({
            numero_fir: numeroFiglio,
            dati_firma: expect.objectContaining({ data_firma: expect.any(String) }),
          }),
        ])
        expect(await storico(a.eventi, tenantId, a.origine.id)).toEqual([
          ['TrasbordoParziale', 'INVIATA'],
          ['TrasbordoParziale', 'ACCETTATA'],
          ['AcquisizioneFirmaTrasbordoParziale', 'ACCETTATA'],
        ])
        expect(await a.trasbordi.leggiOrigine(tenantId, esito.figlio.firId)).toMatchObject({
          origineFirId: a.origine.id,
          origineNumero: numeroFir,
        })
      } finally {
        completatore.ferma()
      }
    },
    60000
  )

  it('Accettato: il trasbordo parziale non e proposto (solo in viaggio), 409 OPERAZIONE_NON_DISPONIBILE, nessun figlio, nessun POST', async () => {
    const tenantId = 'tenant-oracolo-p7-acc'
    await seminaFormulario({ numero_fir: 'BCDFGH00071ZH', stato: 'Accettato' })
    const a = await azienda('BCDFGH00071ZH', tenantId)
    const invia = jest.spyOn(a.client, 'inviaTrasbordoParziale')

    await expect(a.useCase.invia(COMANDO(a.origine.id, tenantId))).rejects.toMatchObject({
      metadata: { rule: 'OPERAZIONE_NON_DISPONIBILE' },
    })

    expect(a.creaFiglio.execute).not.toHaveBeenCalled()
    expect(a.sync.execute).not.toHaveBeenCalled()
    expect(invia).not.toHaveBeenCalled()
    expect(await a.eventi.elenca(tenantId, a.origine.id)).toHaveLength(0)
  })

  it('l ente rifiuta il trasbordo: il figlio RESTA nella fake, l origine no; «Riprova» dichiara lo STESSO figlio (un solo figlio nella fake)', async () => {
    const tenantId = 'tenant-oracolo-p7-rif'
    const numeroFir = 'BCDFGH00072ZH'
    await seminaFormulario({ numero_fir: numeroFir, stato: 'InserimentoAccettazione' })
    const a = await azienda(numeroFir, tenantId)
    agganciaConfermaAutomatica(a.client)
    let completatore = avviaCompletatore(['TrasbordoParziale'])

    let figlioFirId = ''
    try {
      await expect(a.useCase.invia(COMANDO(a.origine.id, tenantId))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_RENTRI_RIFIUTATO' },
      })
      const figli = await a.trasbordi.elencaFigli(tenantId, a.origine.id)
      expect(figli).toHaveLength(1)
      figlioFirId = figli[0].firId

      // Nella fake: il figlio c'e', l'origine e' rimasta com'era e non ha alcun trasbordo.
      expect((await a.client.leggiStato(tenantId, numeroFir)).stato_formulario).toBe(
        'InserimentoAccettazione'
      )
      expect(
        ((await dettaglio(a.client, tenantId, numeroFir)) as any).dati_trasbordi_parziali ?? []
      ).toEqual([])
      expect(await storico(a.eventi, tenantId, a.origine.id)).toEqual([
        ['TrasbordoParziale', 'INVIATA'],
        ['TrasbordoParziale', 'RIFIUTATA'],
      ])
    } finally {
      completatore.ferma()
    }

    // Riprova: l'ente ora accetta. Nessun secondo figlio, nessuna seconda creazione.
    completatore = avviaCompletatore()
    try {
      const esito = await a.useCase.riprendi({
        firId: a.origine.id,
        tenantId,
        figlioFirId,
        utenteId: 'u-1',
        firmatario: 'Mario Rossi',
        ...TEMPI,
      })
      expect(esito.figlio.firId).toBe(figlioFirId)
      expect(a.creaFiglio.execute).toHaveBeenCalledTimes(1)
      expect(a.sync.execute).toHaveBeenCalledTimes(1)
      expect(await a.trasbordi.elencaFigli(tenantId, a.origine.id)).toHaveLength(1)
      const det = (await dettaglio(a.client, tenantId, numeroFir)) as any
      expect(det.dati_trasbordi_parziali).toHaveLength(1)
      expect(det.dati_trasbordi_parziali[0].numero_fir).toBe(esito.figlio.numeroFir)
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('risposta persa prima dell ente e finestra passata: «Riprova» chiede, confermato un solo trasbordo nella fake', async () => {
    const tenantId = 'tenant-oracolo-p7-persa'
    const numeroFir = 'BCDFGH00074ZH'
    await seminaFormulario({ numero_fir: numeroFir, stato: 'InserimentoAccettazione' })
    const a = await azienda(numeroFir, tenantId)
    agganciaConfermaAutomatica(a.client)
    // Il POST non arriva all'ente.
    const invia = jest
      .spyOn(a.client, 'inviaTrasbordoParziale')
      .mockRejectedValueOnce(new Error('ECONNRESET'))
    const completatore = avviaCompletatore()

    try {
      await expect(a.useCase.invia(COMANDO(a.origine.id, tenantId))).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_ESITO_INCERTO' },
      })
      const [figlio] = await a.trasbordi.elencaFigli(tenantId, a.origine.id)
      const riprendi = (extra: Record<string, unknown> = {}) =>
        a.useCase.riprendi({
          firId: a.origine.id,
          tenantId,
          figlioFirId: figlio.firId,
          utenteId: 'u-1',
          firmatario: 'Mario Rossi',
          ...TEMPI,
          ...extra,
        })
      await expect(riprendi()).rejects.toMatchObject({
        metadata: { rule: 'TRASBORDO_PARZIALE_IN_VERIFICA' },
      })
      for (const riga of await a.eventi.elenca(tenantId, a.origine.id)) {
        riga.createdAt = new Date(Date.now() - 3600_000)
      }

      const domanda = await riprendi().catch(e => e)
      expect(domanda.metadata.rule).toBe('TRASBORDO_PARZIALE_REINVIO_DA_CONFERMARE')
      expect(invia).toHaveBeenCalledTimes(1)

      await riprendi({ reinvioConfermato: domanda.metadata.conferma })

      expect(invia).toHaveBeenCalledTimes(2)
      const det = (await dettaglio(a.client, tenantId, numeroFir)) as any
      expect(det.dati_trasbordi_parziali).toHaveLength(1)
      expect(await a.trasbordi.elencaFigli(tenantId, a.origine.id)).toHaveLength(1)
    } finally {
      completatore.ferma()
    }
  }, 60000)

  it('due invii concorrenti = UN figlio e UN POST: l altro 409 SESSIONE_FIRMA_IN_CORSO', async () => {
    const tenantId = 'tenant-oracolo-p7-conc'
    await seminaFormulario({ numero_fir: 'BCDFGH00073ZH', stato: 'InserimentoAccettazione' })
    const a = await azienda('BCDFGH00073ZH', tenantId)
    agganciaConfermaAutomatica(a.client)
    const invia = jest.spyOn(a.client, 'inviaTrasbordoParziale')
    const completatore = avviaCompletatore()

    try {
      const esiti = await Promise.allSettled([
        a.useCase.invia(COMANDO(a.origine.id, tenantId)),
        a.useCase.invia(COMANDO(a.origine.id, tenantId)),
      ])
      expect(esiti.filter(e => e.status === 'fulfilled')).toHaveLength(1)
      const rifiutato = esiti.find(e => e.status === 'rejected') as PromiseRejectedResult
      expect(rifiutato.reason).toMatchObject({ metadata: { rule: 'SESSIONE_FIRMA_IN_CORSO' } })
      expect(invia).toHaveBeenCalledTimes(1)
      expect(a.creaFiglio.execute).toHaveBeenCalledTimes(1)
    } finally {
      completatore.ferma()
    }
  }, 60000)
})
