import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { of, throwError } from 'rxjs'
import { PollingNonConclusoError } from './polling-non-concluso.error'
import { RENTRIApiClient } from './rentri-api.client'
import { RentriRegistriClient, EsitoRentriNonDisponibileError } from './rentri-registri.client'
import { RentriAnagraficheClient } from './rentri-anagrafiche.client'
import { RentriCodificheClient } from './codifiche/rentri-codifiche.client'
import { RentriXfirClient, XfirPollingScadutoError } from './xfir/rentri-xfir.client'
import { traduciErroreEnte } from '../../api/rentri/traduci-errore-ente'

/**
 * Transazione, handle, numero FIR e URL non devono finire in messaggi d'errore, log o label delle metriche
 * (dati dell'azienda, cardinalita' delle serie Prometheus). Il polling esaurito e' tipizzato.
 */
describe('Client RENTRI: polling tipizzato e path a template', () => {
  const FIR = 'BCDFG000001BC'
  const ALLEGATO = 'allegato-segreto-77'
  const TX = '22222222-2222-4222-8222-222222222222'
  const URL_ESITO = 'https://x.test/formulari/v1.0/risultato-segreto-99/result'

  function strumenti() {
    const logger: any = {
      setContext: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }
    const metrics: any = {
      rentriApiErrors: { inc: jest.fn() },
      rentriApiRequestDuration: { observe: jest.fn() },
      rentriTenantLocked: { set: jest.fn() },
    }
    const auth: any = { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') }
    const firma: any = { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) }
    return { logger, metrics, auth, firma }
  }

  const visto = (errore: unknown, logger: any, metrics: any) =>
    JSON.stringify([
      String((errore as Error | undefined)?.message),
      logger.warn.mock.calls,
      logger.error.mock.calls,
      metrics.rentriApiErrors.inc.mock.calls,
    ])

  const erroreHttp = (status: number) =>
    throwError(() => ({ response: { status, data: undefined, headers: { 'retry-after': '0' } } }))

  describe('etichetta', () => {
    it('RENTRIApiClient sostituisce numero FIR e allegato, conserva il tipo di operazione', () => {
      expect(RENTRIApiClient.etichetta(`/formulari/${FIR}`)).toBe('/formulari/{p1}')
      expect(RENTRIApiClient.etichetta(`/formulari/${FIR}/hash`)).toBe('/formulari/{p1}/hash')
      expect(RENTRIApiClient.etichetta(`/formulari/${FIR}/allegato/${ALLEGATO}`)).toBe(
        '/formulari/{p1}/allegato/{p2}'
      )
      expect(RENTRIApiClient.etichetta('/formulari (crea)')).toBe('/formulari (crea)')
      expect(RENTRIApiClient.etichetta(`/status (transazione ${TX})`)).toBe(
        '/status (transazione {p1})'
      )
      expect(RENTRIApiClient.etichetta('/ca-rentri/credentials/authorize')).toBe(
        '/ca-rentri/credentials/authorize'
      )
    })

    it('RentriXfirClient: stessa regola', () => {
      expect(RentriXfirClient.etichetta(`/formulari/${FIR}/xfir (download)`)).toBe(
        '/formulari/{p1}/xfir (download)'
      )
      expect(RentriXfirClient.etichetta('/formulari (xfir/valida)')).toBe(
        '/formulari (xfir/valida)'
      )
      expect(RentriXfirClient.etichetta(`/status (transazione ${TX})`)).toBe(
        '/status (transazione {p1})'
      )
    })
  })

  describe('RentriXfirClient', () => {
    function xfir(http: Record<string, unknown>) {
      const s = strumenti()
      const c = new RentriXfirClient(
        http as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      return { c, ...s }
    }

    it('polling esaurito: PollingNonConclusoError (anche come XfirPollingScadutoError), senza transazione', async () => {
      const { c } = xfir({ get: () => of({ status: 200, data: undefined, headers: {} }) })
      const errore = await c
        .attendiEsitoValidazione('t1', TX, { intervalloMs: 1, maxTentativi: 2 })
        .catch((e: unknown) => e)
      expect(errore).toBeInstanceOf(PollingNonConclusoError)
      expect(errore).toBeInstanceOf(XfirPollingScadutoError)
      expect((errore as Error).message).not.toContain(TX)
      expect((errore as Error).message.startsWith(PollingNonConclusoError.PREFISSO)).toBe(true)
      expect(traduciErroreEnte(errore)).toMatchObject({ status: 503 })
    })

    it('retry esauriti su GET: nessun numero FIR in errore, log o metriche', async () => {
      const { c, logger, metrics } = xfir({ get: () => erroreHttp(503) })
      const errore = await c.scaricaXfir('t1', FIR).catch((e: unknown) => e)
      expect(errore).toBeDefined()
      expect(visto(errore, logger, metrics)).not.toContain(FIR)
    })

    it('/status con 5xx persistente: nessuna transazione nei log o nelle metriche', async () => {
      const { c, logger, metrics } = xfir({
        get: () => of({ status: 503, data: undefined, headers: { 'retry-after': '0' } }),
      })
      const errore = await c
        .attendiEsitoValidazione('t1', TX, { intervalloMs: 1, maxTentativi: 2 })
        .catch((e: unknown) => e)
      expect(errore).toBeDefined()
      expect(visto(errore, logger, metrics)).not.toContain(TX)
    })

    it('/result con 5xx persistente: nessun URL ne transazione nei log o nelle metriche', async () => {
      const http = {
        get: jest.fn((url: string) =>
          of(
            url.endsWith('/status')
              ? { status: 303, data: undefined, headers: { location: URL_ESITO } }
              : { status: 503, data: undefined, headers: { 'retry-after': '0' } }
          )
        ),
      }
      const { c, logger, metrics } = xfir(http)
      const errore = await c
        .attendiEsitoValidazione('t1', TX, { intervalloMs: 1, maxTentativi: 1 })
        .catch((e: unknown) => e)
      const v = visto(errore, logger, metrics)
      expect(v).not.toContain('risultato-segreto-99')
      expect(v).not.toContain(TX)
    })
  })

  describe('RENTRIApiClient', () => {
    function api(http: Record<string, unknown>) {
      const s = strumenti()
      const c = new RENTRIApiClient(
        http as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      return { c, ...s }
    }

    it('polling esaurito: PollingNonConclusoError senza transazione, 503 per il chiamante', async () => {
      const { c } = api({ get: () => of({ status: 200, data: undefined, headers: {} }) })
      const errore = await c
        .attendiEsito('t1', TX, { intervalloMs: 1, maxTentativi: 2 })
        .catch((e: unknown) => e)
      expect(errore).toBeInstanceOf(PollingNonConclusoError)
      expect((errore as Error).message).not.toContain(TX)
      expect(traduciErroreEnte(errore)).toMatchObject({ status: 503 })
    })

    it('GET con 5xx persistente: nessun numero FIR in errore, log o metriche', async () => {
      const { c, logger, metrics } = api({ get: () => erroreHttp(503) })
      const errore = await c.leggiFormulario('t1', FIR).catch((e: unknown) => e)
      expect(errore).toBeDefined()
      expect(visto(errore, logger, metrics)).not.toContain(FIR)
      const etichette = metrics.rentriApiErrors.inc.mock.calls.map((x: any[]) => x[0].endpoint)
      expect(etichette).toContain('/formulari/{p1}')
    })

    it('POST con 5xx persistente (hash per firma): nessun numero FIR in metriche e log', async () => {
      const { c, logger, metrics } = api({ post: () => erroreHttp(429) })
      const errore = await c.richiediHashPerFirma('t1', FIR, 'CERT').catch((e: unknown) => e)
      expect(errore).toBeDefined()
      expect(visto(errore, logger, metrics)).not.toContain(FIR)
      const etichette = metrics.rentriApiErrors.inc.mock.calls.map((x: any[]) => x[0].endpoint)
      expect(etichette).toContain('/formulari/{p1}/hash')
    })

    it('risposta senza transazione_id: il messaggio non porta il numero FIR', async () => {
      const { c } = api({
        post: () => of({ status: 202, data: {}, headers: {} }),
      })
      const errore = await c.richiediHashPerFirma('t1', FIR, 'CERT').catch((e: unknown) => e)
      expect(String((errore as Error).message)).toMatch(/transazione_id/)
      expect(String((errore as Error).message)).not.toContain(FIR)
    })

    it('/status con 5xx persistente: nessuna transazione nei log o nelle metriche', async () => {
      const { c, logger, metrics } = api({
        get: () => of({ status: 503, data: undefined, headers: { 'retry-after': '0' } }),
      })
      const errore = await c
        .attendiEsito('t1', TX, { intervalloMs: 1, maxTentativi: 1 })
        .catch((e: unknown) => e)
      expect(visto(errore, logger, metrics)).not.toContain(TX)
    })
  })

  describe('RentriRegistriClient', () => {
    it('polling esaurito: EsitoRentriNonDisponibileError e PollingNonConclusoError, senza transazione', async () => {
      const s = strumenti()
      const c = new RentriRegistriClient(
        { get: () => of({ status: 200, data: undefined, headers: {} }) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      const errore = await c
        .attendiEsitoMovimenti(TX, 't1', { intervalloMs: 1, maxTentativi: 2 })
        .catch((e: unknown) => e)
      expect(errore).toBeInstanceOf(EsitoRentriNonDisponibileError)
      expect(errore).toBeInstanceOf(PollingNonConclusoError)
      expect((errore as Error).message).not.toContain(TX)
    })
  })

  describe('RentriRegistriClient: /status con 5xx', () => {
    it('nessuna transazione nei log o nelle metriche', async () => {
      const s = strumenti()
      const c = new RentriRegistriClient(
        { get: () => of({ status: 503, data: undefined, headers: { 'retry-after': '0' } }) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      const errore = await c
        .attendiEsitoMovimenti(TX, 't1', { intervalloMs: 1, maxTentativi: 1 })
        .catch((e: unknown) => e)
      expect(errore).toBeDefined()
      expect(visto(errore, s.logger, s.metrics)).not.toContain(TX)
    })
  })

  describe('etichetta di registri, anagrafiche e codifiche', () => {
    const REG = 'R1234ABCDEF'
    const CF = 'RSSMRA80A01F205X'
    it('registri: segmenti non letterali a template', () => {
      expect(RentriRegistriClient.etichetta(`/operatore/${REG}/movimenti`)).toBe(
        '/operatore/{p1}/movimenti'
      )
      expect(RentriRegistriClient.etichetta(`/operatore/${REG}/movimento/2026/15`)).toBe(
        '/operatore/{p1}/movimento/{p2}/{p3}'
      )
      expect(RentriRegistriClient.etichetta(`/${REG}/last-transazione-id`)).toBe(
        '/{p1}/last-transazione-id'
      )
      expect(RentriRegistriClient.etichetta('/{p1}/status')).toBe('/{p1}/status')
    })
    it('anagrafiche: codice fiscale, sito e registro a template, anche con "/" o spazi', () => {
      expect(RentriAnagraficheClient.etichetta(`/operatore/${CF}/controllo-iscrizione`)).toBe(
        '/operatore/{p1}/controllo-iscrizione'
      )
      expect(RentriAnagraficheClient.etichetta('/operatore/AB/CD 9/siti/XY/registri')).toBe(
        '/operatore/{p1}/{p2}/siti/{p3}/registri'
      )
    })
    it('codifiche: nome tabella e provincia a template', () => {
      expect(RentriCodificheClient.etichetta('/lookup/stati-fisici')).toBe('/lookup/{p1}')
      expect(RentriCodificheClient.etichetta('/lookup/comuni/MI')).toBe('/lookup/comuni/{p1}')
      expect(RentriCodificheClient.etichetta('/lookup/codici-eer')).toBe('/lookup/codici-eer')
    })
    it('numero FIR con "/" e spazi: nessun pezzo in chiaro nelle label', async () => {
      const STRANO = 'ZXQ/SEGRETO 99/zzz'
      const s = strumenti()
      const c = new RENTRIApiClient(
        { get: () => erroreHttp(503) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      const errore = await c.leggiFormulario('t1', STRANO).catch((e: unknown) => e)
      const v = visto(errore, s.logger, s.metrics)
      for (const pezzo of ['ZXQ', 'SEGRETO', 'zzz']) expect(v).not.toContain(pezzo)
    })

    const client = (http: Record<string, unknown>) => {
      const s = strumenti()
      return { s, http, c: { s } }
    }
    it('registri: 5xx su GET e POST senza identificativi in log e metriche', async () => {
      const { s } = client({})
      const c = new RentriRegistriClient(
        { get: () => erroreHttp(503), post: () => erroreHttp(429) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth,
        s.firma
      )
      const e1 = await c
        .dettaglioMovimentoPerAnnoProgressivo(REG, 2026, 7, undefined, 't1')
        .catch((e: unknown) => e)
      const e2 = await c.inviaMovimenti(REG, [{}], 't1').catch((e: unknown) => e)
      for (const e of [e1, e2]) expect(visto(e, s.logger, s.metrics)).not.toContain(REG)
      expect(s.metrics.rentriApiErrors.inc.mock.calls.map((x: any[]) => x[0].endpoint)).toContain(
        '/operatore/{p1}/movimento/{p2}/{p3}'
      )
    })
    it('anagrafiche: 5xx senza codice fiscale in log e metriche', async () => {
      const { s } = client({})
      const c = new RentriAnagraficheClient(
        { get: () => erroreHttp(503) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth
      )
      const e = await c.controlloIscrizione(CF, 't1').catch((x: unknown) => x)
      expect(visto(e, s.logger, s.metrics)).not.toContain(CF)
    })
    it('codifiche: 5xx senza provincia ne nome tabella nelle label', async () => {
      const { s } = client({})
      const c = new RentriCodificheClient(
        { get: () => erroreHttp(503) } as any,
        s.logger,
        s.metrics,
        { baseUrl: 'https://x.test' } as any,
        s.auth
      )
      const e = await c.comuniProvincia('PROVSEGRETA', undefined, 't1').catch((x: unknown) => x)
      expect(visto(e, s.logger, s.metrics)).not.toContain('PROVSEGRETA')
    })
  })

  describe('nessun messaggio «Superato il numero massimo» scritto a mano', () => {
    const base = __dirname
    it.each([
      'rentri-api.client.ts',
      'rentri-anagrafiche.client.ts',
      'rentri-registri.client.ts',
      'xfir/rentri-xfir.client.ts',
      'codifiche/rentri-codifiche.client.ts',
    ])('%s usa PollingNonConclusoError', file => {
      const src = readFileSync(join(base, file), 'utf8')
      expect(src).not.toContain('Superato il numero massimo')
    })
  })
})
