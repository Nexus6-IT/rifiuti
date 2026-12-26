import {
  formattaImportoRicevuto,
  TIPI_DOCUMENTO_RICEVUTI,
  tipoDocumentoRicevuto,
} from './fatture-ricevute.model'

describe('modello delle fatture ricevute', () => {
  it('importo in italiano con la divisa', () => {
    expect(formattaImportoRicevuto('1234.56', 'EUR')).toBe('1.234,56 €')
    expect(formattaImportoRicevuto('-5.00', 'EUR')).toBe('-5,00 €')
    expect(formattaImportoRicevuto('10.5', 'USD')).toBe('10,50 USD')
  })

  it('tipo documento: etichetta nota, altrimenti il codice', () => {
    expect(tipoDocumentoRicevuto('TD16')).toBe(TIPI_DOCUMENTO_RICEVUTI['TD16'])
    expect(tipoDocumentoRicevuto('TD99')).toBe('TD99')
  })
})
