import {
  RENTRIApiClient,
  RentriApiError,
  TrasmissioneRentriIncertaError,
  TransazioneRentriNonTrovataError,
  CertificatoFirmaRemotaNonValidoError,
} from './rentri-api.client'
import { eRichiestaNonPartita } from './esito-incerto.error'
import { of, throwError } from 'rxjs'
import axios, { AxiosResponse } from 'axios'
import { HttpService } from '@nestjs/axios'
import { createServer, AddressInfo } from 'net'
import { createServer as createHttpServer } from 'http'

/** Costruisce un errore axios-like con corpo `application/problem+json`. */
function erroreProblemDetails(
  status: number,
  problema: { title?: string; detail?: string } = {},
  headers: Record<string, string> = {}
) {
  return {
    response: {
      status,
      data: { status, ...problema },
      headers,
    },
  }
}

/**
 * Unit test del client RENTRI: comunicazione HTTP coi doppi (mock di
 * `httpService`/`auth`/`signature`), path/verbi del contratto ufficiale,
 * ciclo NONBLOCK_PULL e resilienza (403/429/423/5xx). La verifica REALE
 * (non mockata) contro la fake fedele al contratto è nei file
 * `*.oracolo.spec.ts` accanto a questo.
 */
describe('RENTRIApiClient', () => {
  let client: RENTRIApiClient
  let mockHttpService: any
  let mockConfig: any
  let mockAuth: any
  let mockSignature: any
  let mockLogger: any
  let mockMetrics: any

  beforeEach(() => {
    mockHttpService = {
      post: jest.fn(),
      get: jest.fn(),
      delete: jest.fn(),
    }

    // Il client opera sempre in modalità live (autenticazione Bearer self-issued).
    mockConfig = {
      baseUrl: 'https://demoapi.rentri.gov.it',
    }

    mockAuth = {
      creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer test-token'),
    }

    mockSignature = {
      buildIntegrityHeaders: jest.fn().mockReturnValue({}),
    }

    mockLogger = {
      setContext: jest.fn(),
      info: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
    }

    mockMetrics = {
      rentriApiRequestDuration: {
        observe: jest.fn(),
      },
      rentriApiErrors: {
        inc: jest.fn(),
      },
      rentriTenantLocked: {
        set: jest.fn(),
      },
    }

    // Directly instantiate the client with mocks (new constructor order)
    client = new RENTRIApiClient(
      mockHttpService,
      mockLogger,
      mockMetrics,
      mockConfig,
      mockAuth,
      mockSignature
    )
  })

  /**
   * Metodi allineati al contratto ufficiale RENTRI (docs/contracts/rentri/formulari.yaml):
   * autenticazione Bearer self-issued + firma di integrità su ogni chiamata.
   */
  describe('creaFormulario', () => {
    it('invia POST sulla radice del servizio (non /formulari) e legge transazione_id e Location da una risposta 202', async () => {
      const mockResponse: AxiosResponse = {
        data: { transazione_id: '9f8b3c1a-1234-4abc-8def-0123456789ab' },
        status: 202,
        statusText: 'Accepted',
        headers: {
          location: '/formulari/v1.0/9f8b3c1a-1234-4abc-8def-0123456789ab/status',
        },
        config: {} as any,
      }
      mockHttpService.post.mockReturnValue(of(mockResponse))

      const dati = { numero_fir: null }
      const risultato = await client.creaFormulario('tenant-1', dati)

      expect(mockHttpService.post).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/',
        dati,
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({
            Authorization: 'Bearer test-token',
          }),
        })
      )
      // Mai /formulari né /trasmissione: la creazione è sulla radice del servizio.
      expect(mockHttpService.post).not.toHaveBeenCalledWith(
        (expect as any).stringContaining('/formulari/v1.0/formulari'),
        (expect as any).anything(),
        (expect as any).anything()
      )
      expect(mockHttpService.post).not.toHaveBeenCalledWith(
        (expect as any).stringContaining('/trasmissione'),
        (expect as any).anything(),
        (expect as any).anything()
      )

      expect(risultato.transazioneId).toBe('9f8b3c1a-1234-4abc-8def-0123456789ab')
      expect(risultato.urlStato).toBe('/formulari/v1.0/9f8b3c1a-1234-4abc-8def-0123456789ab/status')
      expect(mockAuth.creaAuthorizationHeader).toHaveBeenCalledWith('tenant-1')
    })
  })

  /**
   * `cercaFormulari` (`GET /`, formulari.yaml righe 15-172): i due filtri
   * sono mutuamente esclusivi (righe 29, 45), la paginazione è dichiarata
   * come header di richiesta/risposta.
   */
  describe('cercaFormulari', () => {
    it('rifiuta la chiamata (errore locale, nessuna richiesta HTTP) se non è indicato alcun filtro', async () => {
      await expect(client.cercaFormulari('tenant-1', {})).rejects.toThrow(
        /identificativoSoggetto.*numIscrSito|numIscrSito.*identificativoSoggetto/
      )
      expect(mockHttpService.get).not.toHaveBeenCalled()
    })

    it('rifiuta la chiamata (errore locale) se sono indicati entrambi i filtri', async () => {
      await expect(
        client.cercaFormulari('tenant-1', {
          identificativoSoggetto: 'RSSMRA80A01H501U',
          numIscrSito: 'OP1234ABC123456-RM1234',
        })
      ).rejects.toThrow(/mutuamente esclusivi/)
      expect(mockHttpService.get).not.toHaveBeenCalled()
    })

    it('invia GET su / con identificativo_soggetto e la paginazione di default (Paging-Page=1, Paging-PageSize=100)', async () => {
      const mockResponse: AxiosResponse = {
        data: [{ numero_fir: 'BCDFGH00001JK', visibilita_sito_acquisita: false }],
        status: 200,
        statusText: 'OK',
        headers: {
          'paging-page': '1',
          'paging-pagesize': '100',
          'paging-pagecount': '1',
          'paging-totalrecordcount': '1',
        },
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.cercaFormulari('tenant-1', {
        identificativoSoggetto: 'RSSMRA80A01H501U',
      })

      expect(mockHttpService.get).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/?identificativo_soggetto=RSSMRA80A01H501U',
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({
            'Paging-Page': '1',
            'Paging-PageSize': '100',
          }),
        })
      )
      expect(risultato.risultati).toEqual([
        { numero_fir: 'BCDFGH00001JK', visibilita_sito_acquisita: false },
      ])
      expect(risultato.paging).toEqual({
        page: 1,
        pageSize: 100,
        pageCount: 1,
        totalRecordCount: 1,
      })
    })

    it('invia GET su / con num_iscr_sito e la paginazione esplicita indicata dal chiamante', async () => {
      const mockResponse: AxiosResponse = {
        data: [],
        status: 200,
        statusText: 'OK',
        headers: {
          'paging-page': '2',
          'paging-pagesize': '50',
          'paging-pagecount': '3',
          'paging-totalrecordcount': '120',
        },
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.cercaFormulari('tenant-1', {
        numIscrSito: 'OP1234ABC123456-RM1234',
        paging: { page: 2, pageSize: 50 },
      })

      expect(mockHttpService.get).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/?num_iscr_sito=OP1234ABC123456-RM1234',
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({
            'Paging-Page': '2',
            'Paging-PageSize': '50',
          }),
        })
      )
      expect(risultato.paging).toEqual({
        page: 2,
        pageSize: 50,
        pageCount: 3,
        totalRecordCount: 120,
      })
    })
  })

  /**
   * `acquisisciVisibilita`/`rilasciaVisibilita`: il contratto dichiara SOLO
   * `200` immediato per queste due operazioni (formulari.yaml righe 657-703
   * e 2030-2075) — nessun `202`/NONBLOCK_PULL come per `creaFormulario`
   * (l'unica marcata "🔁[ASYNC]" nel `summary`). Verificato qui che il
   * client non tenti alcun polling: una singola risposta 200 basta.
   */
  describe('acquisisciVisibilita', () => {
    it('invia POST su /{numero_fir}/acquisizione-visibilita/{num_iscr_sito} (non /acquisizione/, deprecato) e si risolve su 200 sincrono', async () => {
      const mockResponse: AxiosResponse = {
        data: undefined,
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.post.mockReturnValue(of(mockResponse))

      await client.acquisisciVisibilita(
        'tenant-1',
        'BCDFGH00001JK',
        'OP1234ABC123456-RM1234',
        'correlazione-1'
      )

      expect(mockHttpService.post).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/acquisizione-visibilita/OP1234ABC123456-RM1234',
        {},
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({ Authorization: 'Bearer test-token' }),
        })
      )
      expect(mockHttpService.post).not.toHaveBeenCalledWith(
        (expect as any).stringContaining('/acquisizione/'),
        (expect as any).anything(),
        (expect as any).anything()
      )
    })

    it('403: non ritenta, errore definitivo (nessun incarico sul soggetto/unità locale)', async () => {
      jest.useFakeTimers()
      mockHttpService.post.mockReturnValue(
        throwError(() => erroreProblemDetails(403, { title: 'Operazione non consentita' }))
      )

      const promessa = client.acquisisciVisibilita(
        'tenant-1',
        'BCDFGH00001JK',
        'OP1234ABC123456-RM1234'
      )
      await expect(promessa).rejects.toThrow(RentriApiError)
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
      jest.useRealTimers()
    })
  })

  describe('rilasciaVisibilita', () => {
    it('invia POST su /{numero_fir}/rilascio-visibilita/{num_iscr_sito} (non /respingi, deprecato) e si risolve su 200 sincrono', async () => {
      const mockResponse: AxiosResponse = {
        data: undefined,
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.post.mockReturnValue(of(mockResponse))

      await client.rilasciaVisibilita(
        'tenant-1',
        'BCDFGH00001JK',
        'OP1234ABC123456-RM1234',
        'correlazione-2'
      )

      expect(mockHttpService.post).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/rilascio-visibilita/OP1234ABC123456-RM1234',
        {},
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({ Authorization: 'Bearer test-token' }),
        })
      )
      expect(mockHttpService.post).not.toHaveBeenCalledWith(
        (expect as any).stringContaining('/respingi'),
        (expect as any).anything(),
        (expect as any).anything()
      )
    })

    it('423: non ritenta subito ma applica backoff esponenziale come le altre scritture', async () => {
      jest.useFakeTimers()
      const successResponse: AxiosResponse = {
        data: undefined,
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.post
        .mockReturnValueOnce(
          throwError(() => erroreProblemDetails(423, { title: 'Risorsa bloccata' }))
        )
        .mockReturnValueOnce(of(successResponse))

      const promessa = client.rilasciaVisibilita(
        'tenant-1',
        'BCDFGH00001JK',
        'OP1234ABC123456-RM1234'
      )
      await jest.advanceTimersByTimeAsync(1000)

      await expect(promessa).resolves.toBeUndefined()
      expect(mockHttpService.post).toHaveBeenCalledTimes(2)
      jest.useRealTimers()
    })
  })

  /**
   * I NOMI DEI CAMPI SUL FILO, non la loro forma nel dominio.
   *
   * Il dominio parla camelCase (`tipoAccettazione`), il contratto RENTRI parla
   * snake_case (`tipo_accettazione`, `DatiAccettazioneModel`). La traduzione
   * avviene qui nel client, ed è l'unico punto in cui può rompersi.
   *
   * PERCHÉ SERVE UN TEST DEDICATO: l'oracolo NON può accorgersene. La fake
   * accetta qualunque corpo (limite dichiarato in `rentri-accettazione.oracolo.spec.ts`),
   * quindi una rinomina sbagliata lascerebbe verdi TUTTI i test — unitari e
   * oracolo — e romperebbe solo contro l'ente vero. Peggio ancora: un ente che
   * ignori un campo sconosciuto invece di rifiutarlo applicherebbe un default,
   * e un respingimento diventerebbe un'accettazione senza che nulla protesti.
   *
   * Questi test fissano i nomi al contratto. Se il contratto cambia, vanno
   * cambiati leggendolo — non adattati al codice finché non tornano verdi.
   */
  describe('inviaAccettazione — corpo conforme al contratto', () => {
    const rispostaAccettata = (): AxiosResponse => ({
      data: { transazione_id: 'tx-acc-1' },
      status: 202,
      statusText: 'Accepted',
      headers: { location: '/formulari/v1.0/transazioni/tx-acc-1' },
      config: {} as any,
    })

    it("accettazione intera: invia tipo_accettazione 'A' e quantita_accettata, in snake_case", async () => {
      mockHttpService.post.mockReturnValue(of(rispostaAccettata()))

      await client
        .inviaAccettazione(
          'tenant-1',
          'BCDFGH00001JK',
          {
            tipoAccettazione: 'A',
            dataOraArrivo: '2026-07-27T08:00:00Z',
            quantitaAccettataKg: 100,
          },
          { maxTentativi: 1, intervalloMs: 1 }
        )
        .catch(() => undefined)

      const corpo = mockHttpService.post.mock.calls[0][1] as Record<string, unknown>
      expect(corpo).toEqual(
        (expect as any).objectContaining({
          tipo_accettazione: 'A',
          data_ora_arrivo: '2026-07-27T08:00:00Z',
          quantita_accettata: 100,
        })
      )
      // La forma di dominio non deve MAI finire sul filo.
      expect(Object.keys(corpo)).not.toContain('tipoAccettazione')
      expect(Object.keys(corpo)).not.toContain('quantitaAccettataKg')
    })

    it("respingimento: invia tipo_accettazione 'R' con causale_respingimento e motivo_respingimento", async () => {
      mockHttpService.post.mockReturnValue(of(rispostaAccettata()))

      await client
        .inviaAccettazione(
          'tenant-1',
          'BCDFGH00001JK',
          {
            tipoAccettazione: 'R',
            dataOraArrivo: '2026-07-27T08:00:00Z',
            causaleRespingimento: 'NC',
            motivoRespingimento: 'Rifiuto non conforme alla descrizione',
          },
          { maxTentativi: 1, intervalloMs: 1 }
        )
        .catch(() => undefined)

      const corpo = mockHttpService.post.mock.calls[0][1] as Record<string, unknown>
      expect(corpo).toEqual(
        (expect as any).objectContaining({
          tipo_accettazione: 'R',
          causale_respingimento: 'NC',
          motivo_respingimento: 'Rifiuto non conforme alla descrizione',
        })
      )
      // Un respingimento non dichiara una quantità accettata.
      expect(Object.keys(corpo)).not.toContain('quantita_accettata')
    })

    it("accettazione parziale: 'P' porta sia la quantità sia la motivazione", async () => {
      mockHttpService.post.mockReturnValue(of(rispostaAccettata()))

      await client
        .inviaAccettazione(
          'tenant-1',
          'BCDFGH00001JK',
          {
            tipoAccettazione: 'P',
            dataOraArrivo: '2026-07-27T08:00:00Z',
            quantitaAccettataKg: 60,
            causaleRespingimento: 'IR',
            motivoRespingimento: 'Accettata solo la parte conforme',
          },
          { maxTentativi: 1, intervalloMs: 1 }
        )
        .catch(() => undefined)

      const corpo = mockHttpService.post.mock.calls[0][1] as Record<string, unknown>
      expect(corpo).toEqual(
        (expect as any).objectContaining({
          tipo_accettazione: 'P',
          quantita_accettata: 60,
          causale_respingimento: 'IR',
          motivo_respingimento: 'Accettata solo la parte conforme',
        })
      )
    })
  })

  describe('caricaAllegato — corpo conforme al contratto', () => {
    const rispostaAccettata = (): AxiosResponse => ({
      data: { transazione_id: 'tx-allegato-1' },
      status: 202,
      statusText: 'Accepted',
      headers: { location: '/formulari/v1.0/transazioni/tx-allegato-1' },
      config: {} as any,
    })

    it('invia content_type, nome_file, contenuto e identificativo_soggetto in snake_case su POST /{numero_fir}/allegato', async () => {
      mockHttpService.post.mockReturnValue(of(rispostaAccettata()))

      await client
        .caricaAllegato(
          'tenant-1',
          'BCDFGH00001JK',
          {
            contentType: 'application/pdf',
            nomeFile: 'analisi-chimica.pdf',
            contenutoBase64: 'JVBERi0xLjQK',
            identificativoSoggetto: 'MNZGZN78A01F839X',
          },
          { maxTentativi: 1, intervalloMs: 1 }
        )
        .catch(() => undefined)

      expect(mockHttpService.post).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/allegato',
        expect.anything(),
        expect.anything()
      )

      const corpo = mockHttpService.post.mock.calls[0][1] as Record<string, unknown>
      expect(corpo).toEqual(
        (expect as any).objectContaining({
          content_type: 'application/pdf',
          nome_file: 'analisi-chimica.pdf',
          contenuto: 'JVBERi0xLjQK',
          identificativo_soggetto: 'MNZGZN78A01F839X',
        })
      )
      // La forma di dominio (camelCase) non deve MAI finire sul filo.
      expect(Object.keys(corpo)).not.toContain('contentType')
      expect(Object.keys(corpo)).not.toContain('nomeFile')
      expect(Object.keys(corpo)).not.toContain('contenutoBase64')
      expect(Object.keys(corpo)).not.toContain('identificativoSoggetto')
      // 'descrizione' è deprecato dal contratto: questo client non lo invia mai.
      expect(Object.keys(corpo)).not.toContain('descrizione')
    })
  })

  describe('eliminaAllegato', () => {
    const rispostaAccettata = (): AxiosResponse => ({
      data: { transazione_id: 'tx-elimina-allegato-1' },
      status: 202,
      statusText: 'Accepted',
      headers: { location: '/formulari/v1.0/transazioni/tx-elimina-allegato-1' },
      config: {} as any,
    })

    it('invia DELETE su /{numero_fir}/allegato/{allegato_id}, senza corpo né firma di integrità', async () => {
      mockHttpService.delete.mockReturnValue(of(rispostaAccettata()))

      await client
        .eliminaAllegato('tenant-1', 'BCDFGH00001JK', 42, { maxTentativi: 1, intervalloMs: 1 })
        .catch(() => undefined)

      expect(mockHttpService.delete).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/allegato/42',
        expect.anything()
      )
      // Nessun corpo nel contratto: la firma di integrità (calcolata da post())
      // non ha nulla su cui applicarsi, quindi non deve essere invocata qui.
      expect(mockSignature.buildIntegrityHeaders).not.toHaveBeenCalled()
    })
  })

  describe('scaricaAllegato', () => {
    it('invia GET su /{numero_fir}/allegato/{allegato_id} e mappa DownloadableBaseResponse', async () => {
      const mockResponse: AxiosResponse = {
        data: { nome_file: 'analisi-chimica.pdf', mime: 'application/pdf', content: 'JVBERi0=' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.scaricaAllegato('tenant-1', 'BCDFGH00001JK', 42)

      expect(mockHttpService.get).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/allegato/42',
        expect.anything()
      )
      expect(risultato).toEqual({
        nomeFile: 'analisi-chimica.pdf',
        mime: 'application/pdf',
        contenutoBase64: 'JVBERi0=',
      })
    })
  })

  describe('scaricaPdf', () => {
    it('invia GET su /{numero_fir}/pdf e mappa DownloadableBaseResponse con disponibile:true', async () => {
      const mockResponse: AxiosResponse = {
        data: { nome_file: 'FIR-BCDFGH00001JK.pdf', mime: 'application/pdf', content: 'JVBERi0=' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.scaricaPdf('tenant-1', 'BCDFGH00001JK')

      expect(mockHttpService.get).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK/pdf',
        expect.anything()
      )
      expect(risultato).toEqual({
        disponibile: true,
        nomeFile: 'FIR-BCDFGH00001JK.pdf',
        mime: 'application/pdf',
        contenutoBase64: 'JVBERi0=',
      })
    })

    it('mappa il 204 dichiarato dal contratto (riga 1764) su disponibile:false, mai un errore', async () => {
      const mockResponse: AxiosResponse = {
        data: '',
        status: 204,
        statusText: 'No Content',
        headers: {},
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.scaricaPdf('tenant-1', 'BCDFGH00001JK')

      expect(risultato).toEqual({ disponibile: false })
    })
  })

  describe('leggiFormulario', () => {
    it('invia GET su /{numero_fir} e restituisce il DettaglioFormulario', async () => {
      const mockResponse: AxiosResponse = {
        data: {
          stato_formulario: 'InserimentoQuantita',
          versione: 1,
          data_creazione: '2026-07-25T10:00:00Z',
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }
      mockHttpService.get.mockReturnValue(of(mockResponse))

      const risultato = await client.leggiFormulario('tenant-1', 'BCDFGH00001JK')

      expect(mockHttpService.get).toHaveBeenCalledWith(
        'https://demoapi.rentri.gov.it/formulari/v1.0/BCDFGH00001JK',
        (expect as any).objectContaining({
          headers: (expect as any).objectContaining({
            Authorization: 'Bearer test-token',
          }),
        })
      )
      expect(risultato.stato_formulario).toBe('InserimentoQuantita')
      expect(mockAuth.creaAuthorizationHeader).toHaveBeenCalledWith('tenant-1')
    })
  })

  /**
   * Task 4 (P2): gestione degli errori RENTRI dichiarati dal contratto per
   * `creaFormulario`/`leggiFormulario` (403/429/423/5xx, `ProblemDetails`).
   * Le attese di backoff usano i fake timers di Jest: nessun test aspetta
   * realmente secondi di wall-clock.
   */
  describe('resilienza — creaFormulario/leggiFormulario', () => {
    beforeEach(() => {
      jest.useFakeTimers()
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('403 — non ritenta: un solo tentativo, errore definitivo con title/detail dal ProblemDetails', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() =>
          erroreProblemDetails(403, {
            title: 'Operazione non consentita',
            detail: 'Certificato non riconosciuto',
          })
        )
      )

      const promessa = client.creaFormulario('tenant-1', { dati: 'x' })
      await expect(promessa).rejects.toThrow(RentriApiError)
      await promessa.catch((errore: RentriApiError) => {
        expect(errore.status).toBe(403)
        expect(errore.retryable).toBe(false)
        expect(errore.problemTitle).toBe('Operazione non consentita')
        expect(errore.problemDetail).toBe('Certificato non riconosciuto')
      })

      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it("429 con Retry-After: ritenta rispettando l'header e alla fine riesce", async () => {
      const successResponse: AxiosResponse = {
        data: { transazione_id: 'tx-429' },
        status: 202,
        statusText: 'Accepted',
        headers: { location: '/formulari/v1.0/tx-429/status' },
        config: {} as any,
      }

      mockHttpService.post
        .mockReturnValueOnce(
          throwError(() =>
            erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
          )
        )
        .mockReturnValueOnce(
          throwError(() =>
            erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
          )
        )
        .mockReturnValueOnce(of(successResponse))

      const promessa = client.creaFormulario('tenant-1', { dati: 'x' })
      // Due attese da 5s (Retry-After) prima del successo al 3° tentativo.
      await jest.advanceTimersByTimeAsync(5000)
      await jest.advanceTimersByTimeAsync(5000)

      const risultato = await promessa
      expect(risultato.transazioneId).toBe('tx-429')
      expect(mockHttpService.post).toHaveBeenCalledTimes(3)
    })

    it('423 (risorsa bloccata): ritenta con backoff esponenziale e alla fine riesce', async () => {
      const successResponse: AxiosResponse = {
        data: { transazione_id: 'tx-423' },
        status: 202,
        statusText: 'Accepted',
        headers: { location: '/formulari/v1.0/tx-423/status' },
        config: {} as any,
      }

      mockHttpService.post
        .mockReturnValueOnce(
          throwError(() => erroreProblemDetails(423, { title: 'Risorsa bloccata' }))
        )
        .mockReturnValueOnce(of(successResponse))

      const promessa = client.creaFormulario('tenant-1', { dati: 'x' })
      await jest.advanceTimersByTimeAsync(1000) // backoff esponenziale, 1° tentativo: base 1000ms

      const risultato = await promessa
      expect(risultato.transazioneId).toBe('tx-423')
      expect(mockHttpService.post).toHaveBeenCalledTimes(2)
    })

    it('5xx: ritenta con backoff esponenziale e alla fine riesce', async () => {
      const successResponse: AxiosResponse = {
        data: { stato_formulario: 'InserimentoQuantita' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: {} as any,
      }

      mockHttpService.get
        .mockReturnValueOnce(
          throwError(() => erroreProblemDetails(503, { title: 'Servizio non disponibile' }))
        )
        .mockReturnValueOnce(of(successResponse))

      const promessa = client.leggiFormulario('tenant-1', 'BCDFGH00001JK')
      await jest.advanceTimersByTimeAsync(1000)

      const risultato = await promessa
      expect((risultato as any).stato_formulario).toBe('InserimentoQuantita')
      expect(mockHttpService.get).toHaveBeenCalledTimes(2)
    })

    it('423 (risorsa bloccata): tagga error_type "LOCKED" (non "HTTP"), imposta rentriTenantLocked=1 e lo riporta a 0 al successo (R5 Task 5)', async () => {
      const successResponse: AxiosResponse = {
        data: { transazione_id: 'tx-423-locked' },
        status: 202,
        statusText: 'Accepted',
        headers: { location: '/formulari/v1.0/tx-423-locked/status' },
        config: {} as any,
      }

      mockHttpService.post
        .mockReturnValueOnce(
          throwError(() => erroreProblemDetails(423, { title: 'Risorsa bloccata' }))
        )
        .mockReturnValueOnce(of(successResponse))

      const promessa = client.creaFormulario('tenant-423', { dati: 'x' })
      await jest.advanceTimersByTimeAsync(1000)
      await promessa

      // `error_type: 'LOCKED'` viene dalla classificazione in
      // `gestisciRispostaErroreRentri` (rentri-http-resilienza.ts): è quello
      // che distingue un 423 da un 429/5xx per la regola di allarme
      // (monitoring/alerts/rentri.yml). Il catch di `post()` incrementa
      // separatamente con `error_type: 'HTTP'` PRIMA di propagare l'errore
      // al ciclo di resilienza — comportamento preesistente, non toccato da
      // questo task: qui si verifica solo che la classificazione più
      // specifica sia presente.
      expect(mockMetrics.rentriApiErrors.inc).toHaveBeenCalledWith({
        endpoint: '/formulari (crea)',
        error_type: 'LOCKED',
      })

      const chiamate = mockMetrics.rentriTenantLocked.set.mock.calls
      // Prima chiamata (dal ramo 423): a 1.
      expect(chiamate[0]).toEqual([{ tenant_id: 'tenant-423' }, 1])
      // Ultima chiamata (dalla risposta di successo che segue): a 0.
      expect(chiamate[chiamate.length - 1]).toEqual([{ tenant_id: 'tenant-423' }, 0])
    })

    it('esaurisce i tentativi su un 423 persistente: error_type resta "LOCKED" anche a tentativi esauriti', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() => erroreProblemDetails(423, { title: 'Risorsa bloccata' }))
      )

      const promessa = client.creaFormulario('tenant-423-persistente', { dati: 'x' })
      const assertion = expect(promessa).rejects.toThrow(RentriApiError)
      await jest.runAllTimersAsync()
      await assertion

      expect(mockMetrics.rentriApiErrors.inc).toHaveBeenCalledWith({
        endpoint: '/formulari (crea)',
        error_type: 'LOCKED',
      })
      expect(mockMetrics.rentriTenantLocked.set).toHaveBeenCalledWith(
        { tenant_id: 'tenant-423-persistente' },
        1
      )
    })

    it('esaurisce i tentativi su un 429 persistente: solleva RentriApiError retryable', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() =>
          erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '0' })
        )
      )

      const promessa = client.creaFormulario('tenant-1', { dati: 'x' })
      const assertion = expect(promessa).rejects.toThrow(RentriApiError)
      await jest.runAllTimersAsync()
      await assertion

      await promessa.catch((errore: RentriApiError) => {
        expect(errore.retryable).toBe(true)
        expect(errore.status).toBe(429)
      })

      expect(mockHttpService.post).toHaveBeenCalledTimes(5) // MAX_TENTATIVI_RESILIENZA
    })
  })

  /**
   * La POST di creazione non è idempotente: su 5xx o timeout RENTRI può aver
   * già registrato il FIR, quindi ritentare alla cieca produrrebbe un doppione.
   * 429/423 invece dicono che la richiesta NON è stata elaborata: ritentare
   * resta sicuro.
   */
  describe('creaFormulario: nessun ritentativo cieco', () => {
    beforeEach(() => {
      jest.useFakeTimers()
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('5xx sulla POST: una sola chiamata e TrasmissioneRentriIncertaError HTTP_5XX', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ response: { status: 502 } })))

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('HTTP_5XX')
      expect((errore as TrasmissioneRentriIncertaError).status).toBe(502)
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('inviaAnnotazione (non idempotente): 5xx = una sola POST e esito incerto, mai ritentata', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ response: { status: 503 } })))

      const errore = await client
        .inviaAnnotazione('tenant-1', 'BCDFGH00001ZH', {
          annotazione: 'x',
          identificativo_soggetto: '01234567897',
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).status).toBe(503)
      expect((errore as Error).message).toContain('annotazione')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('inviaSostaTecnica (non idempotente): 5xx = una sola POST e esito incerto, mai ritentata', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ response: { status: 503 } })))

      const errore = await client
        .inviaSostaTecnica('tenant-1', 'BCDFGH00001ZH', {
          luogo_stazionamento: 'Area di servizio',
          data_ora_sospensione: '2026-11-18T10:00:00.000Z',
          data_ora_ripresa: '2026-11-18T12:00:00.000Z',
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).status).toBe(503)
      expect((errore as Error).message).toContain('sosta tecnica')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('inviaTrasbordoTotale (non idempotente): 5xx = una sola POST e esito incerto, mai ritentata', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ response: { status: 503 } })))

      const errore = await client
        .inviaTrasbordoTotale('tenant-1', 'BCDFGH00001ZH', {
          trasportatore: {
            denominazione: 'Trasporti Verdi Srl',
            codice_fiscale: '01234567890',
            tipo_trasporto: 'Terrestre' as const,
          },
          presa_in_carico: {
            data_ora_inizio_trasporto: '2026-11-18T12:00:00.000Z',
            conducente: { nome: 'Luca', cognome: 'Bianchi' },
            targa_automezzo: 'FG456HI',
          },
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).status).toBe(503)
      expect((errore as Error).message).toContain('trasbordo totale')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
      expect(mockHttpService.post.mock.calls[0][0]).toContain('/BCDFGH00001ZH/trasbordo-totale')
    })

    it('inviaTrasbordoParziale (non idempotente): 5xx = una sola POST e esito incerto, mai ritentata', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ response: { status: 503 } })))

      const errore = await client
        .inviaTrasbordoParziale('tenant-1', 'BCDFGH00001ZH', {
          numero_fir: 'BCDFGH00031ZD',
          trasportatore: { denominazione: 'Trasporti Verdi Srl', codice_fiscale: '01234567890' },
          quantita_residua: { valore: 400, unita_misura: 'kg' },
          causale: 'Guasto al mezzo',
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as Error).message).toContain('trasbordo parziale')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
      expect(mockHttpService.post.mock.calls[0][0]).toContain('/BCDFGH00001ZH/trasbordo-parziale')
    })

    it('timeout senza risposta: TrasmissioneRentriIncertaError NESSUNA_RISPOSTA', async () => {
      mockHttpService.post.mockReturnValue(throwError(() => ({ code: 'ECONNABORTED' })))

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('NESSUNA_RISPOSTA')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    describe('connessione mai riuscita: la richiesta non e partita', () => {
      const conCodice = (code: string, extra: Record<string, unknown> = {}) =>
        Object.assign(new Error(`${code} 203.0.113.9:443`), { code, ...extra })
      const crea = () => client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      it.each([
        'ECONNREFUSED',
        'ENOTFOUND',
        'EAI_AGAIN',
        'CERT_HAS_EXPIRED',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'SELF_SIGNED_CERT_IN_CHAIN',
        'ERR_TLS_CERT_ALTNAME_INVALID',
      ])('%s: non partita, non incerta, senza indirizzi nel messaggio', async code => {
        mockHttpService.post.mockReturnValue(throwError(() => conCodice(code)))

        const errore = await crea()

        expect(eRichiestaNonPartita(errore)).toBe(true)
        expect(errore).not.toBeInstanceOf(TrasmissioneRentriIncertaError)
        expect((errore as Error).message).toContain(code)
        expect((errore as Error).message).not.toContain('203.0.113.9')
        expect(mockHttpService.post).toHaveBeenCalledTimes(1)
      })

      it.each(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'EPROTO', 'EHOSTUNREACH'])(
        '%s: resta incerta',
        async code => {
          mockHttpService.post.mockReturnValue(throwError(() => conCodice(code)))

          const errore = await crea()

          expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
          expect(eRichiestaNonPartita(errore)).toBe(false)
        }
      )

      it('dopo un redirect il primo invio e partito: resta incerta', async () => {
        mockHttpService.post.mockReturnValue(
          throwError(() => conCodice('ECONNREFUSED', { request: { _redirectCount: 1 } }))
        )

        expect(await crea()).toBeInstanceOf(TrasmissioneRentriIncertaError)
      })

      it('al secondo tentativo (dopo un 429) resta incerta', async () => {
        jest.spyOn(client as any, 'attendi').mockResolvedValue(undefined)
        mockHttpService.post
          .mockReturnValueOnce(throwError(() => erroreProblemDetails(429)))
          .mockReturnValue(throwError(() => conCodice('ECONNREFUSED')))

        expect(await crea()).toBeInstanceOf(TrasmissioneRentriIncertaError)
        expect(mockHttpService.post).toHaveBeenCalledTimes(2)
      })

      it('con axios vero un 307 verso una porta chiusa: il POST e partito, resta incerta', async () => {
        const chiuso = createServer()
        await new Promise<void>(pronto => chiuso.listen(0, '127.0.0.1', pronto))
        const { port: portaChiusa } = chiuso.address() as AddressInfo
        await new Promise<void>(fatto => chiuso.close(() => fatto()))

        const ricevuti: string[] = []
        const server = createHttpServer((richiesta, risposta) => {
          ricevuti.push(richiesta.method as string)
          richiesta.resume()
          richiesta.on('end', () => {
            risposta.writeHead(307, { Location: `http://127.0.0.1:${portaChiusa}/altrove` })
            risposta.end()
          })
        })
        await new Promise<void>(pronto => server.listen(0, '127.0.0.1', pronto))
        try {
          mockConfig.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
          const http = new HttpService(axios.create({ proxy: false }))
          mockHttpService.post.mockImplementation((...a: Parameters<HttpService['post']>) =>
            http.post(...a)
          )

          const errore = await crea()

          expect(ricevuti).toEqual(['POST'])
          expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
          expect(eRichiestaNonPartita(errore)).toBe(false)
        } finally {
          server.closeAllConnections()
          await new Promise<void>(fatto => server.close(() => fatto()))
        }
      })

      it('con axios vero su una porta locale chiusa: non partita', async () => {
        const server = createServer()
        await new Promise<void>(pronto => server.listen(0, '127.0.0.1', pronto))
        const { port } = server.address() as AddressInfo
        await new Promise<void>(chiuso => server.close(() => chiuso()))
        mockConfig.baseUrl = `http://127.0.0.1:${port}`
        const http = new HttpService(axios.create({ proxy: false }))
        mockHttpService.post.mockImplementation((...a: Parameters<HttpService['post']>) =>
          http.post(...a)
        )

        const errore = await crea()

        expect(eRichiestaNonPartita(errore)).toBe(true)
        expect((errore as Error).message).toContain('ECONNREFUSED')
      })
    })

    it('errore di rentriTenantLocked.set dopo una 2xx → esito della POST conservato', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: { transazione_id: 'tx-1' },
          status: 202,
          statusText: 'Accepted',
          headers: { location: '/formulari/v1.0/tx-1/status' },
          config: {} as any,
        })
      )
      mockMetrics.rentriTenantLocked.set.mockImplementation(() => {
        throw new Error('metriche giu')
      })

      const esito = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(esito).not.toBeInstanceOf(Error)
      expect(esito).toMatchObject({ transazioneId: 'tx-1' })
      expect(mockMetrics.rentriApiErrors.inc).not.toHaveBeenCalled()
    })

    it('202 senza transazione_id: TrasmissioneRentriIncertaError RISPOSTA_SENZA_TRANSAZIONE', async () => {
      mockHttpService.post.mockReturnValue(
        of({ data: {}, status: 202, statusText: 'Accepted', headers: {}, config: {} as any })
      )

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('RISPOSTA_SENZA_TRANSAZIONE')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('creaAuthorizationHeader che fallisce: errore originale rilanciato, POST mai chiamata, non incerta', async () => {
      const originale = new Error('certificato mancante')
      mockAuth.creaAuthorizationHeader.mockRejectedValue(originale)

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBe(originale)
      expect(errore).not.toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect(mockHttpService.post).not.toHaveBeenCalled()
    })

    it('buildIntegrityHeaders che fallisce: errore originale rilanciato, POST mai chiamata', async () => {
      const originale = new Error('chiave di firma assente')
      mockSignature.buildIntegrityHeaders.mockRejectedValue(originale)

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBe(originale)
      expect(mockHttpService.post).not.toHaveBeenCalled()
    })

    it('429 sulla POST si ritenta ancora', async () => {
      mockHttpService.post
        .mockReturnValueOnce(
          throwError(() =>
            erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '0' })
          )
        )
        .mockReturnValueOnce(
          of({
            data: { transazione_id: 't-1' },
            status: 202,
            statusText: 'Accepted',
            headers: { location: '/formulari/v1.0/t-1/status' },
            config: {} as any,
          })
        )

      const promessa = client.creaFormulario('tenant-1', { dati: 'x' })
      await jest.runAllTimersAsync()
      const risultato = await promessa

      expect(mockHttpService.post).toHaveBeenCalledTimes(2)
      expect(risultato.transazioneId).toBe('t-1')
    })

    it('403 sulla POST resta RentriApiError non ritentabile', async () => {
      mockHttpService.post.mockReturnValue(
        throwError(() => erroreProblemDetails(403, { title: 'Operazione non consentita' }))
      )

      const errore = await client.creaFormulario('tenant-1', { dati: 'x' }).catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(RentriApiError)
      expect((errore as RentriApiError).retryable).toBe(false)
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })
  })

  /**
   * Ciclo NONBLOCK_PULL (formulari.yaml righe 2801-2897): `GET /status`
   * risponde 200 senza corpo finché l'elaborazione è in corso e 303 con
   * header `Location` quando l'esito è pronto; `GET /result` risponde 400
   * se interrogato in anticipo. Il client NON deve delegare il follow del
   * redirect all'HTTP client (altrimenti 200 e 303 sarebbero indistinguibili):
   * per questo ogni chiamata a /status verifica esplicitamente `maxRedirects: 0`.
   */
  describe('annotazione: transazione nota anche quando l esito non arriva (R5)', () => {
    const risposta = (status: number, data?: unknown, headers: Record<string, string> = {}) =>
      ({ data, status, statusText: '', headers, config: {} as any }) as AxiosResponse

    it('polling esaurito dopo il 202: esito incerto ESITO_NON_DISPONIBILE con il transazioneId', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, { transazione_id: 'tx-an' })))
      mockHttpService.get.mockReturnValue(of(risposta(200)))

      const errore = await client
        .inviaAnnotazione(
          'tenant-1',
          'BCDFGH00001ZH',
          { annotazione: 'x', identificativo_soggetto: '01234567897' },
          { intervalloMs: 0, maxTentativi: 2 }
        )
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('ESITO_NON_DISPONIBILE')
      expect((errore as TrasmissioneRentriIncertaError).transazioneId).toBe('tx-an')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    const sosta = {
      luogo_stazionamento: 'Area di servizio',
      data_ora_sospensione: '2026-11-18T10:00:00.000Z',
      data_ora_ripresa: '2026-11-18T12:00:00.000Z',
    }

    it('403 su /status dopo il 202: la POST era accettata, esito incerto con la transazione (non un rifiuto)', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, { transazione_id: 'tx-403' })))
      mockHttpService.get.mockReturnValue(of(risposta(403, { title: 'Non consentita' })))

      const errore = await client
        .inviaSostaTecnica('tenant-1', 'BCDFGH00001ZH', sosta, {
          intervalloMs: 0,
          maxTentativi: 2,
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('ESITO_NON_DISPONIBILE')
      expect((errore as TrasmissioneRentriIncertaError).transazioneId).toBe('tx-403')
    })

    it("errore di certificato prima della POST: la richiesta non e' partita", async () => {
      const originale = new Error('certificato scaduto')
      mockAuth.creaAuthorizationHeader.mockRejectedValue(originale)

      const errore = await client
        .inviaSostaTecnica('tenant-1', 'BCDFGH00001ZH', sosta)
        .catch((e: unknown) => e)

      expect(errore).toBe(originale)
      expect(eRichiestaNonPartita(errore)).toBe(true)
      expect(mockHttpService.post).not.toHaveBeenCalled()
    })

    it("nessuna risposta alla POST partita: NON e' marcata come non partita", async () => {
      mockHttpService.post.mockReturnValue(throwError(() => new Error('timeout')))

      const errore = await client
        .inviaSostaTecnica('tenant-1', 'BCDFGH00001ZH', sosta)
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect(eRichiestaNonPartita(errore)).toBe(false)
    })

    it('inviaSostaTecnica: polling esaurito dopo il 202 = ESITO_NON_DISPONIBILE con il transazioneId', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, { transazione_id: 'tx-st' })))
      mockHttpService.get.mockReturnValue(of(risposta(200)))

      const errore = await client
        .inviaSostaTecnica(
          'tenant-1',
          'BCDFGH00001ZH',
          {
            luogo_stazionamento: 'Area di servizio',
            data_ora_sospensione: '2026-11-18T10:00:00.000Z',
            data_ora_ripresa: '2026-11-18T12:00:00.000Z',
          },
          { intervalloMs: 0, maxTentativi: 2 }
        )
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('ESITO_NON_DISPONIBILE')
      expect((errore as TrasmissioneRentriIncertaError).transazioneId).toBe('tx-st')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('inviaTrasbordoTotale: polling esaurito dopo il 202 = ESITO_NON_DISPONIBILE con il transazioneId', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, { transazione_id: 'tx-tt' })))
      mockHttpService.get.mockReturnValue(of(risposta(200)))

      const errore = await client
        .inviaTrasbordoTotale(
          'tenant-1',
          'BCDFGH00001ZH',
          {
            trasportatore: {
              denominazione: 'Trasporti Verdi Srl',
              codice_fiscale: '01234567890',
              tipo_trasporto: 'Terrestre' as const,
            },
            presa_in_carico: {
              data_ora_inizio_trasporto: '2026-11-18T12:00:00.000Z',
              conducente: { nome: 'Luca', cognome: 'Bianchi' },
              targa_automezzo: 'FG456HI',
            },
          },
          { intervalloMs: 0, maxTentativi: 2 }
        )
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('ESITO_NON_DISPONIBILE')
      expect((errore as TrasmissioneRentriIncertaError).transazioneId).toBe('tx-tt')
      expect(mockHttpService.post).toHaveBeenCalledTimes(1)
    })

    it('inviaTrasbordoTotale: 202 senza transazione_id = esito incerto (RISPOSTA_SENZA_TRANSAZIONE)', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, {})))

      const errore = await client
        .inviaTrasbordoTotale('tenant-1', 'BCDFGH00001ZH', {
          trasportatore: {
            denominazione: 'Trasporti Verdi Srl',
            codice_fiscale: '01234567890',
            tipo_trasporto: 'Terrestre' as const,
          },
          presa_in_carico: {
            data_ora_inizio_trasporto: '2026-11-18T12:00:00.000Z',
            conducente: { nome: 'Luca', cognome: 'Bianchi' },
            targa_automezzo: 'FG456HI',
          },
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('RISPOSTA_SENZA_TRANSAZIONE')
    })

    it('inviaTrasbordoParziale: 202 senza transazione_id = esito incerto (RISPOSTA_SENZA_TRANSAZIONE)', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(202, {})))

      const errore = await client
        .inviaTrasbordoParziale('tenant-1', 'BCDFGH00001ZH', {
          numero_fir: 'BCDFGH00031ZD',
          trasportatore: { denominazione: 'Trasporti Verdi Srl', codice_fiscale: '01234567890' },
          quantita_residua: { valore: 400, unita_misura: 'kg' },
          causale: 'Guasto al mezzo',
        })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TrasmissioneRentriIncertaError)
      expect((errore as TrasmissioneRentriIncertaError).causa).toBe('RISPOSTA_SENZA_TRANSAZIONE')
    })

    it('leggiStatoTransazione: in elaborazione, non trovata, o esito pronto', async () => {
      mockHttpService.get.mockReturnValueOnce(of(risposta(200)))
      expect(await client.leggiStatoTransazione('tenant-1', 'tx-1')).toEqual({
        stato: 'IN_ELABORAZIONE',
      })

      mockHttpService.get.mockReturnValueOnce(of(risposta(404)))
      expect(await client.leggiStatoTransazione('tenant-1', 'tx-2')).toEqual({
        stato: 'NON_TROVATA',
      })

      mockHttpService.get
        .mockReturnValueOnce(
          of(risposta(303, undefined, { location: '/formulari/v1.0/tx-3/result' }))
        )
        .mockReturnValueOnce(of(risposta(200, { errore: true, validazione: [] })))
      expect(await client.leggiStatoTransazione('tenant-1', 'tx-3')).toEqual({
        stato: 'COMPLETATA',
        esito: { errore: true, validazione: [] },
      })
    })

    it('leggiStatoTransazione: 303 senza Location e una risposta inattesa con il suo status', async () => {
      mockHttpService.get.mockReturnValueOnce(of(risposta(303)))
      await expect(client.leggiStatoTransazione('tenant-1', 'tx-4')).rejects.toMatchObject({
        name: 'RispostaRentriInattesaError',
        status: 303,
      })
    })
  })

  describe('attendiEsito', () => {
    function statusResponse(status: number, location?: string): AxiosResponse {
      return {
        data: undefined,
        status,
        statusText: '',
        headers: location ? { location } : {},
        config: {} as any,
      }
    }

    function resultResponse(status: number, data?: unknown): AxiosResponse {
      return {
        data,
        status,
        statusText: '',
        headers: {},
        config: {} as any,
      }
    }

    /** Risposta di errore RENTRI (`ProblemDetails`) con header opzionali (es. `Retry-After`). */
    function resultResponseConHeader(
      status: number,
      problema: { title?: string; detail?: string },
      headers: Record<string, string> = {}
    ): AxiosResponse {
      return {
        data: { status, ...problema },
        status,
        statusText: '',
        headers,
        config: {} as any,
      }
    }

    it('404 su /status: TransazioneRentriNonTrovataError con il transazioneId', async () => {
      mockHttpService.get.mockReturnValueOnce(of(statusResponse(404)))

      const errore = await client
        .attendiEsito('tenant-1', 'tx-sconosciuta', { intervalloMs: 0, maxTentativi: 3 })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TransazioneRentriNonTrovataError)
      expect((errore as TransazioneRentriNonTrovataError).transazioneId).toBe('tx-sconosciuta')
      expect(mockHttpService.get).toHaveBeenCalledTimes(1)
    })

    it('404 su /result: TransazioneRentriNonTrovataError con il transazioneId', async () => {
      mockHttpService.get
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-r/result')))
        .mockReturnValueOnce(of(resultResponse(404)))

      const errore = await client
        .attendiEsito('tenant-1', 'tx-r', { intervalloMs: 0, maxTentativi: 3 })
        .catch((e: unknown) => e)

      expect(errore).toBeInstanceOf(TransazioneRentriNonTrovataError)
      expect((errore as TransazioneRentriNonTrovataError).transazioneId).toBe('tx-r')
    })

    it('200 su /status significa "ancora in elaborazione": riprova senza seguire redirect automaticamente', async () => {
      mockHttpService.get
        .mockReturnValueOnce(of(statusResponse(200))) // 1° tentativo: ancora in corso
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-1/result'))) // 2° tentativo: pronto
        .mockReturnValueOnce(of(resultResponse(200, { errore: false, validazione: [] })))

      const esito = await client.attendiEsito('tenant-1', 'tx-1', {
        intervalloMs: 0,
        maxTentativi: 5,
      })

      expect(esito).toEqual({ errore: false, validazione: [] })
      expect(mockHttpService.get).toHaveBeenCalledTimes(3)

      // La richiesta di stato non deve delegare il follow del redirect al
      // client HTTP: deve poter osservare 200 e 303 come stati distinti.
      expect(mockHttpService.get).toHaveBeenNthCalledWith(
        1,
        'https://demoapi.rentri.gov.it/formulari/v1.0/tx-1/status',
        (expect as any).objectContaining({ maxRedirects: 0 })
      )
      expect(mockHttpService.get).toHaveBeenNthCalledWith(
        2,
        'https://demoapi.rentri.gov.it/formulari/v1.0/tx-1/status',
        (expect as any).objectContaining({ maxRedirects: 0 })
      )
    })

    it("303 su /status: segue l'header Location e restituisce l'esito letto da /result", async () => {
      mockHttpService.get
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-2/result')))
        .mockReturnValueOnce(
          of(resultResponse(200, { errore: true, validazione: [{ tipo: 'Errore' }] }))
        )

      const esito = await client.attendiEsito('tenant-1', 'tx-2', {
        intervalloMs: 0,
        maxTentativi: 3,
      })

      expect(esito).toEqual({ errore: true, validazione: [{ tipo: 'Errore' }] })
      expect(mockHttpService.get).toHaveBeenNthCalledWith(
        2,
        'https://demoapi.rentri.gov.it/formulari/v1.0/tx-2/result',
        (expect as any).anything()
      )
      expect(mockAuth.creaAuthorizationHeader).toHaveBeenCalledWith('tenant-1')
    })

    it("400 su /result e' trattato come richiesta anticipata (non errore definitivo): il polling continua", async () => {
      mockHttpService.get
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-3/result')))
        .mockReturnValueOnce(of(resultResponse(400, { title: 'Richiesta non ancora elaborata' })))
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-3/result')))
        .mockReturnValueOnce(of(resultResponse(200, { errore: false, validazione: [] })))

      const esito = await client.attendiEsito('tenant-1', 'tx-3', {
        intervalloMs: 0,
        maxTentativi: 5,
      })

      expect(esito).toEqual({ errore: false, validazione: [] })
      expect(mockHttpService.get).toHaveBeenCalledTimes(4)
    })

    it('supera il numero massimo di tentativi: solleva un errore esplicito (mai un polling infinito)', async () => {
      mockHttpService.get.mockReturnValue(of(statusResponse(200))) // sempre "in elaborazione"

      await expect(
        client.attendiEsito('tenant-1', 'tx-4', { intervalloMs: 0, maxTentativi: 3 })
      ).rejects.toThrow(/tentativi/i)

      expect(mockHttpService.get).toHaveBeenCalledTimes(3)
    })

    it('usa i default di intervallo/tentativi quando le opzioni non sono indicate', async () => {
      mockHttpService.get
        .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-5/result')))
        .mockReturnValueOnce(of(resultResponse(200, { errore: false, validazione: [] })))

      const esito = await client.attendiEsito('tenant-1', 'tx-5')

      expect(esito).toEqual({ errore: false, validazione: [] })
    })

    /**
     * Task 4 (P2): 403/429/423/5xx durante il polling `/status`/`/result`.
     * Qui `httpService.get` risolve (mai un errore axios) perché il client
     * usa `validateStatus: () => true`: la classificazione avviene quindi
     * sullo `status` della risposta, non su un'eccezione.
     */
    describe('resilienza — 403/429/423/5xx durante il polling', () => {
      beforeEach(() => {
        jest.useFakeTimers()
      })

      afterEach(() => {
        jest.useRealTimers()
      })

      it('403 su /status: non ritenta, errore definitivo', async () => {
        mockHttpService.get.mockReturnValue(
          of(resultResponseConHeader(403, { title: 'Operazione non consentita' }))
        )

        const promessa = client.attendiEsito('tenant-1', 'tx-403', {
          intervalloMs: 0,
          maxTentativi: 5,
        })
        await expect(promessa).rejects.toThrow(RentriApiError)
        await promessa.catch((errore: RentriApiError) => {
          expect(errore.retryable).toBe(false)
          expect(errore.status).toBe(403)
        })

        expect(mockHttpService.get).toHaveBeenCalledTimes(1)
      })

      it('429 su /status con Retry-After: ritenta e alla fine legge lo stato pronto', async () => {
        mockHttpService.get
          .mockReturnValueOnce(
            of(resultResponseConHeader(429, { title: 'Troppe richieste' }, { 'retry-after': '5' }))
          )
          .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-429/result')))
          .mockReturnValueOnce(of(resultResponse(200, { errore: false, validazione: [] })))

        const promessa = client.attendiEsito('tenant-1', 'tx-429', {
          intervalloMs: 0,
          maxTentativi: 5,
        })
        await jest.advanceTimersByTimeAsync(5000)

        const esito = await promessa
        expect(esito).toEqual({ errore: false, validazione: [] })
        expect(mockHttpService.get).toHaveBeenCalledTimes(3)
      })

      it("503 su /result: ritenta con backoff esponenziale e alla fine legge l'esito", async () => {
        mockHttpService.get
          .mockReturnValueOnce(of(statusResponse(303, '/formulari/v1.0/tx-503/result')))
          .mockReturnValueOnce(
            of(resultResponseConHeader(503, { title: 'Servizio non disponibile' }))
          )
          .mockReturnValueOnce(of(resultResponse(200, { errore: false, validazione: [] })))

        const promessa = client.attendiEsito('tenant-1', 'tx-503', {
          intervalloMs: 0,
          maxTentativi: 5,
        })
        await jest.advanceTimersByTimeAsync(1000)

        const esito = await promessa
        expect(esito).toEqual({ errore: false, validazione: [] })
        expect(mockHttpService.get).toHaveBeenCalledTimes(3)
      })
    })
  })

  /**
   * R5 Task 2: il limitatore preventivo per-tenant (Task 1) si applica PRIMA
   * di ogni singolo tentativo HTTP, restando un livello DISTINTO dalla
   * resilienza già verificata sopra (403/429/423/5xx) — non deve mai
   * sovrapporsi né alterare l'attesa che il client calcola per un
   * `Retry-After` reale. Qui `rateLimiter` è un doppio che permette di
   * osservare l'interazione fra i due strati senza Redis reale (quello è
   * `rentri-rate-limiter.redis.spec.ts` per il limitatore in isolamento, e
   * `rentri-rate-limiter.oracolo.spec.ts` per la prova end-to-end contro
   * l'oracolo, R5 Task 6).
   */
  describe('limitatore preventivo — separazione dei due strati (R5 Task 2)', () => {
    let mockRateLimiter: any
    let clientConLimitatore: RENTRIApiClient

    beforeEach(() => {
      jest.useFakeTimers()

      mockRateLimiter = {
        acquisisci: jest
          .fn()
          .mockResolvedValue({ rilascia: jest.fn().mockResolvedValue(undefined) }),
      }
      mockMetrics.rentriRateLimiterWaitSeconds = { observe: jest.fn() }

      clientConLimitatore = new RENTRIApiClient(
        mockHttpService,
        mockLogger,
        mockMetrics,
        mockConfig,
        mockAuth,
        mockSignature,
        mockRateLimiter
      )
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('senza rateLimiter (comportamento preesistente): nessuna chiamata a acquisisci, nessuna osservazione della metrica', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: { transazione_id: 'tx-senza-limitatore' },
          status: 202,
          statusText: 'Accepted',
          headers: {},
          config: {} as any,
        })
      )

      await client.creaFormulario('tenant-1', { dati: 'x' })

      expect(mockMetrics.rentriRateLimiterWaitSeconds?.observe).not.toHaveBeenCalled()
    })

    it('con rateLimiter: acquisisce UNA volta per tentativo HTTP riuscito, e rilascia sempre', async () => {
      mockHttpService.post.mockReturnValue(
        of({
          data: { transazione_id: 'tx-con-limitatore' },
          status: 202,
          statusText: 'Accepted',
          headers: {},
          config: {} as any,
        })
      )

      await clientConLimitatore.creaFormulario('tenant-9', { dati: 'x' })

      expect(mockRateLimiter.acquisisci).toHaveBeenCalledTimes(1)
      expect(mockRateLimiter.acquisisci).toHaveBeenCalledWith('tenant-9')
      const permesso = await mockRateLimiter.acquisisci.mock.results[0].value
      expect(permesso.rilascia).toHaveBeenCalledTimes(1)
      expect(mockMetrics.rentriRateLimiterWaitSeconds.observe).toHaveBeenCalledWith(
        { tenant_id: 'tenant-9' },
        expect.any(Number)
      )
    })

    it(
      "con rateLimiter: consuma UNA acquisizione per OGNI tentativo di resilienza, non una sola per l'intera operazione — " +
        'un 429 ritentato due volte deve produrre 3 acquisizioni (una per tentativo), non 1',
      async () => {
        const successResponse: AxiosResponse = {
          data: { transazione_id: 'tx-429-limitatore' },
          status: 202,
          statusText: 'Accepted',
          headers: { location: '/formulari/v1.0/tx-429-limitatore/status' },
          config: {} as any,
        }

        mockHttpService.post
          .mockReturnValueOnce(
            throwError(() =>
              erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
            )
          )
          .mockReturnValueOnce(
            throwError(() =>
              erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
            )
          )
          .mockReturnValueOnce(of(successResponse))

        const promessa = clientConLimitatore.creaFormulario('tenant-9', { dati: 'x' })
        await jest.advanceTimersByTimeAsync(5000)
        await jest.advanceTimersByTimeAsync(5000)
        await promessa

        expect(mockRateLimiter.acquisisci).toHaveBeenCalledTimes(3)
      }
    )

    it(
      "con rateLimiter che risolve ISTANTANEAMENTE (nessun budget da attendere): l'attesa totale resta " +
        'quella del Retry-After reale (5s x 2), MAI più lunga — il limitatore preventivo non deve ' +
        "sommarsi a un ritardo già corretto imposto dall'ente",
      async () => {
        const successResponse: AxiosResponse = {
          data: { transazione_id: 'tx-429-non-raddoppiato' },
          status: 202,
          statusText: 'Accepted',
          headers: { location: '/formulari/v1.0/tx-429-non-raddoppiato/status' },
          config: {} as any,
        }

        mockHttpService.post
          .mockReturnValueOnce(
            throwError(() =>
              erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
            )
          )
          .mockReturnValueOnce(
            throwError(() =>
              erroreProblemDetails(429, { title: 'Troppe richieste' }, { 'retry-after': '5' })
            )
          )
          .mockReturnValueOnce(of(successResponse))

        const promessa = clientConLimitatore.creaFormulario('tenant-9', { dati: 'x' })

        // Esattamente le due attese da 5s del Retry-After bastano: se il
        // limitatore avesse aggiunto un'attesa propria sopra queste, la
        // promessa non si sarebbe ancora risolta a questo punto.
        await jest.advanceTimersByTimeAsync(5000)
        await jest.advanceTimersByTimeAsync(5000)

        const risultato = await promessa
        expect(risultato.transazioneId).toBe('tx-429-non-raddoppiato')
        expect(mockHttpService.post).toHaveBeenCalledTimes(3)
      }
    )
  })

  describe('firmaHashRemoto — percorso e corpo del contratto', () => {
    const rispostaFirma = (): AxiosResponse => ({
      data: { signatures: ['firma-base64'] },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {} as any,
    })
    const richiesta = { credentialsId: 'CRED00001', sad: 'sad-1', digestToSign: 'digest-1' }

    it('firmaHashRemoto chiama POST /ca-rentri/v1.0/signatures/sign-hash', async () => {
      mockHttpService.post.mockReturnValue(of(rispostaFirma()))

      await expect(client.firmaHashRemoto('tenant-1', richiesta)).resolves.toBe('firma-base64')

      expect(mockHttpService.post.mock.calls[0][0]).toBe(
        'https://demoapi.rentri.gov.it/ca-rentri/v1.0/signatures/sign-hash'
      )
    })

    it('firmaHashRemoto manda il corpo di SignatureRequest', async () => {
      mockHttpService.post.mockReturnValue(of(rispostaFirma()))

      await client.firmaHashRemoto('tenant-1', richiesta)

      expect(mockHttpService.post.mock.calls[0][1]).toEqual({
        credentials_id: 'CRED00001',
        sad: 'sad-1',
        hashes: ['digest-1'],
        sign_algo: '1.2.840.10045.4.3.2',
      })
    })
  })

  describe('leggiCertificatoFirmaRemota — CredentialsInfoResponse', () => {
    const rispostaInfo = (data: unknown): AxiosResponse => ({
      data,
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {} as any,
    })

    it('credentials/info: query credentials_id, cert_info=true, certificates=Single', async () => {
      mockHttpService.get.mockReturnValue(
        of(rispostaInfo({ cert: { status: 'Valid', certificates: ['CERT-B64'] } }))
      )

      await client.leggiCertificatoFirmaRemota('tenant-1', 'CRED00001')

      const url = new URL(mockHttpService.get.mock.calls[0][0])
      expect(url.pathname).toBe('/ca-rentri/v1.0/credentials/info')
      expect(url.searchParams.get('credentials_id')).toBe('CRED00001')
      expect(url.searchParams.get('cert_info')).toBe('true')
      expect(url.searchParams.get('certificates')).toBe('Single')
    })

    it('credentials/info: restituisce cert.certificates[0]', async () => {
      mockHttpService.get.mockReturnValue(
        of(rispostaInfo({ cert: { status: 'Valid', certificates: ['CERT-B64', 'ALTRO'] } }))
      )

      await expect(client.leggiCertificatoFirmaRemota('tenant-1', 'CRED00001')).resolves.toBe(
        'CERT-B64'
      )
    })

    it.each([
      ['cert assente', {}],
      ['certificates assente', { cert: { status: 'Valid' } }],
      ['certificates vuoto', { cert: { status: 'Valid', certificates: [] } }],
    ])(
      'credentials/info senza cert.certificates o con array vuoto → errore esplicito (%s)',
      async (_nome, data) => {
        mockHttpService.get.mockReturnValue(of(rispostaInfo(data)))

        await expect(client.leggiCertificatoFirmaRemota('tenant-1', 'CRED00001')).rejects.toThrow(
          /cert\.certificates/
        )
      }
    )

    it('credentials/info con cert.status Expired → errore "Il certificato di firma remota non è valido (stato: Expired)"', async () => {
      mockHttpService.get.mockReturnValue(
        of(rispostaInfo({ cert: { status: 'Expired', certificates: ['CERT-B64'] } }))
      )

      await expect(client.leggiCertificatoFirmaRemota('tenant-1', 'CRED00001')).rejects.toThrow(
        'Il certificato di firma remota non è valido (stato: Expired)'
      )
    })

    it('credentials/info con cert.status Revoked → CertificatoFirmaRemotaNonValidoError tipizzato, con lo stato', async () => {
      mockHttpService.get.mockReturnValue(
        of(rispostaInfo({ cert: { status: 'Revoked', certificates: ['CERT-B64'] } }))
      )

      const errore = await client
        .leggiCertificatoFirmaRemota('tenant-1', 'CRED00001')
        .catch((e: unknown) => e)
      expect(errore).toBeInstanceOf(CertificatoFirmaRemotaNonValidoError)
      expect((errore as CertificatoFirmaRemotaNonValidoError).statoCertificato).toBe('Revoked')
    })
  })

  describe('authorize e authorize-check — semantica del contratto ca-rentri', () => {
    const risposta = (status: number, data: unknown = {}): AxiosResponse => ({
      data,
      status,
      statusText: '',
      headers: {},
      config: {} as any,
    })
    const richiesta = {
      credentialsId: 'CRED00001',
      digestToSign: 'digest-1',
      description: 'Firma del formulario X - operazione ACCETTAZIONE',
    }

    it('authorize senza sad né expires_in è valido: restituisce handle', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(200, { handle: 'h-1' })))

      await expect(client.autorizzaFirmaRemota('tenant-1', richiesta)).resolves.toEqual({
        handle: 'h-1',
      })
    })

    it('authorize con sad ed expires_in: li restituisce', async () => {
      mockHttpService.post.mockReturnValue(
        of(risposta(200, { handle: 'h-1', sad: 'sad-1', expires_in: 60 }))
      )

      await expect(client.autorizzaFirmaRemota('tenant-1', richiesta)).resolves.toEqual({
        handle: 'h-1',
        sad: 'sad-1',
        expiresIn: 60,
      })
    })

    it('authorize senza handle → errore esplicito', async () => {
      mockHttpService.post.mockReturnValue(of(risposta(200, { sad: 'sad-1' })))

      await expect(client.autorizzaFirmaRemota('tenant-1', richiesta)).rejects.toThrow(/handle/)
    })

    it('authorize-check 202 → IN_ATTESA', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(202, { handle: 'h-1' })))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).resolves.toEqual({
        stato: 'IN_ATTESA',
      })
    })

    it('authorize-check 200 → AUTORIZZATA con sad dal corpo', async () => {
      mockHttpService.get.mockReturnValue(
        of(risposta(200, { handle: 'h-1', sad: 'sad-9', expires_in: 60 }))
      )

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).resolves.toEqual({
        stato: 'AUTORIZZATA',
        sad: 'sad-9',
        expiresIn: 60,
      })
    })

    it('authorize-check 200 senza sad → errore esplicito', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(200, { handle: 'h-1' })))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).rejects.toThrow(/sad/)
    })

    it('authorize-check 400 → SCADUTA', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(400)))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).resolves.toEqual({
        stato: 'SCADUTA',
      })
    })

    it('authorize-check 403 → RIFIUTATA', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(403)))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).resolves.toEqual({
        stato: 'RIFIUTATA',
      })
    })

    it('authorize-check 400 con ProblemDetails → SCADUTA con dettaglioEnte (title, detail, model_state)', async () => {
      mockHttpService.get.mockReturnValue(
        of(
          risposta(400, {
            title: 'Autorizzazione scaduta',
            detail: 'Il tempo per confermare è terminato',
            model_state: { handle: ['non più valido'] },
          })
        )
      )

      const esito = await client.verificaAutorizzazioneFirma('tenant-1', 'h-1')

      expect(esito.stato).toBe('SCADUTA')
      const dettaglio = (esito as { dettaglioEnte?: string }).dettaglioEnte
      expect(dettaglio).toContain('Autorizzazione scaduta')
      expect(dettaglio).toContain('Il tempo per confermare è terminato')
      expect(dettaglio).toContain('non più valido')
    })

    it('authorize-check 403 con ProblemDetails → RIFIUTATA con dettaglioEnte', async () => {
      mockHttpService.get.mockReturnValue(
        of(risposta(403, { title: 'Operazione non consentita', detail: 'Credenziali non attive' }))
      )

      const esito = await client.verificaAutorizzazioneFirma('tenant-1', 'h-1')

      expect(esito.stato).toBe('RIFIUTATA')
      const dettaglio = (esito as { dettaglioEnte?: string }).dettaglioEnte
      expect(dettaglio).toContain('Operazione non consentita')
      expect(dettaglio).toContain('Credenziali non attive')
    })

    it('authorize-check 400 e 403 senza corpo → nessun dettaglioEnte', async () => {
      mockHttpService.get.mockReturnValueOnce(of(risposta(400)))
      mockHttpService.get.mockReturnValueOnce(of(risposta(403)))

      const scaduta = await client.verificaAutorizzazioneFirma('tenant-1', 'h-1')
      const rifiutata = await client.verificaAutorizzazioneFirma('tenant-1', 'h-1')

      expect(scaduta).toEqual({ stato: 'SCADUTA' })
      expect(rifiutata).toEqual({ stato: 'RIFIUTATA' })
      expect('dettaglioEnte' in scaduta).toBe(false)
    })

    it('authorize-check 422 → errore notifica non inviata', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(422)))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).rejects.toThrow(
        'La notifica al dispositivo per la firma non è stata inviata'
      )
    })

    it('authorize-check 410 non è più un esito: cade nella gestione generica', async () => {
      mockHttpService.get.mockReturnValue(of(risposta(410)))

      await expect(client.verificaAutorizzazioneFirma('tenant-1', 'h-1')).rejects.toThrow(/410/)
    })
  })
})
