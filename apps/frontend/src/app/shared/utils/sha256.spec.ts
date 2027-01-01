import { sha256Hex } from './sha256'

// Valori calcolati con `createHash('sha256')` di Node, la stessa funzione del backend.
describe('sha256Hex', () => {
  const casi: [string, string][] = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['à€😀 <b>', '401e1de9181d08ca58de2eaf1fa78a509e33064933ee25f49c9c75bb4e4f52eb'],
    ['x'.repeat(55), 'd5e285683cd4efc02d021a5c62014694958901005d6f71e89e0989fac77e4072'],
    ['x'.repeat(56), '04c26261370ee7541549d16dee320c723e3fd14671e66a099afe0a377c16888e'],
    ['x'.repeat(10000), 'e4ee97ec252749d2096447e849628d0d7734f51700416eefbb33574bf0b3ee75'],
  ]
  for (const [testo, atteso] of casi) {
    it(`testo di ${testo.length} caratteri`, () => expect(sha256Hex(testo)).toBe(atteso))
  }
})
