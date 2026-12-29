import {
  corpoDaFatturaRicevuta,
  corpoDaNotifica,
  fatturaRicevutaDaCorpo,
  notificaDaCorpo,
} from './evento-sdi'

describe('corpo dell’evento SDI', () => {
  it('round-trip di una notifica con file e data', () => {
    const n = {
      tipo: 'NE' as const,
      esitoCommittente: 'EC01' as const,
      codiciErrore: ['00404'],
      dataRicezioneSdi: new Date('2026-11-19T10:00:00.000Z'),
      idNotifica: 'n-1',
      file: Buffer.from('<xml/>'),
    }
    const letto = notificaDaCorpo(
      JSON.parse(JSON.stringify(corpoDaNotifica('p-1', n, 'PRODUZIONE')))
    )
    expect(letto?.idProvider).toBe('p-1')
    expect(letto?.ambiente).toBe('PRODUZIONE')
    expect(letto?.notifica).toEqual(n)
  })

  it.each([
    null,
    'x',
    {},
    { idProvider: 'p' },
    { idProvider: 'p', notifica: { tipo: 'XX' } },
    {
      idProvider: 'p',
      notifica: { tipo: 'RC', dataRicezioneSdi: 'non-una-data' },
    },
  ])('forma non valida %j -> null', corpo => {
    expect(notificaDaCorpo(corpo)).toBeNull()
  })

  it('esito committente sconosciuto e campi opzionali assenti diventano null/vuoti', () => {
    const l = notificaDaCorpo({
      idProvider: 'p',
      notifica: { tipo: 'RC', esitoCommittente: 'EC99' },
    })
    expect(l?.notifica).toMatchObject({
      esitoCommittente: null,
      codiciErrore: [],
      dataRicezioneSdi: null,
      idNotifica: null,
      file: null,
    })
  })

  it.each([[undefined], ['ALTRO']])(
    'notifica con ambiente %s: leggibile, ambiente null',
    ambiente => {
      expect(
        notificaDaCorpo({ idProvider: 'p', ambiente, notifica: { tipo: 'RC' } })
      ).toMatchObject({ idProvider: 'p', ambiente: null })
    }
  )

  it('data di ricezione non valida: corpo con data null, mai un RangeError', () => {
    const c = corpoDaNotifica(
      'p',
      {
        tipo: 'RC',
        esitoCommittente: null,
        codiciErrore: [],
        dataRicezioneSdi: new Date('x'),
        idNotifica: null,
        file: null,
      },
      'SANDBOX'
    )
    expect(c.notifica.dataRicezioneSdi).toBeNull()
  })
})

describe('corpo dell’evento «fattura ricevuta»', () => {
  const f = { idProvider: 'fake-ric:a:b:TD01:1:2026-11-18', nomeFile: 'IT01234567890_1.xml' }

  it('round-trip', () => {
    const c: unknown = JSON.parse(JSON.stringify(corpoDaFatturaRicevuta(f, 'SANDBOX')))
    expect(c).toEqual({
      tipoEvento: 'FATTURA_RICEVUTA',
      idFatturaProvider: f.idProvider,
      nomeFile: f.nomeFile,
      ambiente: 'SANDBOX',
    })
    expect(fatturaRicevutaDaCorpo(c)).toEqual({ ...f, ambiente: 'SANDBOX' })
  })

  it.each([[undefined], ['ALTRO']])('ambiente %s: evento leggibile, ambiente null', ambiente => {
    expect(
      fatturaRicevutaDaCorpo({
        tipoEvento: 'FATTURA_RICEVUTA',
        idFatturaProvider: 'a',
        nomeFile: 'b',
        ambiente,
      })
    ).toEqual({ idProvider: 'a', nomeFile: 'b', ambiente: null })
  })

  it.each([
    null,
    'x',
    {},
    { tipoEvento: 'FATTURA_RICEVUTA' },
    { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: '', nomeFile: 'a' },
    { tipoEvento: 'FATTURA_RICEVUTA', idFatturaProvider: 'a', nomeFile: 3 },
    { tipoEvento: 'ALTRO', idFatturaProvider: 'a', nomeFile: 'b' },
  ])('forma non valida %j -> null', corpo => {
    expect(fatturaRicevutaDaCorpo(corpo)).toBeNull()
  })

  it('non e una notifica', () => {
    expect(notificaDaCorpo(corpoDaFatturaRicevuta(f, 'SANDBOX'))).toBeNull()
  })
})
