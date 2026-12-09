import { classificaEsito } from './classifica-esito'

const LENTA = 5000

describe('classificaEsito (§3.2)', () => {
  it.each([
    [200, 'OK'],
    [201, 'OK'],
    [204, 'OK'],
    [303, 'OK'],
    [400, 'OK'],
    [404, 'OK'],
    [409, 'OK'],
    [422, 'OK'],
    [500, 'INDISPONIBILE'],
    [502, 'INDISPONIBILE'],
    [503, 'INDISPONIBILE'],
    [504, 'INDISPONIBILE'],
    [599, 'INDISPONIBILE'],
    [429, 'CONGESTIONE'],
    [401, 'PROBLEMA_AZIENDA'],
    [403, 'PROBLEMA_AZIENDA'],
    [423, 'PROBLEMA_AZIENDA'],
  ] as const)('status %i -> %s', (status, atteso) => {
    expect(classificaEsito(status, 100, LENTA)).toBe(atteso)
  })

  it.each(['TIMEOUT', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'SOCKET_CLOSED'])(
    'errore di rete %s -> INDISPONIBILE',
    codice => {
      expect(classificaEsito(codice, 30000, LENTA)).toBe('INDISPONIBILE')
    }
  )

  it('errore di rete sconosciuto -> INDISPONIBILE (nessuna risposta dell ente)', () => {
    expect(classificaEsito('QUALCOSA', 10, LENTA)).toBe('INDISPONIBILE')
  })

  it('OK oltre la soglia di latenza -> LENTO', () => {
    expect(classificaEsito(200, LENTA + 1, LENTA)).toBe('LENTO')
    expect(classificaEsito(200, LENTA, LENTA)).toBe('OK')
  })

  it('la lentezza non declassa un esito che non e OK', () => {
    expect(classificaEsito(503, 60000, LENTA)).toBe('INDISPONIBILE')
    expect(classificaEsito(401, 60000, LENTA)).toBe('PROBLEMA_AZIENDA')
    expect(classificaEsito(409, 60000, LENTA)).toBe('LENTO')
  })

  it('durata non valida non genera LENTO', () => {
    expect(classificaEsito(200, Number.NaN, LENTA)).toBe('OK')
    expect(classificaEsito(200, -1, LENTA)).toBe('OK')
  })
})
