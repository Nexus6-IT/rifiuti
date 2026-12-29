import { eRitiroAdr, quantitaInKg } from './quantita'

describe('quantitaInKg', () => {
  it('converte le tonnellate e lascia i chili come sono', () => {
    expect(quantitaInKg(2, 'T')).toBe(2000)
    expect(quantitaInKg(350, 'KG')).toBe(350)
  })

  it("non distingue maiuscole e minuscole nell'unità", () => {
    expect(quantitaInKg(350, 'kg')).toBe(quantitaInKg(350, 'KG'))
    expect(quantitaInKg(2, 't')).toBe(2000)
  })

  it('una quantità in tonnellate con decimali non porta il rumore della virgola mobile', () => {
    // 1.005 * 1000 in virgola mobile fa 1004.9999999999999
    expect(quantitaInKg(1.005, 'T')).toBe(1005)
  })

  it('le unità che non sono di massa danno null', () => {
    expect(quantitaInKg(100, 'LITRI')).toBeNull()
    expect(quantitaInKg(3, 'M3')).toBeNull()
  })
})

describe('eRitiroAdr', () => {
  it("è ADR se il codice CER porta l'asterisco", () => {
    expect(eRitiroAdr('13 02 05*')).toBe(true)
    expect(eRitiroAdr('13 02 05* ')).toBe(true)
    expect(eRitiroAdr('20 03 01')).toBe(false)
  })
})
