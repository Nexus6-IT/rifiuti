import { EsitoIncertoEnteError } from './esito-incerto.error'

describe('EsitoIncertoEnteError', () => {
  it('e riconoscibile per tipo e porta lo status dell ente, se c e', () => {
    const e = new EsitoIncertoEnteError(503)
    expect(e).toBeInstanceOf(EsitoIncertoEnteError)
    expect(e).toBeInstanceOf(Error)
    expect(e.status).toBe(503)
    expect(e.name).toBe('EsitoIncertoEnteError')
    expect(new EsitoIncertoEnteError().status).toBeUndefined()
  })

  it('il messaggio non contiene identificativi, handle o URL', () => {
    const e = new EsitoIncertoEnteError(502)
    expect(e.message).not.toMatch(/https?:|\/|tx-|OP\d/)
    expect(e.message.toLowerCase()).toContain('esito incerto')
  })
})
