import { SOGLIE_DEFAULT, leggiSoglie } from './soglie'

describe('leggiSoglie', () => {
  it('senza variabili restituisce i default', () => {
    expect(leggiSoglie({})).toEqual(SOGLIE_DEFAULT)
  })

  it('legge i valori validi', () => {
    const s = leggiSoglie({
      RENTRI_CONTINUITA_FINESTRA_S: '120',
      RENTRI_CONTINUITA_RIENTRO_S: '900',
      RENTRI_CONTINUITA_LATENZA_LENTA_MS: '2500',
    })
    expect(s.finestraS).toBe(120)
    expect(s.rientroS).toBe(900)
    expect(s.latenzaLentaMs).toBe(2500)
  })

  it.each(['abc', '', '  ', 'NaN', '-5', '0', 'Infinity', '1e999', '0x10', '2.5', '1e3'])(
    'valore %p -> default e nessun NaN',
    v => {
      const avvisi: string[] = []
      const s = leggiSoglie({ RENTRI_CONTINUITA_FINESTRA_S: v }, m => avvisi.push(m))
      expect(s.finestraS).toBe(SOGLIE_DEFAULT.finestraS)
      expect(Number.isNaN(s.finestraS)).toBe(false)
      // la stringa vuota o solo spazi equivale a "non impostata": nessun avviso
      if (v.trim() !== '') expect(avvisi).toHaveLength(1)
      else expect(avvisi).toHaveLength(0)
    }
  )

  it('tutti i campi numerici restano finiti con ambiente sporco', () => {
    const s = leggiSoglie(
      Object.fromEntries(
        [
          'RENTRI_CONTINUITA_MIN_ESITI',
          'RENTRI_CONTINUITA_QUOTA_INDISPONIBILE_PCT',
          'RENTRI_CONTINUITA_QUOTA_LENTO_PCT',
          'RENTRI_CONTINUITA_QUOTA_RIENTRO_LENTO_PCT',
          'RENTRI_CONTINUITA_AZIENDE_MIN',
          'RENTRI_CONTINUITA_SONDE_FALLITE',
          'RENTRI_CONTINUITA_SONDE_OK',
          'RENTRI_CONTINUITA_ESITI_OK_RIPRESA',
          'RENTRI_CONTINUITA_COPIA_GIORNI',
          'RENTRI_RIALLINEAMENTO_AZIENDE_PER_GIRO',
          'RENTRI_RIPARTENZA_MINUTI',
        ].map(k => [k, 'xx'])
      )
    )
    for (const v of Object.values(s)) expect(Number.isFinite(v)).toBe(true)
  })

  it('le quote in percentuale devono stare tra 1 e 100', () => {
    expect(
      leggiSoglie({ RENTRI_CONTINUITA_QUOTA_INDISPONIBILE_PCT: '150' }).quotaIndisponibile
    ).toBe(SOGLIE_DEFAULT.quotaIndisponibile)
    expect(
      leggiSoglie({ RENTRI_CONTINUITA_QUOTA_INDISPONIBILE_PCT: '40' }).quotaIndisponibile
    ).toBe(0.4)
  })

  it('la scadenza del passivo vale 15 minuti di default e si legge dall ambiente', () => {
    expect(SOGLIE_DEFAULT.scadenzaPassivoS).toBe(900)
    expect(leggiSoglie({}).scadenzaPassivoS).toBe(900)
    expect(leggiSoglie({ RENTRI_CONTINUITA_SCADENZA_PASSIVO_S: '120' }).scadenzaPassivoS).toBe(120)
    expect(leggiSoglie({ RENTRI_CONTINUITA_SCADENZA_PASSIVO_S: 'x' }).scadenzaPassivoS).toBe(900)
  })
})
