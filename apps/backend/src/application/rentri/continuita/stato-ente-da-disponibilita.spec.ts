import { SERVIZI_RENTRI } from '../../../domain/rentri/continuita/codici'
import { StatoEnteDaDisponibilita } from './stato-ente-da-disponibilita'

describe('StatoEnteDaDisponibilita', () => {
  it('legge lo stato di ogni servizio da DisponibilitaRentriService', async () => {
    const leggiStato = jest.fn(async (s: string) => ({
      stato: s === 'FORMULARI' ? 'NON_DISPONIBILE' : 'OPERATIVO',
      dal: null,
    }))
    const r = await new StatoEnteDaDisponibilita({ leggiStato } as never).leggiTutti()
    expect(Object.keys(r).sort()).toEqual([...SERVIZI_RENTRI].sort())
    expect(r.FORMULARI).toEqual({ stato: 'NON_DISPONIBILE', dal: null })
    expect(r.CA_RENTRI?.stato).toBe('OPERATIVO')
  })
})
