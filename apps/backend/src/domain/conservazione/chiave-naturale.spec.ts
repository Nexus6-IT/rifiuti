import { chiaveNaturale, prefissoChiaviFir } from './chiave-naturale'

describe('chiaveNaturale', () => {
  it('costruisce la chiave per i tre tipi', () => {
    expect(chiaveNaturale('REGISTRO', { tipo: 'REGISTRO', esportazioneId: 'abc' })).toBe(
      'REGISTRO:esportazione:abc'
    )
    expect(chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'abc', xfirId: 'x1' })).toBe(
      'FIR:formulario:abc:x1'
    )
    expect(chiaveNaturale('FATTURA', { tipo: 'FATTURA', documentoId: 'abc' })).toBe(
      'FATTURA:documento:abc'
    )
  })

  it('stesso id su formati diversi non collide', () => {
    const chiavi = [
      chiaveNaturale('REGISTRO', { tipo: 'REGISTRO', esportazioneId: '42' }),
      chiaveNaturale('FIR', { tipo: 'FIR', formularioId: '42', xfirId: '42' }),
      chiaveNaturale('FATTURA', { tipo: 'FATTURA', documentoId: '42' }),
    ]
    expect(new Set(chiavi).size).toBe(3)
  })

  it('e pura: stessa sorgente, stessa chiave', () => {
    const s = { tipo: 'FIR', formularioId: 'x', xfirId: 'y' } as const
    expect(chiaveNaturale('FIR', s)).toBe(chiaveNaturale('FIR', s))
  })

  it('rifiuta sorgente incoerente con il tipo', () => {
    expect(() => chiaveNaturale('FIR', { tipo: 'FATTURA', documentoId: 'x' })).toThrow(/incoerente/)
  })

  it.each(['', ' x', 'a b'])('rifiuta id non valido "%s"', id => {
    expect(() => chiaveNaturale('FIR', { tipo: 'FIR', formularioId: id, xfirId: 'x' })).toThrow(
      /non valido/
    )
  })

  it("FIR: l'xFIR e` obbligatorio e il prefisso e` una funzione a parte", () => {
    const a = chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: 'x1' })
    const b = chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: 'x2' })
    expect(a).toBe('FIR:formulario:f1:x1')
    expect(a).not.toBe(b)
    expect(prefissoChiaviFir('f1')).toBe('FIR:formulario:f1:')
    expect(a.startsWith(prefissoChiaviFir('f1'))).toBe(true)
    expect(a.startsWith(prefissoChiaviFir('f2'))).toBe(false)
    expect(() => chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: ' x' })).toThrow(
      /non valido/
    )
    expect(() => prefissoChiaviFir(' f')).toThrow(/non valido/)
    // senza xFIR non compila: la chiave senza suffisso non esiste piu`
    // @ts-expect-error xfirId obbligatorio
    expect(() => chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1' })).toThrow(/non valido/)
  })
})
