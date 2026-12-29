import { blocco, ritiro } from '../../test-support/giri-di-test'
import { ORDINE_GIRO_MASSIMO } from '../ritiri/validazione'
import { ordiniSalvati } from './ordini-salvati'

const libero = (id: string) => ritiro(id)
const fisso = (id: string, ordineGiro: number | null, motivo: 'MANUALE' | 'FIR' = 'MANUALE') =>
  ritiro(id, { blocco: blocco({ motivo, automezzoId: 'M1', ordineGiro }) })
const calcola = (...tappe: ReturnType<typeof ritiro>[]) => {
  const { ordini, impossibili } = ordiniSalvati(tappe)
  return { ordini, impossibili: impossibili.map(r => r.id) }
}

describe('ordiniSalvati', () => {
  it('senza ordini scelti a mano: la posizione', () => {
    expect(calcola(libero('a'), fisso('b', null), libero('c'))).toEqual({
      ordini: [1, 2, 3],
      impossibili: [],
    })
  })

  it.each([
    ['ordine alto in testa: chi segue va oltre', [fisso('f', 5), libero('a')], [5, 6]],
    ['ordine alto in coda: nessun cambio', [libero('a'), fisso('f', 5)], [1, 5]],
    ['ordine uguale alla posizione di un altro', [fisso('f', 2), libero('a')], [2, 3]],
    ['due fissi pari, poi un libero', [fisso('f', 1), fisso('g', 1), libero('a')], [1, 1, 3]],
    [
      'il FIR senza ordine non lo riceve',
      [libero('a'), fisso('f', null, 'FIR'), libero('b')],
      [1, null, 3],
    ],
    [
      'il FIR senza ordine lascia il suo numero se serve',
      [libero('a'), fisso('f', null, 'FIR'), libero('b'), fisso('g', 3)],
      [1, null, 2, 3],
    ],
  ])('%s', (_, tappe, ordini) => {
    expect(calcola(...tappe)).toEqual({ ordini, impossibili: [] })
  })

  it('il massimo è ancora un numero valido', () => {
    expect(calcola(fisso('f', ORDINE_GIRO_MASSIMO - 1), libero('a'))).toEqual({
      ordini: [ORDINE_GIRO_MASSIMO - 1, ORDINE_GIRO_MASSIMO],
      impossibili: [],
    })
  })

  it.each([
    ['troppe tappe prima', [libero('a'), fisso('f', 1)]],
    ['una tappa fra due fissi pari', [fisso('e', 2), libero('a'), fisso('f', 2)]],
    ['due fissi invertiti', [fisso('e', 5), fisso('f', 2)]],
    ['due fissi pari, prima il creato dopo', [fisso('g', 2), fisso('f', 2)]],
    ['nessun numero dopo il massimo', [fisso('f', ORDINE_GIRO_MASSIMO), libero('a'), libero('b')]],
    [
      'il massimo superato alla seconda tappa',
      [fisso('e', 1), fisso('f', ORDINE_GIRO_MASSIMO - 1), libero('a'), libero('b')],
    ],
  ])('impossibile: %s', (_, tappe) => {
    expect(calcola(...tappe).impossibili).toEqual(['f'])
  })
})
