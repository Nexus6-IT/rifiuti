import { STATI_PACCHETTO, type StatoPacchetto } from './codici'
import { TRANSIZIONI_AMMESSE, transizioneAmmessa } from './stati'

const AMMESSE: [StatoPacchetto, StatoPacchetto][] = [
  ['DA_VERSARE', 'IN_VERSAMENTO'],
  ['IN_VERSAMENTO', 'VERSATO'],
  ['IN_VERSAMENTO', 'DA_VERSARE'],
  ['IN_VERSAMENTO', 'ERRORE_VERSAMENTO'],
  ['IN_VERSAMENTO', 'RIFIUTATO'],
  ['IN_VERSAMENTO', 'INCERTO'],
  ['INCERTO', 'VERSATO'],
  ['INCERTO', 'DA_VERSARE'],
  ['VERSATO', 'CONSERVATO'],
  ['VERSATO', 'RIFIUTATO'],
  ['DA_VERSARE', 'ANNULLATO'],
  // B1 (C8): uscita da ERRORE_VERSAMENTO e da RIFIUTATO con sorgente alterata, solo ADMIN.
  ['ERRORE_VERSAMENTO', 'ANNULLATO'],
  ['RIFIUTATO', 'ANNULLATO'],
]

describe('transizioneAmmessa', () => {
  it.each(AMMESSE)('%s -> %s e ammessa', (da, a) => {
    expect(transizioneAmmessa(da, a)).toBe(true)
  })

  const tutte = STATI_PACCHETTO.flatMap(da => STATI_PACCHETTO.map(a => [da, a] as const))
  const vietate = tutte.filter(([da, a]) => !AMMESSE.some(([d, n]) => d === da && n === a))

  it.each(vietate)('%s -> %s e vietata', (da, a) => {
    expect(transizioneAmmessa(da, a)).toBe(false)
  })

  it('copre tutte le coppie degli stati (8 x 8)', () => {
    expect(AMMESSE.length + vietate.length).toBe(64)
  })

  it("l'elenco esportato coincide con la tabella del piano", () => {
    expect([...TRANSIZIONI_AMMESSE].sort()).toEqual([...AMMESSE].sort())
  })

  it('dagli stati terminali non si esce (uniche eccezioni: ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO)', () => {
    for (const da of ['CONSERVATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO'] as const) {
      for (const a of STATI_PACCHETTO) {
        const eccezione = (da === 'ERRORE_VERSAMENTO' || da === 'RIFIUTATO') && a === 'ANNULLATO'
        expect(transizioneAmmessa(da, a)).toBe(eccezione)
      }
    }
  })
})
