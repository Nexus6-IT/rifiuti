import { ordinaVoci, type VoceRiallineamento } from './ordine-riallineamento'

const d = (s: string) => new Date(s)
let n = 0
const v = (
  p: Partial<VoceRiallineamento> & Pick<VoceRiallineamento, 'tipo'>
): VoceRiallineamento => ({
  id: `v${++n}`,
  tenantId: 't1',
  scadenza: null,
  riferimento: null,
  progressivo: null,
  ...p,
})

describe('ordinaVoci (§5.3)', () => {
  it('ordine per tipo: verifica, pericolosi, registro, poi i gesti', () => {
    const voci = [
      v({ tipo: 'COPIA_CARTACEA' }),
      v({ tipo: 'TRASMISSIONE_REGISTRO' }),
      v({ tipo: 'NUMERO_DA_ANNULLARE' }),
      v({ tipo: 'TRASMISSIONE_PERICOLOSO' }),
      v({ tipo: 'OPERAZIONE_SOSPESA' }),
      v({ tipo: 'FIR_DIGITALE_DA_VERIFICARE' }),
    ]
    const tipi = ordinaVoci(voci).map(x => x.tipo)
    expect(tipi.slice(0, 3)).toEqual([
      'FIR_DIGITALE_DA_VERIFICARE',
      'TRASMISSIONE_PERICOLOSO',
      'TRASMISSIONE_REGISTRO',
    ])
    expect(new Set(tipi.slice(3))).toEqual(
      new Set(['COPIA_CARTACEA', 'OPERAZIONE_SOSPESA', 'NUMERO_DA_ANNULLARE'])
    )
  })

  it('pericolosi per data di accettazione (riferimento)', () => {
    const a = v({ tipo: 'TRASMISSIONE_PERICOLOSO', riferimento: d('2026-12-03') })
    const b = v({ tipo: 'TRASMISSIONE_PERICOLOSO', riferimento: d('2026-12-01') })
    expect(ordinaVoci([a, b]).map(x => x.id)).toEqual([b.id, a.id])
  })

  it('registro per progressivo', () => {
    const a = v({ tipo: 'TRASMISSIONE_REGISTRO', progressivo: 12 })
    const b = v({ tipo: 'TRASMISSIONE_REGISTRO', progressivo: 3 })
    expect(ordinaVoci([a, b]).map(x => x.id)).toEqual([b.id, a.id])
  })

  it('gesti per scadenza crescente, scadenze nulle in coda', () => {
    const senza = v({ tipo: 'OPERAZIONE_SOSPESA', scadenza: null })
    const tardi = v({ tipo: 'COPIA_CARTACEA', scadenza: d('2027-01-10') })
    const presto = v({ tipo: 'NUMERO_DA_ANNULLARE', scadenza: d('2026-12-20') })
    expect(ordinaVoci([senza, tardi, presto]).map(x => x.id)).toEqual([
      presto.id,
      tardi.id,
      senza.id,
    ])
  })

  it('e stabile a parita di chiave e non modifica l input', () => {
    const a = v({ tipo: 'COPIA_CARTACEA' })
    const b = v({ tipo: 'COPIA_CARTACEA' })
    const input = [a, b]
    expect(ordinaVoci(input).map(x => x.id)).toEqual([a.id, b.id])
    expect(input.map(x => x.id)).toEqual([a.id, b.id])
  })
})
