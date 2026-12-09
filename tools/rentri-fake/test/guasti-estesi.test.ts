import { request } from 'http'
import { AddressInfo } from 'net'
import { creaApp } from '../src/app'
import { intestazioniAutenticate } from './aiuti/token'

const PORTA = 56801

function chiama(
  url: string,
  headers: Record<string, string> = {}
): Promise<{ stato?: number; errore?: string; ms: number }> {
  const inizio = Date.now()
  return new Promise(resolve => {
    const r = request(`http://127.0.0.1:${PORTA}${url}`, { headers }, res => {
      res.resume()
      res.on('end', () => resolve({ stato: res.statusCode, ms: Date.now() - inizio }))
    })
    r.on('error', e =>
      resolve({ errore: (e as NodeJS.ErrnoException).code ?? e.message, ms: Date.now() - inizio })
    )
    r.end()
  })
}

const attendi = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

describe('Guasti estesi della fake (K1)', () => {
  const app = creaApp()
  beforeAll(async () => {
    await app.listen({ port: PORTA, host: '127.0.0.1' })
    expect((app.server.address() as AddressInfo).port).toBe(PORTA)
  })
  afterAll(async () => app.close())
  afterEach(async () => {
    await app.inject({ method: 'DELETE', url: '/__controllo/guasto' })
  })

  const guasto = (payload: object) =>
    app.inject({ method: 'POST', url: '/__controllo/guasto', payload })

  it('un guasto per servizio non tocca gli altri servizi', async () => {
    const intestazioni = await intestazioniAutenticate()
    await guasto({ servizio: 'formulari', stato: 503, volte: -1 })
    expect((await chiama('/formulari/v1.0/status')).stato).toBe(503)
    expect((await chiama('/vidimazione-formulari/v1.0/status', intestazioni)).stato).toBe(200)
    expect((await chiama('/codifiche/v1.0/status', intestazioni)).stato).toBe(200)
    await guasto({ servizio: 'vidimazione-formulari', stato: 503, volte: -1 })
    expect((await chiama('/vidimazione-formulari/v1.0/status')).stato).toBe(503)
    expect((await chiama('/formulari/v1.0/status', await intestazioniAutenticate())).stato).toBe(
      200
    )
  })

  it('volte -1 dura finche non si toglie con DELETE', async () => {
    await guasto({ stato: 502, volte: -1 })
    for (let i = 0; i < 4; i++) expect((await chiama('/codifiche/v1.0/status')).stato).toBe(502)
    await app.inject({ method: 'DELETE', url: '/__controllo/guasto' })
    expect((await chiama('/codifiche/v1.0/status', await intestazioniAutenticate())).stato).toBe(
      200
    )
  })

  it('le richieste a un altro servizio non consumano le volte', async () => {
    await guasto({ servizio: 'formulari', stato: 503, volte: 1 })
    await chiama('/codifiche/v1.0/status')
    expect((await chiama('/formulari/v1.0/status')).stato).toBe(503)
    expect((await chiama('/formulari/v1.0/status', await intestazioniAutenticate())).stato).toBe(
      200
    )
  })

  it('ritardo_ms: risposta corretta ma lenta', async () => {
    await guasto({ servizio: 'codifiche', ritardo_ms: 300, volte: 1 })
    const r = await chiama('/codifiche/v1.0/status', await intestazioniAutenticate())
    expect(r.stato).toBe(200)
    expect(r.ms).toBeGreaterThanOrEqual(290)
  })

  it('tipo connessione: errore di socket lato client', async () => {
    await guasto({ tipo: 'connessione', volte: 1 })
    const r = await chiama('/codifiche/v1.0/status')
    expect(r.stato).toBeUndefined()
    expect(['ECONNRESET', 'socket hang up']).toContain(r.errore)
    expect((await chiama('/codifiche/v1.0/status', await intestazioniAutenticate())).stato).toBe(
      200
    )
  })

  it('per_secondi scade da solo', async () => {
    await guasto({ stato: 503, per_secondi: 0.3 })
    expect((await chiama('/codifiche/v1.0/status')).stato).toBe(503)
    await attendi(400)
    expect((await chiama('/codifiche/v1.0/status', await intestazioniAutenticate())).stato).toBe(
      200
    )
  })

  it('/__controllo e /__salute funzionano con un guasto globale attivo', async () => {
    await guasto({ stato: 503, volte: -1 })
    expect((await chiama('/__salute')).stato).toBe(200)
    const r = await app.inject({
      method: 'POST',
      url: '/__controllo/stato-api',
      payload: { servizio: 'codifiche' },
    })
    expect(r.statusCode).toBe(200)
  })

  it('input non validi: 400', async () => {
    for (const payload of [
      { stato: 503, per_secondi: 0 },
      { stato: 503, per_secondi: -3 },
      { stato: 503, volte: 0 },
      { stato: 503, volte: -2 },
      { ritardo_ms: -5 },
      { stato: 99 },
      { stato: 503, servizio: 'inesistente' },
    ]) {
      expect((await guasto(payload)).statusCode).toBe(400)
    }
  })

  it('il corpo storico {stato, volte} resta valido; senza stato/ritardo/tipo e 400', async () => {
    expect((await guasto({ stato: 503, volte: 2 })).json()).toEqual({ impostato: true })
    expect((await guasto({ volte: 2 })).statusCode).toBe(400)
  })
})
