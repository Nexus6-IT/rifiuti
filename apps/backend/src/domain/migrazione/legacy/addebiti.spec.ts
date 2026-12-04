import {
  decodificaCascataLegacy,
  decodificaCodiceAddebito,
  decodificaPrezzoLegacy,
  decodificaTipoProvvigioneLegacy,
} from './addebiti'

/**
 * I12a T1: decodifica degli importi e dei codici di `ADDEBITI` (fixture SINTETICHE, nessun `.bak`).
 * Forme PRESUNTE (T0 le conferma sul .bak del cliente): prezzo it-IT `12,5`, sconto e provvigione a
 * cascata `10+5`, tipo provvigione `1` scontato / `2` lordo.
 */
describe('I12a: decodificaPrezzoLegacy (decimale esatto, mai float)', () => {
  const v = (t: string | null) => {
    const e = decodificaPrezzoLegacy(t)
    if (!e.ok) throw new Error(e.codice)
    return e.valore
  }

  it.each([
    ['12,5', '12.5'],
    ['12,50', '12.5'],
    ['0,10', '0.1'],
    ['0,000001', '0.000001'],
    ['1.234,56', '1234.56'],
    ['00012', '12'],
    ['12345678,123456', '12345678.123456'],
    [' 7 ', '7'],
  ])('%s -> %s', (ingresso, atteso) => {
    expect(v(ingresso)).toEqual({ prezzo: atteso, arrotondato: false, zero: false })
  })

  it('zero = nessun prezzo (decisione 04/12), segnalato', () => {
    for (const z of ['0', '0,00', '000', '0,000000'])
      expect(v(z)).toEqual({ prezzo: null, arrotondato: false, zero: true })
    expect(v('0,0000001')).toEqual({ prezzo: null, arrotondato: true, zero: true })
  })

  it('vuoto o null: nessun prezzo', () => {
    expect(v('')).toEqual({ prezzo: null, arrotondato: false, zero: false })
    expect(v(null)).toEqual({ prezzo: null, arrotondato: false, zero: false })
    expect(v('   ')).toEqual({ prezzo: null, arrotondato: false, zero: false })
  })

  it('oltre sei decimali: arrotondamento meta per eccesso, segnalato', () => {
    expect(v('0,1234564')).toEqual({ prezzo: '0.123456', arrotondato: true, zero: false })
    expect(v('0,1234565')).toEqual({ prezzo: '0.123457', arrotondato: true, zero: false })
    expect(v('0,1234569')).toEqual({ prezzo: '0.123457', arrotondato: true, zero: false })
    // il riporto attraversa le cifre: 0,9999995 -> 1
    expect(v('0,9999995')).toEqual({ prezzo: '1', arrotondato: true, zero: false })
    expect(v('12,5000004')).toEqual({ prezzo: '12.5', arrotondato: true, zero: false })
    expect(v('1,0000001')).toEqual({ prezzo: '1', arrotondato: true, zero: false })
  })

  it('il riporto che supera le otto cifre intere e rifiutato', () => {
    const e = decodificaPrezzoLegacy('99999999,9999995')
    expect(e.ok).toBe(false)
  })

  it('nessuna perdita di precisione dove un double sbaglia', () => {
    expect(v('0,3')).toEqual({ prezzo: '0.3', arrotondato: false, zero: false })
  })

  it.each([
    '-1',
    '-0,5',
    '1.234',
    '12.5',
    '1e3',
    'abc',
    '12,5,3',
    '1,2.3',
    '123456789',
    ',5',
    '1,',
    '€5',
  ])('rifiuta %s', ingresso => {
    const e = decodificaPrezzoLegacy(ingresso)
    expect(e.ok).toBe(false)
    if (!e.ok) {
      expect(e.codice).toBe('PREZZO_NON_VALIDO')
      expect(e.dettaglio).not.toContain(ingresso.trim())
    }
  })
})

describe('I12a: decodificaCascataLegacy (sconto e provvigione)', () => {
  const v = (t: string | null) => {
    const e = decodificaCascataLegacy(t)
    if (!e.ok) throw new Error(e.codice)
    return e.valore
  }

  it.each([
    ['10', '10'],
    ['10+5', '10+5'],
    ['10 + 5,5', '10+5.5'],
    ['10,50', '10.5'],
    ['05', '5'],
    ['99,99', '99.99'],
    ['10+5+2,5', '10+5+2.5'],
  ])('%s -> %s', (ingresso, atteso) => expect(v(ingresso)).toBe(atteso))

  it('vuoto, null e tutto zero: nessuna cascata', () => {
    expect(v('')).toBeNull()
    expect(v(null)).toBeNull()
    expect(v('0')).toBeNull()
    expect(v('0+0,0')).toBeNull()
  })

  it('uno zero fra termini positivi resta (la cascata e la stessa formula del gestionale)', () => {
    expect(v('10+0')).toBe('10+0')
  })

  it.each(['10+5+2+1', '100', '10,555', '-5', '10++5', '+5', '5+', '10%', 'abc', '1.234,5'])(
    'rifiuta %s',
    ingresso => {
      const e = decodificaCascataLegacy(ingresso)
      expect(e.ok).toBe(false)
      if (!e.ok) expect(e.codice).toBe('CASCATA_NON_VALIDA')
    }
  )
})

describe('I12a: decodificaCodiceAddebito', () => {
  it.each([
    ['1', '00001'],
    ['12', '00012'],
    ['00012', '00012'],
    [' 99999 ', '99999'],
  ])('%s -> %s', (i, o) => {
    const e = decodificaCodiceAddebito(i)
    expect(e.ok && e.valore).toBe(o)
  })

  it.each(['', '00000', '123456', 'A12', '1.5', '-1'])('rifiuta «%s»', i => {
    const e = decodificaCodiceAddebito(i)
    expect(e.ok).toBe(false)
  })
})

describe('I12a: decodificaTipoProvvigioneLegacy', () => {
  it('vuoto e 1 = scontato; 2 = lordo', () => {
    expect(decodificaTipoProvvigioneLegacy('')).toEqual({ ok: true, valore: 'SCONTATO' })
    expect(decodificaTipoProvvigioneLegacy(null)).toEqual({ ok: true, valore: 'SCONTATO' })
    expect(decodificaTipoProvvigioneLegacy('1')).toEqual({ ok: true, valore: 'SCONTATO' })
    expect(decodificaTipoProvvigioneLegacy('2')).toEqual({ ok: true, valore: 'LORDO' })
  })
  it('qualsiasi altro valore e un errore, mai un ripiego', () => {
    for (const x of ['0', '3', 'S', 'L']) {
      const e = decodificaTipoProvvigioneLegacy(x)
      expect(e.ok).toBe(false)
    }
  })
})
