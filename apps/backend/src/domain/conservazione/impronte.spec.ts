import { createHash } from 'crypto'
import { confrontaImpronte, sha256Hex } from './impronte'

describe('sha256Hex', () => {
  it('coincide con createHash sui byte', () => {
    const buf = Buffer.from([0, 1, 2, 255, 128])
    expect(sha256Hex(buf)).toBe(createHash('sha256').update(buf).digest('hex'))
  })
  it('buffer vuoto', () => {
    expect(sha256Hex(Buffer.alloc(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })
})

describe('confrontaImpronte', () => {
  const attese = [
    { nomeFile: 'a.xml', sha256: 'aa' },
    { nomeFile: 'b.xml', sha256: 'bb' },
  ]

  it('uguali -> corrisponde', () => {
    expect(confrontaImpronte(attese, { 'a.xml': 'aa', 'b.xml': 'bb' })).toEqual({
      corrisponde: true,
      differenze: [],
    })
  })

  it("confronto insensibile alle maiuscole dell'esadecimale", () => {
    expect(confrontaImpronte([{ nomeFile: 'a', sha256: 'AB' }], { a: 'ab' }).corrisponde).toBe(true)
  })

  it('documento mancante', () => {
    expect(confrontaImpronte(attese, { 'a.xml': 'aa' })).toEqual({
      corrisponde: false,
      differenze: [{ tipo: 'MANCANTE', nomeFile: 'b.xml' }],
    })
  })

  it('documento in piu', () => {
    expect(confrontaImpronte(attese, { 'a.xml': 'aa', 'b.xml': 'bb', 'c.xml': 'cc' })).toEqual({
      corrisponde: false,
      differenze: [{ tipo: 'IN_PIU', nomeFile: 'c.xml' }],
    })
  })

  it('sha diverso', () => {
    expect(confrontaImpronte(attese, { 'a.xml': 'zz', 'b.xml': 'bb' })).toEqual({
      corrisponde: false,
      differenze: [{ tipo: 'SHA_DIVERSO', nomeFile: 'a.xml', atteso: 'aa', ricevuto: 'zz' }],
    })
  })

  it('elenca tutte le differenze, ordinate per nome file', () => {
    const r = confrontaImpronte(attese, { 'a.xml': 'zz', 'c.xml': 'cc' })
    expect(r.differenze.map(x => `${x.nomeFile}:${x.tipo}`)).toEqual([
      'a.xml:SHA_DIVERSO',
      'b.xml:MANCANTE',
      'c.xml:IN_PIU',
    ])
  })
})
