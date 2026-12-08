import { EsitoIncertoEnteError, dataEnteInMs } from './esito-incerto.error'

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

describe('dataEnteInMs', () => {
  it('con offset esplicito si legge com e', () => {
    expect(dataEnteInMs('2026-12-07T10:00:00Z')).toBe(Date.UTC(2026, 11, 7, 10, 0, 0))
    expect(dataEnteInMs('2026-12-07T11:00:00+01:00')).toBe(Date.UTC(2026, 11, 7, 10, 0, 0))
  })

  it('senza offset e ora di Roma, inverno (UTC+1) ed estate (UTC+2), qualunque sia il fuso del processo', () => {
    expect(dataEnteInMs('2026-12-07T11:00:00')).toBe(Date.UTC(2026, 11, 7, 10, 0, 0))
    expect(dataEnteInMs('2026-07-07T12:00:00.500')).toBe(Date.UTC(2026, 6, 7, 10, 0, 0, 500))
  })

  it('non e una data: NaN', () => {
    expect(dataEnteInMs(null)).toBeNaN()
    expect(dataEnteInMs('')).toBeNaN()
    expect(dataEnteInMs('ieri')).toBeNaN()
  })
})
