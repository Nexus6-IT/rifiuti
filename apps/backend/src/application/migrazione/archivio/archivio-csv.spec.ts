import { cellaCsv, righeCsv, SEPARATORE_CSV } from './archivio-csv'

describe('I11 T4: CSV dell archivio (separatore ;, UTF-8, decimali con la virgola)', () => {
  it('testo semplice, vuoti e numeri', () => {
    expect(cellaCsv('abc')).toBe('abc')
    expect(cellaCsv(null)).toBe('')
    expect(cellaCsv(undefined)).toBe('')
    expect(cellaCsv(125.5)).toBe('125,5')
    expect(cellaCsv(-3)).toBe('-3')
  })

  it('virgolette, separatore e a capo fanno racchiudere la cella', () => {
    expect(cellaCsv('a;b')).toBe('"a;b"')
    expect(cellaCsv('di "prova"')).toBe('"di ""prova"""')
    expect(cellaCsv('riga1\nriga2')).toBe('"riga1\nriga2"')
    expect(cellaCsv('riga1\r\nriga2')).toBe('"riga1\r\nriga2"')
  })

  it('una formula non si esegue aprendo il file: = @ e + - non numerici si disinnescano', () => {
    expect(cellaCsv('=SOMMA(A1:A2)')).toBe("'=SOMMA(A1:A2)")
    expect(cellaCsv('@cmd')).toBe("'@cmd")
    expect(cellaCsv('+cmd|x')).toBe("'+cmd|x")
    expect(cellaCsv('-cmd')).toBe("'-cmd")
    expect(cellaCsv('\tx')).toBe("'\tx")
    // i numeri scritti come testo (negativi, con la virgola) non si alterano
    expect(cellaCsv('-30,000')).toBe('-30,000')
    expect(cellaCsv('+12')).toBe('+12')
  })

  it('righe: intestazione e dati con CRLF, e il separatore e il punto e virgola', () => {
    expect(SEPARATORE_CSV).toBe(';')
    expect(
      righeCsv(
        ['a', 'b'],
        [
          ['1', 'x;y'],
          [null, 2.5],
        ]
      )
    ).toBe('a;b\r\n1;"x;y"\r\n;2,5\r\n')
  })
})
