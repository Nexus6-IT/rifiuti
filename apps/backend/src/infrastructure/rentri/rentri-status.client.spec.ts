import { of, throwError } from 'rxjs'
import {
  RentriStatusClient,
  esitoSonda,
  sanificaMessaggioEnte,
  sondaEnteAttiva,
  type EsitoStatus,
} from './rentri-status.client'

const risposta = (status: number, extra: Partial<EsitoStatus> = {}): EsitoStatus =>
  ({
    tipo: 'RISPOSTA',
    status,
    durataMs: 10,
    stato: 'Ok',
    warnings: [],
    planned: [],
    ...extra,
  }) as EsitoStatus

describe('sondaEnteAttiva (spenta di default)', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['1', false],
    ['yes', false],
    ['true', true],
    [' TRUE ', true],
  ])('%p -> %p', (valore, atteso) => {
    expect(sondaEnteAttiva(valore as string | undefined)).toBe(atteso)
  })
})

describe('sanificaMessaggioEnte', () => {
  it('toglie i caratteri di controllo, compatta gli spazi e taglia a 500', () => {
    expect(sanificaMessaggioEnte('a\u0000b\n\n c\t')).toBe('a b c')
    expect(sanificaMessaggioEnte('x'.repeat(900))).toHaveLength(500)
    expect(sanificaMessaggioEnte(42)).toBe('')
  })
})

describe('esitoSonda', () => {
  it('2xx Ok -> OK; Planned -> OK con la manutenzione', () => {
    expect(esitoSonda(risposta(200), 5000).esito).toBe('OK')
    expect(esitoSonda(risposta(200, { stato: 'Planned', planned: ['x'] }), 5000)).toMatchObject({
      esito: 'OK',
      planned: ['x'],
    })
  })
  it('Warning, 429 e latenza oltre soglia -> LENTA', () => {
    expect(esitoSonda(risposta(200, { stato: 'Warning', warnings: ['w'] }), 5000)).toMatchObject({
      esito: 'LENTA',
      warnings: ['w'],
    })
    expect(esitoSonda(risposta(429), 5000).esito).toBe('LENTA')
    expect(esitoSonda(risposta(200, { durataMs: 6000 }), 5000).esito).toBe('LENTA')
  })
  it('5xx, 408 e rete -> FALLITA', () => {
    for (const s of [500, 502, 503, 504, 408])
      expect(esitoSonda(risposta(s), 5000).esito).toBe('FALLITA')
    expect(
      esitoSonda({ tipo: 'ERRORE_RETE', durataMs: 1, codice: 'ECONNREFUSED' }, 5000).esito
    ).toBe('FALLITA')
  })
  it('401, 403, 423, altri 4xx e sonda non eseguita -> NON_VALUTABILE, mai FALLITA', () => {
    for (const s of [401, 403, 423, 400, 404]) {
      expect(esitoSonda(risposta(s), 5000).esito).toBe('NON_VALUTABILE')
    }
    expect(esitoSonda({ tipo: 'NON_ESEGUITA', motivo: 'CREDENZIALE_ASSENTE' }, 5000).esito).toBe(
      'NON_VALUTABILE'
    )
  })
})

describe('RentriStatusClient', () => {
  const config: any = { baseUrl: 'https://ente.test', envTenantId: 'pilota' }
  const auth: any = { creaAuthorizationHeader: jest.fn().mockResolvedValue('Bearer x') }

  it('senza RENTRI_ENV_TENANT_ID non chiama l ente', async () => {
    const http: any = { get: jest.fn() }
    const c = new RentriStatusClient(http, { ...config, envTenantId: undefined }, auth)
    expect(await c.leggi('FORMULARI')).toEqual({
      tipo: 'NON_ESEGUITA',
      motivo: 'CREDENZIALE_ASSENTE',
    })
    expect(http.get).not.toHaveBeenCalled()
  })

  it('credenziale d ambiente non utilizzabile: non eseguita, nessun errore', async () => {
    const http: any = { get: jest.fn() }
    const a: any = { creaAuthorizationHeader: jest.fn().mockRejectedValue(new Error('pem')) }
    const c = new RentriStatusClient(http, config, a)
    expect((await c.leggi('CA_RENTRI')).tipo).toBe('NON_ESEGUITA')
    expect(http.get).not.toHaveBeenCalled()
  })

  it('usa il path del servizio e la credenziale del tenant pilota', async () => {
    const http: any = {
      get: jest.fn().mockReturnValue(of({ status: 200, data: { status: 'Ok' } })),
    }
    const c = new RentriStatusClient(http, config, auth)
    await c.leggi('VIDIMAZIONE_FORMULARI')
    expect(auth.creaAuthorizationHeader).toHaveBeenCalledWith('pilota')
    expect(http.get.mock.calls[0][0]).toBe('https://ente.test/vidimazione-formulari/v1.0/status')
  })

  it('timeout e errori di rete -> ERRORE_RETE', async () => {
    const http: any = {
      get: jest
        .fn()
        .mockReturnValueOnce(
          throwError(() => Object.assign(new Error('t'), { code: 'ECONNABORTED' }))
        )
        .mockReturnValueOnce(
          throwError(() => Object.assign(new Error('r'), { code: 'ECONNRESET' }))
        ),
    }
    const c = new RentriStatusClient(http, config, auth)
    expect(await c.leggi('FORMULARI')).toMatchObject({ tipo: 'ERRORE_RETE', codice: 'TIMEOUT' })
    expect(await c.leggi('FORMULARI')).toMatchObject({ tipo: 'ERRORE_RETE', codice: 'ECONNRESET' })
  })
})
