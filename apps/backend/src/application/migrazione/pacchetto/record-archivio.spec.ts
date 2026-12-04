import { createHash } from 'crypto'
import { PacchettoError } from './errori-pacchetto'
import {
  FASE_DOCUMENTI,
  FASI_ARCHIVIO,
  RecordDocumentoArchivio,
  RecordRigaArchivio,
  tabellaDellaFase,
  validaRecordDocumentoArchivio,
  validaRecordRigaArchivio,
} from './record-archivio'

const riga = (): Record<string, unknown> => ({
  tabella: 'MOVIMENTI',
  cod: '12',
  data: '2022-03-04',
  protocollo: '15',
  registro: 'REG1',
  cer: '15 01 01',
  causale: 'A1',
  quantitaKg: 125.5,
  controparte: 'PRODUTTORE UNO SRL (000001)',
  dati: { campi: { COD: '12' } },
})

const rifiuta = (mod: Record<string, unknown>, campo: string, tabella = 'MOVIMENTI') => {
  try {
    validaRecordRigaArchivio({ ...riga(), ...mod }, tabella)
  } catch (e) {
    expect(e).toBeInstanceOf(PacchettoError)
    expect((e as PacchettoError).dettaglio).toBe(`archivio: ${campo}`)
    return
  }
  throw new Error('doveva essere rifiutata')
}

describe('I11: record delle righe d archivio (il server non si fida del pacchetto)', () => {
  it('le fasi sono una per tabella sorgente, piu i documenti', () => {
    expect(FASI_ARCHIVIO.map(f => f.fase)).toEqual([
      'movimenti',
      'formulari',
      'ren-registrazioni',
      'giacenze-fine-anno',
      'mudaz',
      'mudterzi',
    ])
    expect(FASE_DOCUMENTI).toBe('documenti')
    expect(tabellaDellaFase('ren-registrazioni')).toBe('REN_REGISTRAZIONI')
    expect(tabellaDellaFase('documenti')).toBeNull()
  })

  it('accetta una riga valida e una con tutti i campi di ricerca vuoti', () => {
    const r: RecordRigaArchivio = validaRecordRigaArchivio(riga(), 'MOVIMENTI')
    expect(r).toMatchObject({ cod: '12', quantitaKg: 125.5, data: '2022-03-04' })
    expect(() =>
      validaRecordRigaArchivio(
        {
          ...riga(),
          data: null,
          protocollo: null,
          registro: null,
          cer: null,
          causale: null,
          quantitaKg: null,
          controparte: null,
        },
        'MOVIMENTI'
      )
    ).not.toThrow()
  })

  it('la tabella del record deve essere quella della fase', () => {
    rifiuta({ tabella: 'FORMULARI' }, 'TABELLA')
    rifiuta({ tabella: 'ALTRO' }, 'TABELLA', 'ALTRO')
  })

  it('chiave, data e quantita non validi', () => {
    rifiuta({ cod: '' }, 'COD')
    rifiuta({ cod: 'x'.repeat(81) }, 'COD')
    rifiuta({ cod: 12 }, 'COD')
    rifiuta({ cod: 'a\u0000b' }, 'COD')
    rifiuta({ data: '2022-02-30' }, 'DATA')
    rifiuta({ data: '04/03/2022' }, 'DATA')
    rifiuta({ quantitaKg: '5' }, 'QUANTITA')
    rifiuta({ quantitaKg: NaN }, 'QUANTITA')
    rifiuta({ quantitaKg: 1e15 }, 'QUANTITA')
  })

  it('testi troppo lunghi o con caratteri di controllo', () => {
    rifiuta({ protocollo: 'x'.repeat(41) }, 'PROTOCOLLO')
    rifiuta({ registro: 'x'.repeat(21) }, 'REGISTRO')
    rifiuta({ cer: 'x'.repeat(13) }, 'CER')
    rifiuta({ causale: 'x'.repeat(21) }, 'CAUSALE')
    rifiuta({ controparte: 'x'.repeat(201) }, 'CONTROPARTE')
    rifiuta({ controparte: 'a\nb' }, 'CONTROPARTE')
  })

  it('dati: deve essere un oggetto e stare nel tetto', () => {
    rifiuta({ dati: [] }, 'DATI')
    rifiuta({ dati: null }, 'DATI')
    rifiuta({ dati: 'x' }, 'DATI')
    rifiuta({ dati: { x: 'y'.repeat(70_000) } }, 'DATI')
  })

  it('forma: chiavi in piu o in meno, o non oggetto', () => {
    rifiuta({ extra: 1 }, 'FORMA')
    expect(() => validaRecordRigaArchivio(null, 'MOVIMENTI')).toThrow(PacchettoError)
    const senza = riga()
    delete senza.dati
    expect(() => validaRecordRigaArchivio(senza, 'MOVIMENTI')).toThrow(PacchettoError)
  })
})

const contenuto = Buffer.from('<mud>sintetico</mud>')
const documento = (): Record<string, unknown> => ({
  tipo: 'MUD_TELEMATICO',
  annoRiferimento: 2022,
  nomeFile: 'mud-2022.xml',
  mime: 'application/xml',
  dimensione: contenuto.length,
  sha256: createHash('sha256').update(contenuto).digest('hex'),
  contenutoBase64: contenuto.toString('base64'),
})
const rifiutaDoc = (mod: Record<string, unknown>, campo: string) => {
  try {
    validaRecordDocumentoArchivio({ ...documento(), ...mod })
  } catch (e) {
    expect(e).toBeInstanceOf(PacchettoError)
    expect((e as PacchettoError).dettaglio).toBe(`archivio documento: ${campo}`)
    return
  }
  throw new Error('doveva essere rifiutato')
}

describe('I11: record dei documenti d archivio (file del cliente, non ricostruiti)', () => {
  it('accetta un documento valido e ne restituisce i byte', () => {
    const d: RecordDocumentoArchivio = validaRecordDocumentoArchivio(documento())
    expect(d.tipo).toBe('MUD_TELEMATICO')
    expect(d.contenuto.equals(contenuto)).toBe(true)
  })

  it('impronta, dimensione e contenuto devono coincidere con i byte', () => {
    rifiutaDoc({ sha256: 'a'.repeat(64) }, 'IMPRONTA')
    rifiutaDoc({ sha256: 'zz' }, 'IMPRONTA')
    rifiutaDoc({ dimensione: contenuto.length + 1 }, 'DIMENSIONE')
    rifiutaDoc({ contenutoBase64: '***' }, 'CONTENUTO')
    rifiutaDoc({ contenutoBase64: '' }, 'CONTENUTO')
  })

  it('tipo, mime, nome e anno ammessi', () => {
    rifiutaDoc({ tipo: 'PROGRAMMA' }, 'TIPO')
    rifiutaDoc({ mime: 'application/x-msdownload' }, 'MIME')
    rifiutaDoc({ nomeFile: '../mud.xml' }, 'NOME')
    rifiutaDoc({ nomeFile: 'a\\b.xml' }, 'NOME')
    rifiutaDoc({ nomeFile: '' }, 'NOME')
    rifiutaDoc({ annoRiferimento: 1980 }, 'ANNO')
    expect(() =>
      validaRecordDocumentoArchivio({ ...documento(), annoRiferimento: null })
    ).not.toThrow()
  })

  it('forma: chiavi in piu', () => {
    rifiutaDoc({ extra: 1 }, 'FORMA')
  })
})
