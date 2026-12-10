import { stessoNumeroFir } from './numero-fir'

describe('stessoNumeroFir', () => {
  it('ignora separatori e maiuscole', () => {
    expect(stessoNumeroFir('BCDFG 000001 L', 'bcdfg-000001/l')).toBe(true)
    expect(stessoNumeroFir('BCDFG_000001_L', 'BCDFG000001L')).toBe(true)
  })
  it('numeri diversi restano diversi', () => {
    expect(stessoNumeroFir('BCDFG 000001 L', 'BCDFG 000002 L')).toBe(false)
  })
})
