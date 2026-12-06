import { throwError, of } from 'rxjs'
import { PollingNonConclusoError } from './polling-non-concluso.error'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'

/**
 * Gli identificativi nel path (unita' locale, numero FIR, trasmissione, transazione) non devono finire in log,
 * metriche ne' messaggi d'errore (dati personali, cardinalita' delle serie Prometheus).
 */
describe('RentriTrasmissioniClient: path a template per log, metriche ed errori', () => {
  const SITO = 'OP1234ABC000002-AB0002'
  const FIR_NUM = 'BCDFG000001BC'
  const IDENT = 'ident-segreto-123'
  const TX = 'tx-segreta-456'

  it('etichetta sostituisce gli identificativi e conserva i segmenti di operazione', () => {
    expect(RentriTrasmissioniClient.etichetta(`/trasmissioni/operatore/${SITO}`)).toBe(
      '/trasmissioni/operatore/{p1}'
    )
    expect(RentriTrasmissioniClient.etichetta(`/trasmissioni/operatore/${SITO}/${IDENT}`)).toBe(
      '/trasmissioni/operatore/{p1}/{p2}'
    )
    expect(
      RentriTrasmissioniClient.etichetta(`/trasmissioni/operatore/${SITO}/${IDENT}/annulla`)
    ).toBe('/trasmissioni/operatore/{p1}/{p2}/annulla')
    expect(
      RentriTrasmissioniClient.etichetta(`/trasmissioni/operatore/${SITO}/${FIR_NUM}/estrai`)
    ).toBe('/trasmissioni/operatore/{p1}/{p2}/estrai')
    expect(RentriTrasmissioniClient.etichetta(`/${TX}/status`)).toBe('/{p1}/status')
    expect(RentriTrasmissioniClient.etichetta('/result')).toBe('/result')
  })

  function client(http: Record<string, unknown>) {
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
    const c = new RentriTrasmissioniClient(
      http as any,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') } as any,
      { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) } as any
    )
    return { c, logger, metrics }
  }

  const visto = (errore: any, logger: any, metrics: any) =>
    JSON.stringify([
      String(errore?.message),
      logger.warn.mock.calls,
      logger.error.mock.calls,
      metrics.rentriApiErrors.inc.mock.calls,
    ])

  it.each([400, 403, 404])(
    'dettaglio e annullamento con status %s: nessun identificativo in errore, log o metriche',
    async status => {
      const risposta = () =>
        throwError(() => ({ response: { status, data: undefined, headers: {} } }))
      const { c, logger, metrics } = client({ get: risposta, delete: risposta })
      const e1 = await c.dettaglioTrasmissione(SITO, IDENT, 't1').catch((e: unknown) => e)
      const e2 = await c.annullaTrasmissione(SITO, IDENT, 't1').catch((e: unknown) => e)
      for (const e of [e1, e2]) {
        const v = visto(e, logger, metrics)
        expect(v).not.toContain(SITO)
        expect(v).not.toContain(IDENT)
      }
    }
  )

  it('POST: 404 e ritentativi esauriti non portano il numero dell unita locale', async () => {
    const post = jest.fn(() =>
      throwError(() => ({ response: { status: 404, data: undefined, headers: {} } }))
    )
    const { c, logger, metrics } = client({ post })
    const e = await c.inviaTrasmissione(SITO, {}, undefined, 't1').catch((err: any) => err)
    expect(visto(e, logger, metrics)).not.toContain(SITO)
  })

  it('polling esaurito: errore tipizzato e messaggio senza transazione ne URL', async () => {
    const get = jest.fn(() => of({ status: 200, data: undefined, headers: {} }))
    const { c } = client({ get })
    const e: any = await c
      .attendiEsitoEstrazione(TX, { intervalloMs: 1, maxTentativi: 2 }, 't1')
      .catch((err: any) => err)
    expect(e).toBeInstanceOf(PollingNonConclusoError)
    expect(String(e.message)).not.toContain(TX)
  })

  it('status con ritentativi esauriti: errore tipizzato senza la transazione', async () => {
    const get = jest.fn(() => of({ status: 429, data: undefined, headers: { 'retry-after': '0' } }))
    const { c } = client({ get })
    const e: any = await c
      .attendiEsitoEstrazione(TX, { intervalloMs: 1, maxTentativi: 1 }, 't1')
      .catch((err: any) => err)
    expect(String((e as any)?.message ?? e)).not.toContain(TX)
  })
})
