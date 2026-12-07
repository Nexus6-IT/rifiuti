import { throwError, of } from 'rxjs'
import { EsitoIncertoEnteError } from './esito-incerto.error'
import { PollingNonConclusoError } from './polling-non-concluso.error'
import { RentriVidimazioneClient } from './rentri-vidimazione.client'

/**
 * `POST /{codice_blocco}` consuma un numero presso l'ente: non e' idempotente. Un 5xx, un timeout o una connessione
 * chiusa lasciano l'esito incerto (UN solo POST, mai un ritentativo); 429 e 423 si ritentano. Il POST passa dal
 * limitatore per tenant come gli altri.
 */
describe('RentriVidimazioneClient.vidimaFir: esito incerto', () => {
  const BLOCCO = 'BLK-SEGRETO-1'
  const TX = 'tx-segreta-456'

  function client(http: Record<string, unknown>, rateLimiter?: unknown) {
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
    const c = new RentriVidimazioneClient(
      http as any,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') } as any,
      { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) } as any,
      rateLimiter as any
    )
    return { c, logger, metrics }
  }

  it.each([500, 502, 503, 504])('con %i fa UN solo POST ed e esito incerto', async status => {
    const post = jest.fn(() =>
      throwError(() => ({ response: { status, data: undefined, headers: {} } }))
    )
    const { c, logger } = client({ post })
    const e: any = await c.vidimaFir(BLOCCO, undefined, 't1').catch(x => x)
    expect(e).toBeInstanceOf(EsitoIncertoEnteError)
    expect(post).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([e.message, logger.warn.mock.calls])).not.toContain(BLOCCO)
  })

  it('senza risposta (timeout) fa UN solo POST ed e esito incerto', async () => {
    const post = jest.fn(() =>
      throwError(() => Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    )
    const { c } = client({ post })
    await expect(c.vidimaFir(BLOCCO, undefined, 't1')).rejects.toBeInstanceOf(EsitoIncertoEnteError)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([429, 423])('con %i ritenta e poi riesce', async status => {
    let n = 0
    const post = jest.fn(() => {
      n++
      return n === 1
        ? throwError(() => ({
            response: { status, data: undefined, headers: { 'retry-after': '0' } },
          }))
        : of({ status: 202, data: { transazione_id: 'tx-1' }, headers: { location: '/x/status' } })
    })
    const { c } = client({ post })
    const r = await c.vidimaFir(BLOCCO, undefined, 't1')
    expect(r.transazioneId).toBe('tx-1')
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('il POST passa dal limitatore per tenant: permesso acquisito e rilasciato', async () => {
    const rilascia = jest.fn().mockResolvedValue(undefined)
    const acquisisci = jest.fn().mockResolvedValue({ rilascia })
    const post = jest.fn(() => of({ status: 202, data: { transazione_id: 'tx-1' }, headers: {} }))
    const { c } = client({ post }, { acquisisci })
    await c.vidimaFir(BLOCCO, undefined, 't1')
    expect(acquisisci).toHaveBeenCalledWith('t1')
    expect(rilascia).toHaveBeenCalledTimes(1)
  })

  it('polling esaurito: PollingNonConclusoError e messaggio senza transazione', async () => {
    const get = jest.fn(() => of({ status: 200, data: undefined, headers: {} }))
    const { c } = client({ get })
    const e: any = await c
      .attendiEsitoVidimazione(TX, { intervalloMs: 1, maxTentativi: 2 }, 't1')
      .catch(x => x)
    expect(e).toBeInstanceOf(PollingNonConclusoError)
    expect(String(e.message)).not.toContain(TX)
  })

  it('B6: etichetta mette a template ogni forma di path con blocco e progressivo (anche /pdf)', () => {
    const e = RentriVidimazioneClient.etichetta.bind(RentriVidimazioneClient)
    expect(e('/BLK-1/5/pdf')).toBe('/{p1}/{p2}/pdf')
    expect(e('/BLK-1/5/annulla')).toBe('/{p1}/{p2}/annulla')
    expect(e('/BLK-1/5')).toBe('/{p1}/{p2}')
    expect(e('/BLK-1')).toBe('/{p1}')
    expect(e('/')).toBe('/')
    expect(e('/status')).toBe('/status')
    expect(e('/tx-9/status')).toBe('/{p1}/status')
    expect(e('/verifica/BCDFG000001BC')).toBe('/verifica/{p1}')
  })
})
