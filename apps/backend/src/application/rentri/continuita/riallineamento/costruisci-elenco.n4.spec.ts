import { CostruisciElencoUseCase } from './costruisci-elenco.use-case'

/**
 * n4 del ricontrollo K8a: `ricostruisciPerAnnulliMancanti` non si ferma al primo periodo in errore. Gli altri periodi
 * dell'azienda si ricostruiscono lo stesso e l'errore si registra.
 */
describe('CostruisciElencoUseCase.ricostruisciPerAnnulliMancanti (n4)', () => {
  it('un periodo in errore non ferma gli altri', async () => {
    const repository = {
      periodiConAnnulliSenzaVoce: jest.fn().mockResolvedValue(['p1', 'p2', 'p3']),
      trovaPeriodo: jest.fn(async (_t: string, id: string) => {
        if (id === 'p2') throw new Error('database non raggiungibile')
        return { id, chiusoIl: new Date('2026-12-01T00:00:00Z') }
      }),
      leggiCandidati: jest.fn().mockResolvedValue({
        identificativiAzienda: [],
        fir: [],
        firDigitali: [],
        registri: [],
      }),
      generaElenco: jest.fn().mockResolvedValue({ nate: 0, totale: 0, elencoSegnato: false }),
    }
    const avvisi = { nascitaElenco: jest.fn().mockResolvedValue(undefined) }
    const uc = new CostruisciElencoUseCase(repository as never, avvisi as never)
    const esiti = await uc.ricostruisciPerAnnulliMancanti('t1')
    expect(esiti.map(e => e.periodoId)).toEqual(['p1', 'p3'])
    expect(repository.trovaPeriodo).toHaveBeenCalledTimes(3)
  })
})
