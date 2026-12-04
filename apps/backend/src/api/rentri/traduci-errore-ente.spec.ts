import { BadRequestException, ServiceUnavailableException } from '@nestjs/common'
import { traduciErroreEnte } from './traduci-errore-ente'

describe('traduciErroreEnte', () => {
  it.each([[500], [503], [423], [429]])('lo stato %i dell’ente diventa 503', status => {
    expect(traduciErroreEnte({ status, message: 'x' })).toBeInstanceOf(ServiceUnavailableException)
  })

  it('timeout, errori di rete e polling esaurito diventano 503', () => {
    expect(traduciErroreEnte({ code: 'ETIMEDOUT', message: 'x' })).toBeInstanceOf(
      ServiceUnavailableException
    )
    expect(traduciErroreEnte(new Error('timeout of 30000ms exceeded'))).toBeInstanceOf(
      ServiceUnavailableException
    )
    expect(
      traduciErroreEnte(new Error('Superato il numero massimo di tentativi (3)'))
    ).toBeInstanceOf(ServiceUnavailableException)
  })

  it('un 4xx dell’ente resta 4xx, col motivo dell’ente', () => {
    const e = traduciErroreEnte({
      status: 400,
      message: 'RENTRI ha rifiutato',
      problemDetail: 'dato errato',
    })
    expect(e).toBeInstanceOf(BadRequestException)
    expect(e.message).toBe('dato errato')
  })

  it('un errore nostro passa invariato', () => {
    const e = new Error('bug')
    expect(traduciErroreEnte(e)).toBe(e)
  })
})
