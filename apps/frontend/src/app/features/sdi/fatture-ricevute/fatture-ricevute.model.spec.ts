import {
  formattaImportoRicevuto,
  testoMotivoScarto,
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

  it('motivo di scarto: testo, col prefisso SCARTATA: e ripiego per i codici ignoti', () => {
    expect(testoMotivoScarto('CESSIONARIO_DIVERSO')).toContain('un’altra azienda')
    expect(testoMotivoScarto('SCARTATA:FILE_NON_VALIDO')).toBe('file non valido')
    expect(testoMotivoScarto('SCARTATA:PROVIDER_NON_DISPONIBILE')).toBe(
      'non è stato possibile scaricarla dal provider SDI: caricala a mano'
    )
    expect(testoMotivoScarto('SCARTATA:ERRORE_ARCHIVIAZIONE')).toBe(
      'non è stato possibile archiviarla: caricala a mano'
    )
    expect(testoMotivoScarto('ID_PROVIDER_NON_VALIDO')).toBe(
      'il provider ha inviato un identificativo non valido'
    )
    expect(testoMotivoScarto('SCARTATA:INDIRIZZO_SOSTITUITO')).toBe(
      'arrivata dal collegamento precedente: caricala a mano'
    )
    expect(testoMotivoScarto('FATTURA_NON_DISPONIBILE')).toContain('caricalo a mano')
    expect(testoMotivoScarto('AMBIENTE_DIVERSO')).toContain('un altro ambiente')
    expect(testoMotivoScarto('AMBIENTE_DIVERSO')).toContain(
      'se è una fattura vera, caricala a mano'
    )
    expect(testoMotivoScarto('AZIENDA_SENZA_IDENTITA_FISCALE')).toContain('partita IVA')
    expect(testoMotivoScarto('SCARTATA:BOH')).toBe('motivo non riconosciuto')
    expect(testoMotivoScarto('toString')).toBe('motivo non riconosciuto')
  })
})
