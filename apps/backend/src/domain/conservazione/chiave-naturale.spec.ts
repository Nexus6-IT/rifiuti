import { chiaveNaturale } from './chiave-naturale'

describe('chiaveNaturale', () => {
  it('costruisce la chiave per i tre tipi', () => {
    expect(chiaveNaturale('REGISTRO', { tipo: 'REGISTRO', esportazioneId: 'abc' })).toBe(
      'REGISTRO:esportazione:abc'
    )
    expect(chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'abc' })).toBe('FIR:formulario:abc')
    expect(chiaveNaturale('FATTURA', { tipo: 'FATTURA', documentoId: 'abc' })).toBe(
      'FATTURA:documento:abc'
    )
  })

  it('stesso id su formati diversi non collide', () => {
    const chiavi = [
      chiaveNaturale('REGISTRO', { tipo: 'REGISTRO', esportazioneId: '42' }),
      chiaveNaturale('FIR', { tipo: 'FIR', formularioId: '42' }),
      chiaveNaturale('FATTURA', { tipo: 'FATTURA', documentoId: '42' }),
    ]
    expect(new Set(chiavi).size).toBe(3)
  })

  it('e pura: stessa sorgente, stessa chiave', () => {
    const s = { tipo: 'FIR', formularioId: 'x' } as const
    expect(chiaveNaturale('FIR', s)).toBe(chiaveNaturale('FIR', s))
  })

  it('rifiuta sorgente incoerente con il tipo', () => {
    expect(() => chiaveNaturale('FIR', { tipo: 'FATTURA', documentoId: 'x' })).toThrow(/incoerente/)
  })

  it.each(['', ' x', 'a b'])('rifiuta id non valido "%s"', id => {
    expect(() => chiaveNaturale('FIR', { tipo: 'FIR', formularioId: id })).toThrow(/non valido/)
  })

  it("FIR: la chiave di una versione dell'xFIR estende quella del formulario e non collide fra versioni", () => {
    const f = chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1' })
    const a = chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: 'x1' })
    const b = chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: 'x2' })
    expect(a).toBe('FIR:formulario:f1:x1')
    expect(a.startsWith(`${f}:`)).toBe(true)
    expect(new Set([f, a, b]).size).toBe(3)
    expect(() => chiaveNaturale('FIR', { tipo: 'FIR', formularioId: 'f1', xfirId: ' x' })).toThrow(
      /non valido/
    )
  })
})
