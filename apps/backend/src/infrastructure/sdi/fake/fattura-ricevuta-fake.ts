/**
 * Fatture ricevute simulate dal fake (4.5p): l'id porta tutti i dati, così l'originale si
 * ricostruisce identico senza stato. Solo collaudo.
 */
import { escapeXml } from '../../../domain/conservazione/indice-pacchetto'

export interface DatiFatturaRicevutaFake {
  cessionario: string
  cedente: string
  tipo: string
  numero: string
  /** aaaa-mm-gg */
  data: string
}

const PREFISSO = 'fake-ric'

/** id `fake-ric:<cessionario>:<cedente>:<tipo>:<numero>:<data>`: nessun campo può contenere ':'. */
export function idFatturaRicevutaFake(d: DatiFatturaRicevutaFake): string {
  const campi = [d.cessionario, d.cedente, d.tipo, d.numero, d.data]
  if (campi.some(c => c.includes(':'))) throw new Error("un campo dell'id contiene ':'")
  return [PREFISSO, ...campi].join(':')
}

export function datiDaIdFake(id: string): DatiFatturaRicevutaFake | null {
  const parti = id.split(':')
  if (parti.length !== 6 || parti[0] !== PREFISSO || parti.some(p => p === '')) return null
  const [, cessionario, cedente, tipo, numero, data] = parti
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null
  return { cessionario, cedente, tipo, numero, data }
}

const el = (nome: string, valore: string): string => `<${nome}>${escapeXml(valore)}</${nome}>`
const blocco = (nome: string, interno: string): string => `<${nome}>${interno}</${nome}>`
const idFiscale = (codice: string): string =>
  blocco('IdFiscaleIVA', el('IdPaese', 'IT') + el('IdCodice', codice))
const sede = blocco(
  'Sede',
  el('Indirizzo', 'Via di Prova 1') +
    el('CAP', '00100') +
    el('Comune', 'Roma') +
    el('Provincia', 'RM') +
    el('Nazione', 'IT')
)

/** XML FPR12 deterministico: un body, totale 122.00, cedente «Fornitore di prova <cedente>». */
export function xmlFatturaRicevutaFake(d: DatiFatturaRicevutaFake): Buffer {
  const header = blocco(
    'FatturaElettronicaHeader',
    blocco(
      'DatiTrasmissione',
      blocco('IdTrasmittente', el('IdPaese', 'IT') + el('IdCodice', d.cedente)) +
        el('ProgressivoInvio', '00001') +
        el('FormatoTrasmissione', 'FPR12') +
        el('CodiceDestinatario', '0000000')
    ) +
      blocco(
        'CedentePrestatore',
        blocco(
          'DatiAnagrafici',
          idFiscale(d.cedente) +
            blocco('Anagrafica', el('Denominazione', `Fornitore di prova ${d.cedente}`)) +
            el('RegimeFiscale', 'RF01')
        ) + sede
      ) +
      blocco(
        'CessionarioCommittente',
        blocco(
          'DatiAnagrafici',
          idFiscale(d.cessionario) +
            blocco('Anagrafica', el('Denominazione', `Cliente di prova ${d.cessionario}`))
        ) + sede
      )
  )
  const body = blocco(
    'FatturaElettronicaBody',
    blocco(
      'DatiGenerali',
      blocco(
        'DatiGeneraliDocumento',
        el('TipoDocumento', d.tipo) +
          el('Divisa', 'EUR') +
          el('Data', d.data) +
          el('Numero', d.numero) +
          el('ImportoTotaleDocumento', '122.00')
      )
    ) +
      blocco(
        'DatiBeniServizi',
        blocco(
          'DettaglioLinee',
          el('NumeroLinea', '1') +
            el('Descrizione', 'Prestazione di prova') +
            el('PrezzoUnitario', '100.00') +
            el('PrezzoTotale', '100.00') +
            el('AliquotaIVA', '22.00')
        ) +
          blocco(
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
