import { throwError, of } from 'rxjs'
import { EsitoIncertoEnteError } from './esito-incerto.error'
import { RentriCopieClient } from './rentri-copie.client'

/** Il caricamento della copia digitale non e' idempotente: un 5xx non si ripete, l'esito resta incerto. */
describe('RentriCopieClient.caricaCopiaDigitale: esito incerto', () => {
  const SITO = 'OP1234ABC000002-AB0002'

  function client(post: jest.Mock) {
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
    return new RentriCopieClient(
      { post } as any,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') } as any,
      { buildIntegrityHeaders: jest.fn().mockResolvedValue({}) } as any
    )
  }

  it.each([500, 503])('con %i fa UN solo POST ed e esito incerto con lo status', async status => {
    const post = jest.fn(() =>
      throwError(() => ({ response: { status, data: undefined, headers: {} } }))
    )
    const e: any = await client(post)
      .caricaCopiaDigitale('BCDFG000001BC', SITO, 'AAAA', undefined, 't1')
      .catch(x => x)
    expect(e).toBeInstanceOf(EsitoIncertoEnteError)
    expect(e.status).toBe(status)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('senza risposta (timeout) fa UN solo POST ed e esito incerto', async () => {
    const post = jest.fn(() =>
      throwError(() => Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }))
    )
    await expect(
      client(post).caricaCopiaDigitale('BCDFG000001BC', SITO, 'AAAA', undefined, 't1')
    ).rejects.toBeInstanceOf(EsitoIncertoEnteError)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('con 429 ritenta e poi riesce', async () => {
    let n = 0
    const post = jest.fn(() => {
      n++
      return n === 1
        ? throwError(() => ({
            response: { status: 429, data: undefined, headers: { 'retry-after': '0' } },
          }))
        : of({ status: 202, data: { transazione_id: 'tx-1' }, headers: {} })
    })
    const r = await client(post).caricaCopiaDigitale('BCDFG000001BC', SITO, 'AAAA', undefined, 't1')
    expect(r.transazioneId).toBe('tx-1')
    expect(post).toHaveBeenCalledTimes(2)
  })
})
