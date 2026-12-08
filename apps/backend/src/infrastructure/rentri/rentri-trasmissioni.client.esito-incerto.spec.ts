import { throwError, of } from 'rxjs'
import { EsitoIncertoEnteError } from './esito-incerto.error'
import { RentriApiError } from './rentri-http-resilienza'
import { RentriTrasmissioniClient } from './rentri-trasmissioni.client'

/**
 * POST di trasmissione verso l'ente: non e' idempotente. Un 5xx, un timeout o una connessione chiusa non dicono se
 * l'ente ha gia' acquisito la richiesta: si fa UN solo POST e l'esito resta incerto (mai un ritentativo). 429 e 423
 * (l'ente non ha elaborato) restano ritentabili.
 */
describe('RentriTrasmissioniClient.inviaTrasmissione: esito incerto', () => {
  const SITO = 'OP1234ABC000002-AB0002'

  function client(post: jest.Mock, rateLimiter?: unknown) {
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
      rentriRateLimiterWaitSeconds: { observe: jest.fn() },
    }
    const c = new RentriTrasmissioniClient(
      { post } as any,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') } as any,
      { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) } as any,
      rateLimiter as any
    )
    return { c, logger, metrics }
  }

  it.each([500, 502, 503, 504])(
    'con %i fa UN solo POST e solleva EsitoIncertoEnteError',
    async status => {
      const post = jest.fn(() =>
        throwError(() => ({ response: { status, data: undefined, headers: {} } }))
      )
      const { c, logger, metrics } = client(post)
      const e: any = await c.inviaTrasmissione(SITO, { a: 1 }, undefined, 't1').catch(x => x)
      expect(e).toBeInstanceOf(EsitoIncertoEnteError)
      expect(e.status).toBe(status)
      expect(post).toHaveBeenCalledTimes(1)
      const visto = JSON.stringify([e.message, logger.warn.mock.calls, logger.error.mock.calls])
      expect(visto).not.toContain(SITO)
      expect(metrics.rentriApiErrors.inc).toHaveBeenCalled()
    }
  )

  it.each(['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET'])(
    'senza risposta (%s) fa UN solo POST e solleva EsitoIncertoEnteError',
    async code => {
      const post = jest.fn(() =>
        throwError(() => Object.assign(new Error('timeout of 30000ms exceeded'), { code }))
      )
      const { c } = client(post)
      const e: any = await c.inviaTrasmissione(SITO, {}, undefined, 't1').catch(x => x)
      expect(e).toBeInstanceOf(EsitoIncertoEnteError)
      expect(e.status).toBeUndefined()
      expect(post).toHaveBeenCalledTimes(1)
    }
  )

  it.each([429, 423])('con %i ritenta (l ente non ha elaborato) e poi riesce', async status => {
    let n = 0
    const post = jest.fn(() => {
      n++
      return n === 1
        ? throwError(() => ({
            response: { status, data: undefined, headers: { 'retry-after': '0' } },
          }))
        : of({ status: 201, data: { identificativo: 'i-1' }, headers: {} })
    })
    const { c } = client(post)
    const r = await c.inviaTrasmissione(SITO, {}, undefined, 't1')
    expect(r).toEqual({ identificativo: 'i-1' })
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('un errore del limitatore prima dell invio NON e un esito incerto (nessun POST partito)', async () => {
    const post = jest.fn()
    const guasto = new Error('limitatore non disponibile')
    const { c } = client(post, { acquisisci: jest.fn().mockRejectedValue(guasto) })
    const e = await c.inviaTrasmissione(SITO, {}, undefined, 't1').catch(x => x)
    expect(e).toBe(guasto)
    expect(post).not.toHaveBeenCalled()
  })

  it('400 resta un rifiuto definitivo e 404 un RentriApiError, senza incertezza', async () => {
    const post = jest.fn(() =>
      throwError(() => ({ response: { status: 404, data: undefined, headers: {} } }))
    )
    const { c } = client(post)
    const e = await c.inviaTrasmissione(SITO, {}, undefined, 't1').catch(x => x)
    expect(e).toBeInstanceOf(RentriApiError)
    expect(post).toHaveBeenCalledTimes(1)
  })
})
