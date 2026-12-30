/**
 * Dettaglio leggibile di una fattura ricevuta (4.5p): escape, riga sulla conservazione, formati
 * italiani solo sui valori riconosciuti, mai un errore su dati sporchi.
 */
import { renderDettaglioFatturaRicevuta, type DettaglioDaStampare } from './dettaglio-html'

const CONSERVAZIONE =
  'Questo archivio è una copia di consultazione: non sostituisce la conservazione a norma, che resta a carico dell’azienda per 10 anni.'

function dettaglio(
  over: Partial<DettaglioDaStampare> = {},
  dati: object = {}
): DettaglioDaStampare {
  return {
    cedente: 'Fornitore Srl',
    cedenteId: 'IT01234567890',
    tipoDocumento: 'TD01',
    numero: '12/A',
    data: '2026-03-15',
    totale: '1234.56',
    divisa: 'EUR',
    allegati: [],
    prova: false,
    dati: {
      causale: ['Servizio di ritiro'],
      righe: [
        {
          numero: '1',
          descrizione: 'Ritiro',
          quantita: '2.00',
          unitaMisura: 'kg',
          prezzoUnitario: '1012.00000000',
          prezzoTotale: '2024.00',
          aliquotaIva: '22.00',
          natura: null,
        },
      ],
      riepiloghi: [
        {
          aliquotaIva: '22.00',
          natura: null,
          imponibile: '1011.93',
          imposta: '222.63',
          esigibilita: 'I',
        },
      ],
      pagamento: {
        condizioni: 'TP02',
        dettagli: [
          {
            modalita: 'MP05',
            scadenza: '2026-04-30',
            importo: '1234.56',
            iban: 'IT60X0542811101000000123456',
          },
        ],
      },
      totaleCalcolato: false,
      ...dati,
    },
    ...over,
  }
}

describe('renderDettaglioFatturaRicevuta', () => {
  it('una fattura di prova si riconosce in testa al documento, una vera no', () => {
    expect(renderDettaglioFatturaRicevuta(dettaglio({ prova: true }))).toContain(
      '<p class="prova">Fattura di prova'
    )
    expect(renderDettaglioFatturaRicevuta(dettaglio())).not.toContain('Fattura di prova')
  })

  it('mostra intestazione, righe, riepiloghi, totale, pagamento e la riga sulla conservazione', () => {
    const html = renderDettaglioFatturaRicevuta(dettaglio())

    for (const testo of [
      'Fornitore Srl',
      'IT01234567890',
      'TD01',
      '12/A',
      '15/03/2026',
      'Servizio di ritiro',
      'Ritiro',
      '1.012,00',
      '2.024,00',
      '22%',
      '1.011,93',
      '222,63',
      '1.234,56 €',
      'MP05',
      '30/04/2026',
      'IT60X0542811101000000123456',
      CONSERVAZIONE,
    ]) {
      expect(html).toContain(testo)
    }
    expect(html).not.toContain('calcolato dai riepiloghi')
  })

  it('fa sempre escape dei testi del file', () => {
    const attacco = '<script>alert(1)</script>'
    const html = renderDettaglioFatturaRicevuta(
      dettaglio(
        {
          cedente: attacco,
          numero: '"><img src=x>',
          allegati: [
            { indice: 0, nome: attacco, formato: attacco, descrizione: attacco, dimensione: 3 },
          ],
        },
        { causale: [attacco] }
      )
    )

    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
  })

  it('totale calcolato: lo dichiara', () => {
    const html = renderDettaglioFatturaRicevuta(dettaglio({}, { totaleCalcolato: true }))
    expect(html).toContain('calcolato dai riepiloghi')
  })

  it('valori non riconosciuti restano come sono; una data impossibile non si reinterpreta', () => {
    const html = renderDettaglioFatturaRicevuta(
      dettaglio(
        {},
        {
          pagamento: {
            condizioni: null,
            dettagli: [
              { modalita: 'MP01', scadenza: '2026-02-30', importo: 'dodici euro', iban: null },
              { modalita: '', scadenza: 'fine mese', importo: '', iban: null },
            ],
          },
        }
      )
    )
    expect(html).toContain('2026-02-30')
    expect(html).toContain('fine mese')
    expect(html).toContain('dodici euro')
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Invalid Date')
  })

  it.each([
    {},
    { causale: null, righe: null, riepiloghi: 'x', pagamento: 7 },
    { righe: [null, { quantita: 5, prezzoTotale: {} }], pagamento: { dettagli: null } },
  ])('dati sporchi o mancanti: non lancia (%j)', dati => {
    expect(() =>
      renderDettaglioFatturaRicevuta({ ...dettaglio(), dati: dati as never })
    ).not.toThrow()
  })
})
