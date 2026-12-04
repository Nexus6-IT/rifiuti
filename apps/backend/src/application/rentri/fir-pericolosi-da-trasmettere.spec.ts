import {
  GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT,
  giorniAvvisoTrasmissionePericolosi,
} from './fir-pericolosi-da-trasmettere'

describe('giorniAvvisoTrasmissionePericolosi', () => {
  it('senza configurazione vale il default prudente', () => {
    expect(giorniAvvisoTrasmissionePericolosi({})).toBe(
      GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT
    )
  })

  it('legge la variabile d’ambiente quando e un intero ragionevole (anche 0)', () => {
    expect(
      giorniAvvisoTrasmissionePericolosi({ RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI: '10' })
    ).toBe(10)
    expect(giorniAvvisoTrasmissionePericolosi({ RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI: '0' })).toBe(
      0
    )
  })

  it('un valore non valido o fuori scala non spegne l’avviso: torna il default', () => {
    for (const v of ['', 'boh', '-3', '4.5x', '9999', '400']) {
      expect(giorniAvvisoTrasmissionePericolosi({ RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI: v })).toBe(
        GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT
      )
    }
  })
})
