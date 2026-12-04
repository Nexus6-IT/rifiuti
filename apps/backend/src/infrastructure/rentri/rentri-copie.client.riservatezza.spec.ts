import { throwError } from 'rxjs'
import { RentriCopieClient } from './rentri-copie.client'

/** Il codice fiscale nel path non deve finire in log, metriche ne' messaggi d'errore (dato personale, cardinalita'). */
describe('RentriCopieClient: path a template per log, metriche ed errori', () => {
  const CF = 'RSSMRA80A01F205X'

  it('etichetta sostituisce gli identificativi, conserva tipo di operazione e «documento»', () => {
    expect(RentriCopieClient.etichetta(`/copia-digitale/conferma/${CF}`)).toBe(
      '/copia-digitale/conferma/{p1}'
    )
    expect(RentriCopieClient.etichetta(`/copia-digitale/conferma/${CF}/abc/documento`)).toBe(
      '/copia-digitale/conferma/{p1}/{p2}/documento'
    )
    expect(RentriCopieClient.etichetta('/copia-digitale/caricamento/BCDF1X')).toBe(
      '/copia-digitale/caricamento/{p1}'
    )
  })

  function client(status: number) {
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
    const http: any = {
      get: () => throwError(() => ({ response: { status, data: undefined, headers: {} } })),
    }
    const auth: any = { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') }
    const c = new RentriCopieClient(
      http,
      logger,
      metrics,
      { baseUrl: 'https://x.test' } as any,
      auth,
      { buildIntegrityHeaders: jest.fn() } as any
    )
    return { c, logger, metrics }
  }

  it.each([400, 403, 404])(
    'status %s: il CF non compare nell errore, nei log ne nelle metriche',
    async status => {
      const { c, logger, metrics } = client(status)
      const errore = await c.elencaCopieDigitaliPerSoggetto(CF, undefined, 't1').catch(e => e)
      const visto = JSON.stringify([
        String(errore?.message),
        logger.warn.mock.calls,
        logger.error.mock.calls,
        metrics.rentriApiErrors.inc.mock.calls,
      ])
      expect(visto).not.toContain(CF)
    }
  )
})
