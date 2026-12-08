import { creaApp } from '../src/app'
import { siti } from '../src/stato/fixture-anagrafiche'

/**
 * Canale di controllo `POST /__controllo/sito`: aggiunge un'unita' locale all'operatore di fixture. Serve alla CI
 * e2e, dove il backend accetta solo numeri di sito nel formato dell'ente (`OP1234ABC123456-RM1234`) e la fixture ha
 * soltanto `MI00001234-001/002`: senza, nessun registro dell'azienda di prova avrebbe una sede nota alla fake.
 */
const SITO = 'OP1234ABC000777-AB0777'

describe('Canale di controllo: sito aggiuntivo', () => {
  afterEach(() => {
    const i = siti.findIndex(s => s.numIscrSito === SITO)
    if (i >= 0) siti.splice(i, 1)
  })

  it('un registro su un sito sconosciuto e rifiutato (404), poi il sito si aggiunge e il registro si apre', async () => {
    const app = creaApp()
    const prima = await app.inject({
      method: 'POST',
      url: '/__controllo/registri/registro',
      payload: { num_iscr_sito: SITO, attivita: ['Produzione'] },
    })
    expect(prima.statusCode).toBe(404)

    const aggiunto = await app.inject({
      method: 'POST',
      url: '/__controllo/sito',
      payload: { num_iscr_sito: SITO },
    })
    expect(aggiunto.statusCode).toBe(200)
    expect(aggiunto.json()).toEqual({ num_iscr_sito: SITO, aggiunto: true })

    const dopo = await app.inject({
      method: 'POST',
      url: '/__controllo/registri/registro',
      payload: { num_iscr_sito: SITO, attivita: ['Produzione'] },
    })
    expect(dopo.statusCode).toBe(200)
    expect(dopo.json().identificativo).toMatch(/^R[0-9A-Z]{10}$/)
    await app.close()
  })

  it('e idempotente: un secondo inserimento non duplica il sito', async () => {
    const app = creaApp()
    const chiama = () =>
      app.inject({ method: 'POST', url: '/__controllo/sito', payload: { num_iscr_sito: SITO } })
    expect((await chiama()).json().aggiunto).toBe(true)
    expect((await chiama()).json().aggiunto).toBe(false)
    expect(siti.filter(s => s.numIscrSito === SITO)).toHaveLength(1)
    await app.close()
  })

  it('appartiene all operatore di fixture (come i siti MI00001234)', async () => {
    const app = creaApp()
    await app.inject({ method: 'POST', url: '/__controllo/sito', payload: { num_iscr_sito: SITO } })
    expect(siti.find(s => s.numIscrSito === SITO)?.numIscrOperatore).toBe('MI00001234')
    await app.close()
  })

  it('rifiuta un corpo senza num_iscr_sito', async () => {
    const app = creaApp()
    const r = await app.inject({ method: 'POST', url: '/__controllo/sito', payload: {} })
    expect(r.statusCode).toBe(400)
    await app.close()
  })
})
