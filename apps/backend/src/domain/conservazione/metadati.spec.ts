import {
  METADATI_COMUNI_OBBLIGATORI,
  METADATI_PER_TIPO,
  MetadatoMancanteError,
  costruisciMetadati,
  type DatiMetadati,
} from './metadati'

const comuni: Record<string, string> = {
  identificativo: 'pk-1-0',
  data_documento: '2026-01-31',
  tipo_documentale: 'REGISTRO',
  titolare_partita_iva: '01234567890',
  titolare_codice_fiscale: '01234567890',
  impronta_sha256: 'ab',
  formato: 'application/xml',
  versione: '1',
  tempo_conservazione_anni: '3',
  classe_documentale: 'RIFIUTI',
}
const registro: Record<string, string> = {
  unita_locale: 'UL1',
  anno: '2026',
  progressivo_da: '1',
  progressivo_a: '20',
  numero_registrazioni: '20',
  data_creazione: '2026-02-01',
  digest_value: 'dd',
  transazione_validazione_id: 'tx1',
  certificato_sha256: 'cc',
}
const fir: Record<string, string> = {
  numero_fir: 'FIR1',
  data_emissione: '2026-01-02',
  produttore_id_fiscale: 'P',
  trasportatore_id_fiscale: 'T',
  destinatario_id_fiscale: 'D',
  stato_ente: 'CONCLUSO',
  ruolo_azienda: 'PRODUTTORE',
}
const fattura: Record<string, string> = {
  numero: '12',
  data: '2026-01-02',
  tipo_documento_td: 'TD01',
  cedente_piva: 'C',
  cessionario_piva: 'S',
  canale: 'SDI',
  nome_file_sdi: 'IT01_A1.xml',
  id_sdi: '777',
  esito: 'EMESSA',
}

describe('costruisciMetadati', () => {
  it('REGISTRO: set comune + specifico, chiavi ordinate, precedente opzionale', () => {
    const m = costruisciMetadati('REGISTRO', { ...comuni, ...registro })
    expect(Object.keys(m)).toEqual(Object.keys(m).slice().sort())
    expect(Object.keys(m)).toHaveLength(
      METADATI_COMUNI_OBBLIGATORI.length + METADATI_PER_TIPO.REGISTRO.obbligatori.length
    )
    const con = costruisciMetadati('REGISTRO', {
      ...comuni,
      ...registro,
      esportazione_precedente_id: 'e0',
    })
    expect(con['esportazione_precedente_id']).toBe('e0')
  })

  it('FIR: set per tipo', () => {
    const m = costruisciMetadati('FIR', { ...comuni, ...fir })
    expect(m['numero_fir']).toBe('FIR1')
    expect(m['ruolo_azienda']).toBe('PRODUTTORE')
  })

  it('FATTURA via SDI: richiede nome file, id ed esito SDI', () => {
    expect(costruisciMetadati('FATTURA', { ...comuni, ...fattura })['id_sdi']).toBe('777')
    const { id_sdi: _omesso, ...senza } = fattura
    expect(() => costruisciMetadati('FATTURA', { ...comuni, ...senza })).toThrow(
      expect.objectContaining({ codice: 'METADATO_MANCANTE', nome: 'id_sdi' })
    )
  })

  it('FATTURA ESTERNO: i metadati SDI non servono', () => {
    const m = costruisciMetadati('FATTURA', {
      ...comuni,
      numero: '1',
      data: '2026-01-02',
      tipo_documento_td: 'TD01',
      cedente_piva: 'C',
      cessionario_piva: 'S',
      canale: 'ESTERNO',
    })
    expect(m['canale']).toBe('ESTERNO')
    expect(m['id_sdi']).toBeUndefined()
  })

  it('canale fattura sconosciuto -> errore', () => {
    expect(() => costruisciMetadati('FATTURA', { ...comuni, ...fattura, canale: 'X' })).toThrow(
      /Canale/
    )
  })

  it.each([...METADATI_COMUNI_OBBLIGATORI, ...METADATI_PER_TIPO.REGISTRO.obbligatori])(
    'metadato mancante %s -> METADATO_MANCANTE con il nome',
    nome => {
      const dati: DatiMetadati = { ...comuni, ...registro, [nome]: undefined }
      try {
        costruisciMetadati('REGISTRO', dati)
        throw new Error('doveva lanciare')
      } catch (e) {
        expect(e).toBeInstanceOf(MetadatoMancanteError)
        expect((e as MetadatoMancanteError).codice).toBe('METADATO_MANCANTE')
        expect((e as MetadatoMancanteError).nome).toBe(nome)
      }
    }
  )

  it('valore vuoto o di soli spazi vale come mancante; numeri accettati', () => {
    expect(() => costruisciMetadati('FIR', { ...comuni, ...fir, numero_fir: '  ' })).toThrow(
      MetadatoMancanteError
    )
    expect(costruisciMetadati('FIR', { ...comuni, ...fir, versione: 2 })['versione']).toBe('2')
  })

  it('opzionali vuoti non sono emessi; responsabile se presente', () => {
    const m = costruisciMetadati('FIR', {
      ...comuni,
      ...fir,
      responsabile_nome: 'Rossi',
      responsabile_ruolo: '',
    })
    expect(m['responsabile_nome']).toBe('Rossi')
    expect('responsabile_ruolo' in m).toBe(false)
  })
})
