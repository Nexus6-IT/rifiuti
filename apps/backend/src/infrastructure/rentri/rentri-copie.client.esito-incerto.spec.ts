import { throwError, of } from 'rxjs'
import { EsitoIncertoEnteError, eRichiestaNonPartita } from './esito-incerto.error'
import { PollingNonConclusoError } from './polling-non-concluso.error'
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

/** La copia cartacea: chi chiama deve sapere se il POST e' partito, senza dedurlo dalla forma dell'errore. */
describe('RentriCopieClient.caricaCopiaCartacea: richiesta non partita', () => {
  const guasto = new Error('certificato mancante')

  function client(o: {
    post?: jest.Mock
    auth?: jest.Mock
    firma?: jest.Mock
    limite?: jest.Mock
  }) {
    const logger: any = { setContext: jest.fn(), warn: jest.fn(), error: jest.fn() }
    const metrics: any = {
      rentriApiErrors: { inc: jest.fn() },
      rentriTenantLocked: { set: jest.fn() },
      rentriRateLimiterWaitSeconds: { observe: jest.fn() },
    }
    const post = o.post ?? jest.fn(() => of({ data: { transazione_id: 'tx' }, headers: {} }))
    const c = new RentriCopieClient(
      { post, get: post } as any,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      { creaAuthorizationHeader: o.auth ?? jest.fn().mockResolvedValue('Bearer x') } as any,
      { buildIntegrityHeaders: o.firma ?? jest.fn().mockResolvedValue({}) } as any,
      (o.limite ? { acquisisci: o.limite } : undefined) as any
    )
    return { c, post }
  }
  const carica = (c: RentriCopieClient) =>
    c.caricaCopiaCartacea('SITO', {} as any, undefined, 't1').catch(x => x)

  it.each(['auth', 'firma', 'limite'])(
    'guasto locale (%s): segnalato, stesso errore',
    async dove => {
      const { c, post } = client({ [dove]: jest.fn().mockRejectedValue(guasto) })
      const e = await carica(c)
      expect(e).toBe(guasto)
      expect(eRichiestaNonPartita(e)).toBe(true)
      expect(post).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['timeout', { code: 'ECONNABORTED' }],
    ['502', { response: { status: 502, headers: {} } }],
    ['413', { response: { status: 413, headers: {} } }],
  ])('%s: la richiesta e partita', async (_n, risposta) => {
    const post = jest.fn(() => throwError(() => Object.assign(new Error('x'), risposta)))
    expect(eRichiestaNonPartita(await carica(client({ post }).c))).toBe(false)
  })

  it('un 429 e poi un guasto locale: l ente non ha acquisito nulla, non partita', async () => {
    const post = jest.fn(() =>
      throwError(() => ({ response: { status: 429, headers: { 'retry-after': '0' } } }))
    )
    const auth = jest.fn().mockResolvedValueOnce('Bearer x').mockRejectedValue(guasto)
    expect(eRichiestaNonPartita(await carica(client({ post, auth }).c))).toBe(true)
  })

  it('anche una lettura non partita e segnalata', async () => {
    const { c } = client({ auth: jest.fn().mockRejectedValue(guasto) })
    const e = await c.elencaCopieCartaceeCaricate('SITO', {}, 't1').catch(x => x)
    expect(e).toBe(guasto)
    expect(eRichiestaNonPartita(e)).toBe(true)
  })

  it('oltre il termine della prenotazione il POST non parte piu (attesa del limitatore)', async () => {
    const { c, post } = client({})
    const e = await c
      .caricaCopiaCartacea('SITO', {} as any, { entro: Date.now() - 1 }, 't1')
      .catch(x => x)
    expect(eRichiestaNonPartita(e)).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it('l attesa dell esito si ferma al termine, anche con tentativi rimasti', async () => {
    const get = jest.fn(() => of({ status: 200, headers: {} }))
    const { c } = client({ post: get as any })
    await expect(
      c.attendiEsitoCaricamento('tx', { intervalloMs: 20, entro: Date.now() + 50 }, 't1')
    ).rejects.toBeInstanceOf(PollingNonConclusoError)
    expect(get.mock.calls.length).toBeLessThan(10)
  })
})
