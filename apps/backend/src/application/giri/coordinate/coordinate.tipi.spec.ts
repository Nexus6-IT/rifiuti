import { geocodificaEsternaAttiva } from './geocodifica.porta'
import { indirizzoGeocodificabile, personaFisica } from './coordinate.tipi'

const SEDE = {
  via: ' Via Roma ',
  civico: '1',
  cap: '71100',
  comune: 'Foggia',
  provincia: 'fg',
}

describe('persona fisica e indirizzo che puo uscire', () => {
  it.each([null, undefined, '', '   ', '00000000000', '123', 'RSSMRA80A01'])(
    'P.IVA %p: persona fisica, nessun indirizzo',
    partitaIva => {
      expect(personaFisica(partitaIva)).toBe(true)
      expect(indirizzoGeocodificabile({ ...SEDE, partitaIva })).toBeNull()
    }
  )

  it('azienda con indirizzo completo: solo i cinque campi, senza spazi ai bordi', () => {
    expect(personaFisica('12345678903')).toBe(false)
    expect(indirizzoGeocodificabile({ ...SEDE, partitaIva: '12345678903' })).toEqual({
      via: 'Via Roma',
      civico: '1',
      cap: '71100',
      comune: 'Foggia',
      provincia: 'FG',
    })
  })

  it.each(['via', 'civico', 'cap', 'comune', 'provincia'])('senza %s: indirizzo incompleto', c => {
    expect(indirizzoGeocodificabile({ ...SEDE, partitaIva: '12345678903', [c]: '  ' })).toBeNull()
  })
})

describe('kill switch della geocodifica esterna', () => {
  it.each(['true', ' TRUE '])('%p accende', v => {
    expect(geocodificaEsternaAttiva({ GEOCODIFICA_ESTERNA_ATTIVA: v })).toBe(true)
  })
  it.each([undefined, '', '1', 'yes', 'false', 'on'])('%p lascia spento', v => {
    expect(geocodificaEsternaAttiva({ GEOCODIFICA_ESTERNA_ATTIVA: v })).toBe(false)
  })
})
