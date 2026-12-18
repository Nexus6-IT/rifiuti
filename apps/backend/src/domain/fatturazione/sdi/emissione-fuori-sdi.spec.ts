import { emessoFuoriSdi, MESSAGGIO_EMESSO_FUORI_SDI } from './emissione-fuori-sdi'

const EMESSO = new Date('2026-12-01T10:00:00Z')

describe('emessoFuoriSdi', () => {
  it.each([
    // [descrizione, emessoIl, canale, haTrasmissioneEmessa, atteso]
    ['non emesso', null, null, false, false],
    ['non emesso, con trasmissione', null, null, true, false],
    ['canale ESTERNO senza trasmissioni', EMESSO, 'ESTERNO', false, true],
    ['canale ESTERNO anche con una trasmissione', EMESSO, 'ESTERNO', true, true],
    ['canale SDI con INSERT della trasmissione fallito', EMESSO, 'SDI', false, false],
    ['canale SDI con trasmissione', EMESSO, 'SDI', true, false],
    [
      'senza canale e senza trasmissione EMESSA (precedente al marcatore)',
      EMESSO,
      null,
      false,
      true,
    ],
    ['senza canale ma con una trasmissione EMESSA', EMESSO, null, true, false],
    ['data come stringa', '2026-12-01T10:00:00.000Z', 'ESTERNO', false, true],
  ] as const)('%s', (_descrizione, emessoIl, canaleEmissione, haTrasmissioneEmessa, atteso) => {
    expect(emessoFuoriSdi({ emessoIl, canaleEmissione, haTrasmissioneEmessa })).toBe(atteso)
  })

  it('il messaggio spiega nota di credito e nuova fattura', () => {
    expect(MESSAGGIO_EMESSO_FUORI_SDI).toContain('nota di credito')
    expect(MESSAGGIO_EMESSO_FUORI_SDI).toContain('nuova fattura')
  })
})
