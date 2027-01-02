import { CoordinateSediRepository } from './coordinate-sedi.repository'

const punto = (lat: number, lon: number) => ({
  latitudine: { toNumber: () => lat },
  longitudine: { toNumber: () => lon },
})

describe('CoordinateSediRepository.centroDelComune', () => {
  const coordinate: Record<string, ReturnType<typeof punto>> = {
    '024103': punto(45.52, 11.45),
    '024128': punto(45.55, 11.43),
  }
  const tx = (comuni: Array<{ code: string; name: string; sostituitoDa: string | null }>) =>
    ({
      istatComune: { findMany: jest.fn().mockResolvedValue(comuni) },
      coordinateComune: {
        findFirst: jest.fn(
          async ({ where }: { where: { codiceIstat: { in: string[] } } }) =>
            coordinate[[...where.codiceIstat.in].sort()[0]] ?? null
        ),
      },
    }) as never
  const repo = new CoordinateSediRepository()

  it('con la riga attuale e quella superata vale il centro di quella attuale', async () => {
    const t = tx([
      { code: '024103', name: 'Sovizzo', sostituitoDa: '024128' },
      { code: '024128', name: 'Sovizzo', sostituitoDa: null },
    ])
    expect(await repo.centroDelComune(t, 'Sovizzo', 'VI')).toEqual({ lat: 45.55, lon: 11.43 })
  })

  it('un comune solo superato tiene il suo centro', async () => {
    const t = tx([{ code: '024103', name: 'Sovizzo', sostituitoDa: '024128' }])
    expect(await repo.centroDelComune(t, 'Sovizzo', 'VI')).toEqual({ lat: 45.52, lon: 11.45 })
  })
})
