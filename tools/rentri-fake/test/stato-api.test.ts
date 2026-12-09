import { creaApp } from '../src/app'
import { intestazioniAutenticate } from './aiuti/token'

const SERVIZI = [
  'formulari',
  'ca-rentri',
  'codifiche',
  'anagrafiche',
  'dati-registri',
  'vidimazione-formulari',
]

describe('GET /status pilotabile (K1)', () => {
  it.each(SERVIZI)('%s senza credenziale risponde 403', async servizio => {
    const app = creaApp()
    const r = await app.inject({ method: 'GET', url: `/${servizio}/v1.0/status` })
    expect(r.statusCode).toBe(403)
    await app.close()
  })

  it.each(SERVIZI)('%s con credenziale risponde Ok di default', async servizio => {
    const app = creaApp()
    const r = await app.inject({
      method: 'GET',
      url: `/${servizio}/v1.0/status`,
      headers: await intestazioniAutenticate(),
    })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ status: 'Ok', warnings: [], planned_notices: [] })
    await app.close()
  })

  it('restituisce Warning e planned_notices impostati, solo per quel servizio', async () => {
    const app = creaApp()
    await app.inject({
      method: 'POST',
      url: '/__controllo/stato-api',
      payload: {
        servizio: 'formulari',
        status: 'Planned',
        warnings: ['w'],
        planned_notices: ['Manutenzione domenica'],
      },
    })
    const f = await app.inject({
      method: 'GET',
      url: '/formulari/v1.0/status',
      headers: await intestazioniAutenticate(),
    })
    expect(f.json()).toEqual({
      status: 'Planned',
      warnings: ['w'],
      planned_notices: ['Manutenzione domenica'],
    })
    const c = await app.inject({
      method: 'GET',
      url: '/codifiche/v1.0/status',
      headers: await intestazioniAutenticate(),
    })
    expect(c.json().status).toBe('Ok')
    await app.close()
  })

  it('senza servizio o con servizio sconosciuto risponde 400; azzera ripristina Ok', async () => {
    const app = creaApp()
    expect(
      (await app.inject({ method: 'POST', url: '/__controllo/stato-api', payload: {} })).statusCode
    ).toBe(400)
    await app.inject({
      method: 'POST',
      url: '/__controllo/stato-api',
      payload: { servizio: 'codifiche', status: 'Warning' },
    })
    await app.inject({ method: 'POST', url: '/__controllo/azzera' })
    const dopo = await app.inject({
      method: 'GET',
      url: '/codifiche/v1.0/status',
      headers: await intestazioniAutenticate(),
    })
    expect(dopo.json().status).toBe('Ok')
    await app.close()
  })
})
