/**
 * Fattura ricevuta di prova: lo stesso XML, byte per byte, che il provider `fake` del backend
 * ricostruisce dall'id `fake-ric:<cessionario>:<cedente>:<tipo>:<numero>:<data>`. Serve a
 * caricare a mano la fattura gia' arrivata dal webhook. Ricopiato qui, senza importare dal backend.
 * I valori sono solo cifre, lettere e trattini: nessun escape.
 */
export interface DatiFatturaRicevuta {
  cessionario: string
  cedente: string
  tipo: string
  numero: string
  /** aaaa-mm-gg */
  data: string
}

export function idFatturaRicevutaFake(d: DatiFatturaRicevuta): string {
  return ['fake-ric', d.cessionario, d.cedente, d.tipo, d.numero, d.data].join(':')
}

const el = (nome: string, interno: string): string => `<${nome}>${interno}</${nome}>`
const idFiscale = (codice: string): string =>
  el('IdFiscaleIVA', el('IdPaese', 'IT') + el('IdCodice', codice))
const sede = el(
  'Sede',
  el('Indirizzo', 'Via di Prova 1') +
    el('CAP', '00100') +
    el('Comune', 'Roma') +
    el('Provincia', 'RM') +
    el('Nazione', 'IT')
)

export function xmlFatturaRicevuta(d: DatiFatturaRicevuta): Buffer {
  const header = el(
    'FatturaElettronicaHeader',
    el(
      'DatiTrasmissione',
      el('IdTrasmittente', el('IdPaese', 'IT') + el('IdCodice', d.cedente)) +
        el('ProgressivoInvio', '00001') +
        el('FormatoTrasmissione', 'FPR12') +
        el('CodiceDestinatario', '0000000')
    ) +
      el(
        'CedentePrestatore',
        el(
          'DatiAnagrafici',
          idFiscale(d.cedente) +
            el('Anagrafica', el('Denominazione', `Fornitore di prova ${d.cedente}`)) +
            el('RegimeFiscale', 'RF01')
        ) + sede
      ) +
      el(
        'CessionarioCommittente',
        el(
          'DatiAnagrafici',
          idFiscale(d.cessionario) +
            el('Anagrafica', el('Denominazione', `Cliente di prova ${d.cessionario}`))
        ) + sede
      )
  )
  const body = el(
    'FatturaElettronicaBody',
    el(
      'DatiGenerali',
      el(
        'DatiGeneraliDocumento',
        el('TipoDocumento', d.tipo) +
          el('Divisa', 'EUR') +
          el('Data', d.data) +
          el('Numero', d.numero) +
          el('ImportoTotaleDocumento', '122.00')
      )
    ) +
      el(
        'DatiBeniServizi',
        el(
          'DettaglioLinee',
          el('NumeroLinea', '1') +
            el('Descrizione', 'Prestazione di prova') +
            el('PrezzoUnitario', '100.00') +
            el('PrezzoTotale', '100.00') +
            el('AliquotaIVA', '22.00')
        ) +
          el(
            'DatiRiepilogo',
            el('AliquotaIVA', '22.00') + el('ImponibileImporto', '100.00') + el('Imposta', '22.00')
          )
      )
  )
  return Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<p:FatturaElettronica versione="FPR12" ' +
      'xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">' +
      header +
      body +
      '</p:FatturaElettronica>',
    'utf8'
  )
}
