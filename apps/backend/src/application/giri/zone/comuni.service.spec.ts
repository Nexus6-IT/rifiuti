import { ComuniService } from './comuni.service'

const comune = (code: string, name: string) => ({
  code,
  name,
  provinciaSigla: 'ZZ',
  codiceCatastale: 'A000',
  cap: '00000',
  updatedAt: new Date(),
})

describe('ComuniService', () => {
  it('prima chi inizia per q, poi chi lo contiene, ordine stabile', async () => {
    const searchComuni = jest
      .fn()
      .mockResolvedValue([
        comune('3', 'Albaro'),
        comune('2', 'Baro'),
        comune('4', 'Isola del Bar'),
        comune('5', 'Foggia'),
        comune('1', 'Baro'),
      ])
    const trovati = await new ComuniService({ searchComuni } as any).cerca('bar')
    expect(trovati.map(c => `${c.name}/${c.code}`)).toEqual([
      'Baro/1',
      'Baro/2',
      'Albaro/3',
      'Isola del Bar/4',
    ])
    expect(trovati[0]).toEqual({ code: '1', name: 'Baro', provinciaSigla: 'ZZ' })
  })

  it.each([
    ['forli', 'Forlì'],
    ['FORLÌ', 'Forlì'],
    ["forli'", 'Forlì'],
    ['sant’agata', "Sant'Agata di Puglia"],
    ['presicce acquarica', 'Presicce-Acquarica'],
  ])('senza badare ad accenti, apostrofi e trattini: %s', async (q, atteso) => {
    const searchComuni = jest
      .fn()
      .mockResolvedValue([
        comune('1', 'Forlì'),
        comune('2', "Sant'Agata di Puglia"),
        comune('3', 'Presicce-Acquarica'),
      ])
    const trovati = await new ComuniService({ searchComuni } as any).cerca(q)
    expect(trovati.map(c => c.name)).toEqual([atteso])
  })

  it('soli apostrofi: nessun comune, non tutti', async () => {
    const searchComuni = jest.fn().mockResolvedValue([comune('1', 'Forlì')])
    expect(await new ComuniService({ searchComuni } as any).cerca("''")).toEqual([])
  })

  it('al massimo 20, anche se i prefissi vengono dopo in ordine alfabetico', async () => {
    const righe = [
      ...Array.from({ length: 30 }, (_, i) => comune(`a${i}`, `Aaro ${i}`)),
      comune('z', 'Ro'),
    ]
    const searchComuni = jest.fn().mockResolvedValue(righe)
    const trovati = await new ComuniService({ searchComuni } as any).cerca('ro')
    expect(trovati).toHaveLength(20)
    expect(trovati[0].code).toBe('z')
    // La ricerca condivisa va chiesta senza tetto a 20, o i prefissi resterebbero fuori.
    expect(searchComuni.mock.calls[0][1]).toBeGreaterThan(8000)
  })
})
