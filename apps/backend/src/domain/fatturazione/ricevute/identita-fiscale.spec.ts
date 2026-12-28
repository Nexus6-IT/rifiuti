import {
  cessionarioEAzienda,
  chiaveCedente,
  codiceEAzienda,
  type IdentitaFiscaleXml,
} from './identita-fiscale'

const id = (
  idPaese: string | null,
  idCodice: string | null,
  codiceFiscale: string | null = null
): IdentitaFiscaleXml => ({ idPaese, idCodice, codiceFiscale })

describe('chiaveCedente', () => {
  it('unisce IdPaese e IdCodice, maiuscolo e senza spazi', () => {
    expect(chiaveCedente(id('it', ' 01234567890 '))).toBe('IT01234567890')
  })

  it('tiene il paese del cedente estero', () => {
    expect(chiaveCedente(id('DE', '123456789'))).toBe('DE123456789')
  })

  it('senza IdFiscaleIVA usa il codice fiscale', () => {
    expect(chiaveCedente(id(null, null, 'rssmra80a01h501u'))).toBe('CF:RSSMRA80A01H501U')
  })

  it('preferisce IdFiscaleIVA al codice fiscale; un IdFiscaleIVA incompleto non conta', () => {
    expect(chiaveCedente(id('IT', '01234567890', '99999999999'))).toBe('IT01234567890')
    expect(chiaveCedente(id('IT', '  ', '99999999999'))).toBe('CF:99999999999')
  })

  it('senza nessun identificativo è null', () => {
    expect(chiaveCedente(id(null, null))).toBeNull()
    expect(chiaveCedente(id(' ', ' ', ' '))).toBeNull()
  })
})

describe('codiceEAzienda', () => {
  const azienda = { partitaIva: '01234567890', codiceFiscale: 'RSSMRA80A01H501U' }

  it.each([['01234567890'], ['IT01234567890'], [' it 01234567890 '], ['rssmra80a01h501u']])(
    '%j e dell’azienda',
    codice => expect(codiceEAzienda(codice, azienda)).toBe(true)
  )
  it.each([['09999999999'], ['DE01234567890'], [''], ['IT']])('%j no', codice =>
    expect(codiceEAzienda(codice, azienda)).toBe(false)
  )
  it('azienda senza codici: mai', () => {
    expect(codiceEAzienda('', { partitaIva: '', codiceFiscale: null })).toBe(false)
  })
})

describe('cessionarioEAzienda', () => {
  const azienda = { partitaIva: '01234567890', codiceFiscale: null }

  it('riconosce la P.IVA dell’azienda salvata col prefisso IT', () => {
    expect(
      cessionarioEAzienda(id('IT', '01234567890'), {
        partitaIva: 'IT01234567890',
        codiceFiscale: null,
      })
    ).toBe(true)
  })

  it('riconosce il codice fiscale numerico uguale alla P.IVA', () => {
    expect(cessionarioEAzienda(id(null, null, '01234567890'), azienda)).toBe(true)
  })

  it('riconosce il codice fiscale dell’azienda', () => {
    expect(
      cessionarioEAzienda(id(null, null, 'rssmra80a01h501u'), {
        partitaIva: null,
        codiceFiscale: 'RSSMRA80A01H501U',
      })
    ).toBe(true)
  })

  it('un IdCodice estero uguale non è l’azienda', () => {
    expect(cessionarioEAzienda(id('FR', '01234567890'), azienda)).toBe(false)
  })

  it('un’azienda senza P.IVA e CF non coincide con nessuno, neanche con campi vuoti', () => {
    const vuota = { partitaIva: null, codiceFiscale: null }
    expect(cessionarioEAzienda(id('IT', '01234567890'), vuota)).toBe(false)
    expect(cessionarioEAzienda(id(null, null), vuota)).toBe(false)
    expect(cessionarioEAzienda(id('IT', ' ', ' '), { partitaIva: ' ', codiceFiscale: '' })).toBe(
      false
    )
  })
})
