import {
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { traduciErroreEnte } from './traduci-errore-ente'
import { PollingNonConclusoError } from '../../infrastructure/rentri/polling-non-concluso.error'
import { EsitoIncertoEnteError } from '../../infrastructure/rentri/esito-incerto.error'

describe('traduciErroreEnte', () => {
  it.each([[500], [503], [423], [429]])('lo stato %i dell’ente diventa 503', status => {
    expect(traduciErroreEnte({ status, message: 'x' })).toBeInstanceOf(ServiceUnavailableException)
  })

  it('timeout, errori di rete e polling esaurito diventano 503', () => {
    expect(traduciErroreEnte({ code: 'ETIMEDOUT', message: 'x' })).toBeInstanceOf(
      ServiceUnavailableException
    )
    expect(
      traduciErroreEnte(
        Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })
      )
    ).toBeInstanceOf(ServiceUnavailableException)
    expect(
      traduciErroreEnte(new Error('Superato il numero massimo di tentativi (3)'))
    ).toBeInstanceOf(ServiceUnavailableException)
  })

  it('PollingNonConclusoError diventa 503 per tipo, qualunque sia il testo', () => {
    const e = new PollingNonConclusoError('verso /x')
    e.message = 'testo diverso'
    expect(traduciErroreEnte(e)).toBeInstanceOf(ServiceUnavailableException)
  })

  it.each([
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ECONNABORTED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ERR_NETWORK',
  ])('il codice di rete %s diventa 503 (anche senza risposta, stile axios)', code => {
    expect(traduciErroreEnte(Object.assign(new Error('Network Error'), { code }))).toBeInstanceOf(
      ServiceUnavailableException
    )
  })

  it('lo stato letto da response.status (errore axios) vale come quello diretto', () => {
    expect(traduciErroreEnte({ message: 'x', response: { status: 502 } })).toBeInstanceOf(
      ServiceUnavailableException
    )
    expect(traduciErroreEnte({ message: 'x', response: { status: 404 } })).toBeInstanceOf(
      BadRequestException
    )
  })

  it('un nostro errore che contiene la parola timeout NON viene riclassificato', () => {
    const e = new Error('timeout nel calcolo del totale')
    expect(traduciErroreEnte(e)).toBe(e)
    const e2 = new Error('Superato il tempo: timeout')
    expect(traduciErroreEnte(e2)).toBe(e2)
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

  it('le nostre HttpException passano invariate (404 resta 404, 500 resta 500)', () => {
    for (const e of [
      new NotFoundException('x'),
      new InternalServerErrorException('y'),
      new HttpException('z', 502),
    ]) {
      expect(traduciErroreEnte(e)).toBe(e)
    }
  })

  it('un errore nostro passa invariato', () => {
    const e = new Error('bug')
    expect(traduciErroreEnte(e)).toBe(e)
  })

  it.each([[503], [undefined]])(
    'EsitoIncertoEnteError (stato %s) diventa 503 con il messaggio dedicato, mai 500',
    status => {
      const tradotto = traduciErroreEnte(new EsitoIncertoEnteError(status))
      expect(tradotto).toBeInstanceOf(ServiceUnavailableException)
      expect(tradotto.message).toBe('Esito incerto: verifica tra qualche minuto.')
    }
  )
})
