import { Registri } from '../src/stato/registri'
import { creaApp } from '../src/app'

/**
 * `ultima-validazione`: l'id dell'ultima transazione `ValidaRegistro` di un registro. Serve alla CI e2e, che deve
 * concludere dal canale di controllo la validazione di un'esportazione (come fa per i movimenti con
 * `ultima-transazione`, che riguarda SOLO le transazioni `Movimenti`).
 */
describe('Registri: ultima transazione di validazione', () => {
  it('ricorda l ultima per registro e non la confonde con quella dei movimenti', () => {
    const registri = new Registri()
    expect(registri.ultimaTransazioneValidazioneDi('R1')).toBeUndefined()
    const prima = registri.creaTransazioneValidaRegistro('R1', {})
    const seconda = registri.creaTransazioneValidaRegistro('R1', {})
    const altroRegistro = registri.creaTransazioneValidaRegistro('R2', {})
    expect(registri.ultimaTransazioneValidazioneDi('R1')).toBe(seconda)
    expect(registri.ultimaTransazioneValidazioneDi('R1')).not.toBe(prima)
    expect(registri.ultimaTransazioneValidazioneDi('R2')).toBe(altroRegistro)
    expect(registri.ultimaTransazioneMovimentiDi('R1')).toBeUndefined()
  })

  it('l azzeramento la dimentica', () => {
    const registri = new Registri()
    registri.creaTransazioneValidaRegistro('R1', {})
    registri.azzera()
    expect(registri.ultimaTransazioneValidazioneDi('R1')).toBeUndefined()
  })
})

describe('Canale di controllo: ultima-validazione', () => {
  it('senza validazioni risponde 404', async () => {
    const app = creaApp()
    const r = await app.inject({
      method: 'GET',
      url: '/__controllo/dati-registri/ultima-validazione/RNONESISTE1',
    })
    expect(r.statusCode).toBe(404)
    await app.close()
  })
})
