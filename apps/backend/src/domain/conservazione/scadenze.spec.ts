import {
  TERMINI_CONSERVAZIONE_ANNI,
  TERMINI_DA_VERIFICARE_CON_LEGALE,
  scadenzaVersamento,
  terminiConservazioneAnni,
} from './scadenze'

const d = (s: string): Date => new Date(`${s}T00:00:00.000Z`)

describe('scadenzaVersamento', () => {
  it('registro: prima registrazione 13/02/2025 -> 12/02/2026', () => {
    expect(scadenzaVersamento({ tipo: 'REGISTRO', primaRegistrazione: d('2025-02-13') })).toEqual(
      d('2026-02-12')
    )
  })

  it('registro: 1 gennaio -> 31 dicembre', () => {
    expect(scadenzaVersamento({ tipo: 'REGISTRO', primaRegistrazione: d('2025-01-01') })).toEqual(
      d('2025-12-31')
    )
  })

  it('fattura: 3 mesi dal termine della dichiarazione (parametro)', () => {
    expect(scadenzaVersamento({ tipo: 'FATTURA', termineDichiarazione: d('2025-10-31') })).toEqual(
      d('2026-01-31')
    )
    expect(scadenzaVersamento({ tipo: 'FATTURA', termineDichiarazione: d('2025-11-30') })).toEqual(
      d('2026-02-28')
    )
    expect(scadenzaVersamento({ tipo: 'FATTURA', termineDichiarazione: d('2025-12-31') })).toEqual(
      d('2026-03-31')
    )
  })

  it('fattura: giorno inesistente nel mese di arrivo -> ultimo giorno', () => {
    expect(scadenzaVersamento({ tipo: 'FATTURA', termineDichiarazione: d('2025-11-30') })).toEqual(
      d('2026-02-28')
    )
  })

  it('FIR: nessuna scadenza', () => {
    expect(scadenzaVersamento({ tipo: 'FIR' })).toBeNull()
  })

  it('data non valida -> errore', () => {
    expect(() =>
      scadenzaVersamento({ tipo: 'REGISTRO', primaRegistrazione: new Date('x') })
    ).toThrow()
  })
})

describe('termini di conservazione', () => {
  it('registro 3, FIR 3, fattura 10 anni, marcati da verificare con il legale', () => {
    expect(TERMINI_CONSERVAZIONE_ANNI).toEqual({ REGISTRO: 3, FIR: 3, FATTURA: 10 })
    expect(terminiConservazioneAnni('FATTURA')).toBe(10)
    expect(TERMINI_DA_VERIFICARE_CON_LEGALE).toBe(true)
  })
})
