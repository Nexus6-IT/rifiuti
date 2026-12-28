import { readFileSync } from 'fs'
import { join } from 'path'
import { DOMParser } from '@xmldom/xmldom'
import {
  DIMENSIONE_MASSIMA_XML,
  estraiAllegato,
  leggiFatturaPa,
  type FatturaPaLetta,
} from './leggi-fattura-pa'

const fixture = (nome: string): Buffer => readFileSync(join(__dirname, '__fixtures__', nome))
const testo = (nome: string): string => fixture(nome).toString('utf8')

function letta(xml: Buffer): FatturaPaLetta {
  const esito = leggiFatturaPa(xml)
  if (!esito.ok) throw new Error(esito.motivi.join('; '))
  return esito.fattura
}

function motivi(xml: Buffer | string): string[] {
  const esito = leggiFatturaPa(Buffer.from(xml))
  if (esito.ok) throw new Error('lettura riuscita, attesa rifiutata')
  return esito.motivi
}

/** `singola.xml` con una sostituzione: fallisce se il testo da sostituire non c'è. */
function modificata(cerca: string, sostituisci: string): Buffer {
  const originale = testo('singola.xml')
  expect(originale).toContain(cerca)
  return Buffer.from(originale.replace(cerca, () => sostituisci))
}

describe('leggiFatturaPa', () => {
  afterEach(() => jest.restoreAllMocks())

  it('legge testata e body di una fattura singola', () => {
    const fattura = letta(fixture('singola.xml'))
    expect(fattura.formato).toBe('FPR12')
    expect(fattura.cedente).toEqual({
      idPaese: 'IT',
      idCodice: '01234567890',
      codiceFiscale: null,
      denominazione: 'Trasporti Rossi Srl',
    })
    expect(fattura.cessionario).toEqual({
      idPaese: 'IT',
      idCodice: '09876543210',
      codiceFiscale: '09876543210',
    })
    expect(fattura.bodies).toHaveLength(1)
    expect(fattura.bodies[0]).toEqual({
      indice: 0,
      tipoDocumento: 'TD01',
      numero: 'FT-12',
      data: '2026-11-30',
      divisa: 'EUR',
      totale: '122.00',
      totaleCalcolato: false,
      causale: ['Trasporto rifiuti di novembre'],
      righe: [
        {
          numero: '1',
          descrizione: 'Trasporto',
          quantita: '2.00',
          unitaMisura: 'viaggi',
          prezzoUnitario: '50.00',
          prezzoTotale: '100.00',
          aliquotaIva: '22.00',
          natura: null,
        },
      ],
      riepiloghi: [
        {
          aliquotaIva: '22.00',
          natura: null,
          imponibile: '100.00',
          imposta: '22.00',
          esigibilita: 'I',
        },
      ],
      pagamento: {
        condizioni: 'TP02',
        dettagli: [
          {
            modalita: 'MP05',
            scadenza: '2026-12-31',
            importo: '122.00',
            iban: 'IT60X0542811101000000123456',
          },
        ],
      },
      allegati: [],
    })
  })

  it('legge ogni body di un lotto, in ordine', () => {
    const { bodies } = letta(fixture('lotto-due-body.xml'))
    expect(bodies.map(b => b.numero)).toEqual(['1', '2'])
    expect(bodies.map(b => b.indice)).toEqual([0, 1])
  })

  it('senza ImportoTotaleDocumento somma imponibile e imposta', () => {
    const [body] = letta(fixture('senza-totale.xml')).bodies
    expect(body.totale).toBe('122.00')
    expect(body.totaleCalcolato).toBe(true)
  })

  it.each([
    ['0.02', '122.02'],
    ['-0.02', '121.98'],
  ])('senza ImportoTotaleDocumento conta l’arrotondamento del documento (%s)', (valore, totale) => {
    const xml = Buffer.from(
      testo('senza-totale.xml')
        .replace(
          '<Numero>FT-12</Numero>',
          `<Numero>FT-12</Numero><Arrotondamento>${valore}</Arrotondamento>`
        )
        // Quello di un riepilogo e' gia' dentro il suo imponibile.
        .replace('<ImponibileImporto>', '<Arrotondamento>0.50</Arrotondamento><ImponibileImporto>')
    )
    const [body] = letta(xml).bodies
    expect(body.totale).toBe(totale)
    expect(body.totaleCalcolato).toBe(true)
  })

  it('con ImportoTotaleDocumento l’arrotondamento non si aggiunge', () => {
    const xml = modificata(
      '</DatiGeneraliDocumento>',
      '<Arrotondamento>0.02</Arrotondamento></DatiGeneraliDocumento>'
    )
    expect(letta(xml).bodies[0].totale).toBe('122.00')
  })

  it('somma in decimale esatto', () => {
    const xml = Buffer.from(
      testo('senza-totale.xml')
        .replace('<ImponibileImporto>100.00', '<ImponibileImporto>9999999999999.01')
        .replace('<Imposta>22.00', '<Imposta>0.02')
    )
    expect(letta(xml).bodies[0].totale).toBe('9999999999999.03')
  })

  it('rispetta l’encoding ISO-8859-1 del prologo', () => {
    expect(letta(fixture('latin1.xml')).cedente.denominazione).toBe('Società à')
  })

  it('accetta un BOM UTF-8', () => {
    const xml = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fixture('singola.xml')])
    expect(letta(xml).bodies[0].numero).toBe('FT-12')
  })

  it('legge la radice con qualunque prefisso di namespace', () => {
    const xml = Buffer.from(
      testo('singola.xml')
        .replace(/p:FatturaElettronica /g, 'ns3:FatturaElettronica ')
        .replace(/<\/p:FatturaElettronica>/, '</ns3:FatturaElettronica>')
        .replace('xmlns:p=', 'xmlns:ns3=')
    )
    expect(xml.toString()).toContain('<ns3:FatturaElettronica ')
    expect(letta(xml)).toEqual(letta(fixture('singola.xml')))
  })

  it('usa Nome e Cognome quando manca la Denominazione', () => {
    const xml = modificata(
      '<Denominazione>Trasporti Rossi Srl</Denominazione>',
      '<Nome>Mario</Nome><Cognome>Rossi</Cognome>'
    )
    expect(letta(xml).cedente.denominazione).toBe('Mario Rossi')
  })

  it('tronca denominazione e numero alla lunghezza delle colonne', () => {
    const lunga = modificata('Trasporti Rossi Srl', 'x'.repeat(300))
    expect(letta(lunga).cedente.denominazione).toBe('x'.repeat(200))
    const numero = modificata('<Numero>FT-12', `<Numero>${'9'.repeat(30)}`)
    expect(letta(numero).bodies[0].numero).toBe('9'.repeat(20))
  })

  it('toglie i caratteri che il database rifiuta', () => {
    const xml = modificata('Trasporti Rossi', 'Trasporti&#0; &#xD800;Rossi')
    expect(letta(xml).cedente.denominazione).toBe('Trasporti Rossi Srl')
  })

  it('rifiuta DOCTYPE ed entità senza chiamare il parser', () => {
    const parse = jest.spyOn(DOMParser.prototype, 'parseFromString')
    const xml = modificata('?>\n', '?>\n<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>\n')
    expect(motivi(xml)).toContain('DOCTYPE o definizione di entità non ammessi')
    expect(parse).not.toHaveBeenCalled()
  })

  it('rifiuta il DOCTYPE anche con l’encoding dichiarato ISO-8859-1', () => {
    const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><!doctype a><a/>'
    expect(motivi(xml)).toContain('DOCTYPE o definizione di entità non ammessi')
  })

  it('rifiuta un file oltre 5 MB', () => {
    expect(motivi(Buffer.alloc(DIMENSIONE_MASSIMA_XML + 1, 0x20))).toEqual(['file oltre 5 MB'])
  })

  it('rifiuta, senza parse, un XML con troppi elementi o troppi namespace', () => {
    const parse = jest.spyOn(DOMParser.prototype, 'parseFromString')
    expect(motivi(`<a>${'<b/>'.repeat(200_001)}</a>`)).toEqual(['XML troppo complesso'])
    expect(motivi(`<a ${'xmlns:p="u" '.repeat(2001)}/>`)).toEqual(['XML troppo complesso'])
    expect(parse).not.toHaveBeenCalled()
  })

  it('accetta un lotto che ripete xmlns="" su ogni body', () => {
    const originale = testo('singola.xml')
    const inizio = originale.indexOf('  <FatturaElettronicaBody>')
    const fine = originale.indexOf('</p:FatturaElettronica>')
    const body = originale
      .slice(inizio, fine)
      .replace('<FatturaElettronicaBody>', '<FatturaElettronicaBody xmlns="">')
    const xml = originale.slice(0, inizio) + body.repeat(150) + originale.slice(fine)
    expect(letta(Buffer.from(xml)).bodies).toHaveLength(150)
  })

  /** `singola.xml` con l'encoding dichiarato e un byte grezzo in testa alla denominazione. */
  const codificata = (encoding: string, byte: number): Buffer =>
    Buffer.from(
      testo('singola.xml')
        .replace('encoding="UTF-8"', `encoding="${encoding}"`)
        .replace('Trasporti Rossi', `${String.fromCharCode(byte)} Rossi`),
      'latin1'
    )

  it.each([
    ['latin1', 0xe0, 'à'],
    ['cp1252', 0x80, '€'],
    ['Windows-1252', 0x80, '€'],
    ['Windows-1252', 0x92, '’'],
    ['ISO-8859-1', 0x9f, 'Ÿ'],
    ['ISO8859-1', 0xe0, 'à'],
    ['iso_8859-1', 0xe0, 'à'],
    ['ISO-8859-15', 0xa4, '€'],
    ['latin9', 0xa4, '€'],
  ])('decodifica l’encoding dichiarato %s', (encoding, byte, carattere) => {
    expect(letta(codificata(encoding, byte)).cedente.denominazione).toBe(`${carattere} Rossi Srl`)
  })

  it.each(['utf8', 'UTF-8', 'US-ASCII'])('tratta %s come UTF-8', encoding => {
    const xml = modificata('encoding="UTF-8"', `encoding="${encoding}"`)
    expect(letta(xml).bodies[0].numero).toBe('FT-12')
  })

  it.each(['UTF-16', 'Shift_JIS', 'ebcdic-cp-us'])('rifiuta l’encoding %s', encoding => {
    const xml = modificata('encoding="UTF-8"', `encoding="${encoding}"`)
    expect(motivi(xml)).toEqual(['encoding non gestito'])
  })

  it.each(['0000-01-01', '0001-01-01', '1969-12-31'])('rifiuta la data %s', data => {
    expect(motivi(modificata('<Data>2026-11-30', `<Data>${data}`))).toEqual([
      'body 1: data non valida',
    ])
  })

  it('accetta la data 1970-01-01', () => {
    const xml = modificata('<Data>2026-11-30', '<Data>1970-01-01')
    expect(letta(xml).bodies[0].data).toBe('1970-01-01')
  })

  it('rifiuta il formato FPA12', () => {
    expect(motivi(fixture('fpa12.xml'))).toEqual(['formato FPA12 non gestito (solo FPR12)'])
  })

  it('non riporta nel motivo un formato arbitrario scritto nel file', () => {
    const xml = modificata('versione="FPR12"', 'versione="segreto di prova"')
    expect(motivi(xml)).toEqual(['formato non riconosciuto (solo FPR12)'])
  })

  it('rifiuta una radice che non è FatturaElettronica', () => {
    expect(motivi('<altro versione="FPR12"/>')).toEqual(['non è una FatturaPA'])
  })

  it('rifiuta tutto il lotto se un body è senza numero', () => {
    expect(motivi(fixture('body-senza-numero.xml'))).toContain('body 2: numero mancante')
  })

  it('raccoglie tutti i motivi di un body', () => {
    const xml = Buffer.from(
      testo('singola.xml')
        .replace('<TipoDocumento>TD01</TipoDocumento>', '')
        .replace('<Data>2026-11-30', '<Data>2026-02-31')
        .replace('<ImportoTotaleDocumento>122.00', '<ImportoTotaleDocumento>1e9')
    )
    expect(motivi(xml)).toEqual([
      'body 1: tipo documento mancante',
      'body 1: data non valida',
      'body 1: totale non valido',
    ])
  })

  it('rifiuta un cedente senza identificativo fiscale o senza nome', () => {
    const xml = Buffer.from(
      testo('singola.xml').replace(
        '<IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>01234567890</IdCodice></IdFiscaleIVA>\n        <Anagrafica><Denominazione>Trasporti Rossi Srl</Denominazione>',
        '<Anagrafica>'
      )
    )
    expect(motivi(xml)).toEqual([
      'cedente: identificativo fiscale mancante',
      'cedente: denominazione mancante',
    ])
  })

  it.each([
    ['tag non chiuso', '<a><b></a>'],
    ['entità non definita', '<a>&nbsp;</a>'],
    ['testo', 'non è xml'],
    ['vuoto', ''],
  ])('XML malformato (%s)', (_caso, xml) => {
    expect(motivi(xml)).toEqual(['XML non leggibile'])
  })

  it('byte non validi per l’encoding dichiarato', () => {
    const xml = Buffer.from(
      fixture('latin1.xml').toString('latin1').replace('ISO-8859-1', 'UTF-8'),
      'latin1'
    )
    expect(motivi(xml)).toEqual(['XML non leggibile'])
  })

  it('elenca gli allegati e ne estrae il contenuto', () => {
    const xml = fixture('con-allegato.xml')
    expect(letta(xml).bodies[0].allegati).toEqual([
      {
        indice: 0,
        nome: 'ddt.pdf',
        formato: 'PDF',
        descrizione: 'Documento di trasporto',
        dimensione: '%PDF-1.4 prova'.length,
      },
    ])
    const allegato = estraiAllegato(xml, 0, 0)
    expect(allegato?.nome).toBe('ddt.pdf')
    expect(allegato?.contenuto.toString()).toBe('%PDF-1.4 prova')
  })

  it('un allegato assente, o di un file non leggibile, è null', () => {
    const xml = fixture('con-allegato.xml')
    expect(estraiAllegato(xml, 0, 1)).toBeNull()
    expect(estraiAllegato(xml, 1, 0)).toBeNull()
    expect(estraiAllegato(xml, -1, 0)).toBeNull()
    expect(estraiAllegato(Buffer.from('<a>'), 0, 0)).toBeNull()
  })

  it('un allegato non in base64 non blocca la fattura e non si scarica', () => {
    const xml = Buffer.from(
      testo('con-allegato.xml').replace(
        /<Attachment>.*<\/Attachment>/,
        '<Attachment>***</Attachment>'
      )
    )
    expect(letta(xml).bodies[0].allegati[0].dimensione).toBe(0)
    expect(estraiAllegato(xml, 0, 0)).toBeNull()
  })
})
