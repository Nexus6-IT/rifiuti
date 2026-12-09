import { Archivio } from '../src/stato/archivio'
import { creaApp } from '../src/app'

describe('Ente automatico (completamento automatico delle transazioni, solo CI e2e)', () => {
  it('di default le transazioni restano in elaborazione: decide il test', () => {
    const archivio = new Archivio()
    const id = archivio.creaTransazione()
    expect(archivio.leggiTransazione(id)?.stato).toBe('in_elaborazione')
  })

  it('acceso, conclude da sole le operazioni con esito positivo (e quello indicato)', () => {
    const archivio = new Archivio()
    archivio.completamentoAutomatico = true
    const id = archivio.creaTransazione(undefined, undefined, { token: 'T' })
    const t = archivio.leggiTransazione(id)
    expect(t?.stato).toBe('completata')
    expect(t?.esito).toMatchObject({ errore: false, esito: { token: 'T' } })
  })

  it('le creazioni restano manuali anche se acceso: il loro esito porta il numero del FIR', () => {
    const archivio = new Archivio()
    archivio.completamentoAutomatico = true
    const id = archivio.creaTransazione({ dati_partenza: {} })
    expect(archivio.leggiTransazione(id)?.stato).toBe('in_elaborazione')
  })

  it('il canale di controllo lo accende e lo spegne', async () => {
    const app = creaApp()
    const acceso = await app.inject({
      method: 'POST',
      url: '/__controllo/completamento-automatico',
      payload: { attivo: true },
    })
    expect(acceso.json()).toEqual({ attivo: true, creazioni: false })
    const spento = await app.inject({
      method: 'POST',
      url: '/__controllo/completamento-automatico',
      payload: { attivo: false },
    })
    expect(spento.json()).toEqual({ attivo: false, creazioni: false })
    await app.close()
  })

  it('con le creazioni automatiche (opt-in) anche la creazione si conclude da sola, col numero richiesto', () => {
    const archivio = new Archivio()
    archivio.completamentoAutomatico = true
    archivio.creazioniAutomatiche = true
    const id = archivio.creaTransazione({ dati_partenza: { numero_fir: 'BCDF000001XY' } })
    const t = archivio.leggiTransazione(id)
    expect(t?.stato).toBe('completata')
    expect(t?.esito).toMatchObject({ errore: false, esito: { numero_fir: 'BCDF000001XY' } })
    expect(archivio.leggiFormulario('BCDF000001XY')).toBeDefined()
  })

  it('il canale di controllo accende le creazioni automatiche e azzera le spegne', async () => {
    const app = creaApp()
    const r = await app.inject({
      method: 'POST',
      url: '/__controllo/completamento-automatico',
      payload: { attivo: true, creazioni: true },
    })
    expect(r.json()).toEqual({ attivo: true, creazioni: true })
    await app.inject({ method: 'POST', url: '/__controllo/azzera' })
    const dopo = await app.inject({
      method: 'POST',
      url: '/__controllo/completamento-automatico',
      payload: { attivo: true },
    })
    expect(dopo.json()).toEqual({ attivo: true, creazioni: false })
    await app.close()
  })
})
