import { creaApp } from '../src/app'

const SERVIZI = ['formulari', 'ca-rentri', 'codifiche', 'anagrafiche', 'dati-registri']

describe('GET /status pilotabile (K1)', () => {
  it.each(SERVIZI)('%s risponde Ok di default', async servizio => {
    const app = creaApp()
    const r = await app.inject({ method: 'GET', url: `/${servizio}/v1.0/status` })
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
    const f = await app.inject({ method: 'GET', url: '/formulari/v1.0/status' })
    expect(f.json()).toEqual({
      status: 'Planned',
      warnings: ['w'],
      planned_notices: ['Manutenzione domenica'],
    })
    const c = await app.inject({ method: 'GET', url: '/codifiche/v1.0/status' })
    expect(c.json().status).toBe('Ok')
    await app.close()
  })

  it('senza servizio risponde 400 e azzera ripristina Ok', async () => {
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
    expect((await app.inject({ method: 'GET', url: '/codifiche/v1.0/status' })).json().status).toBe(
      'Ok'
    )
    await app.close()
  })
})
