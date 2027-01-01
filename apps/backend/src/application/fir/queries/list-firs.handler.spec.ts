/**
 * List FIRs Query Handler - TDD Tests
 */

import { ListFIRsQueryHandler } from './list-firs.handler'
import { ListFIRsQuery } from './list-firs.query'
import {
  IFIRRepository,
  OpzioniElencoFir,
} from '../../../domain/fir/repositories/fir-repository.interface'
import { FIR, FIRStato } from '../../../domain/fir/aggregates/fir.aggregate'
import { formattaNumeroFir } from '../../../domain/fir/numero-fir'
import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'

// Mock Repository
class MockFIRRepository implements IFIRRepository {
  private progressiveCounter = 0
  private firs: FIR[] = []

  async findById(): Promise<FIR | null> {
    return null
  }

  async findByIdPublic(_id: string): Promise<FIR | null> {
    return null
  }

  async findByNumeroProgressivo(): Promise<FIR | null> {
    return null
  }

  async findByTenant(tenantId: string, filters?: any): Promise<FIR[]> {
    let results = this.firs.filter(
      fir =>
        fir.produttoreId === tenantId ||
        fir.trasportatoreId === tenantId ||
        fir.destinatarioId === tenantId
    )

    if (filters?.stato) {
      results = results.filter(fir => fir.stato === filters.stato)
    }

    return results
  }

  async findByStato(): Promise<FIR[]> {
    return []
  }

  async findByIds(ids: string[], tenantId: string): Promise<FIR[]> {
    return (await this.findByTenant(tenantId)).filter(fir => ids.includes(fir.id))
  }

  async prenotaTrasmissioneRentri(): Promise<boolean> {
    return true
  }

  async registraTransazioneInAttesa(): Promise<boolean> {
    return true
  }

  async elencaTrasmissioniRentriSospese(): Promise<
    Array<{ firId: string; tenantId: string; stato: 'SYNCING' | 'PENDING' }>
  > {
    return []
  }

  async findByRentriNumeroFir(): Promise<FIR | null> {
    return null
  }

  async save(): Promise<void> {}

  async delete(): Promise<void> {}

  async existsNumeroProgressivo(): Promise<boolean> {
    return false
  }

  async emettiConNumerazione(
    fir: FIR,
    anno: number,
    applica: (n: string) => void
  ): Promise<string> {
    this.progressiveCounter = (this.progressiveCounter ?? 0) + 1
    const numero = formattaNumeroFir(anno, this.progressiveCounter)
    applica(numero)
    await this.save()
    return numero
  }

  async count(): Promise<number> {
    return this.firs.length
  }

  addFIRs(firs: FIR[]) {
    this.firs.push(...firs)
  }
}

describe('ListFIRsQueryHandler', () => {
  let handler: ListFIRsQueryHandler
  let repository: MockFIRRepository

  beforeEach(() => {
    repository = new MockFIRRepository()
    handler = new ListFIRsQueryHandler(repository)
  })

  const createFIR = (produttoreId: string): FIR => {
    return FIR.create({
      produttoreId,
      rifiuto: {
        cerCode: '13 02 05*',
        quantita: 120,
        unitaMisura: UnitaMisura.KG,
      },
      trasportatoreId: 'tenant-transporter-456',
      destinatarioId: 'tenant-destination-789',
    })
  }

  describe('execute', () => {
    it('chiede la tolleranza opt-in e riporta nonLeggibili senza includerli in total', async () => {
      const fir = createFIR('tenant-123')
      const trovati = jest
        .spyOn(repository, 'findByTenant')
        .mockImplementation(async (_t: string, _f?: any, opzioni?: any) => {
          opzioni?.onNonLeggibile?.('fir-rotto-1')
          opzioni?.onNonLeggibile?.('fir-rotto-2')
          return [fir]
        })

      const result = await handler.execute(new ListFIRsQuery('tenant-123', 'user-123'))

      expect((trovati.mock.calls[0] as unknown[])[2]).toEqual({
        onNonLeggibile: expect.any(Function),
        senzaRelazioni: true,
      })
      expect(result.value.items).toHaveLength(1)
      expect(result.value.total).toBe(1)
      expect(result.value.nonLeggibili).toBe(2)
    })

    it('un FIR cancellato fra le due letture non conta in total: l elenco intero resta completo', async () => {
      const firs = Array.from({ length: 3 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)
      // La seconda lettura (quella con le relazioni) non trova piu' il primo.
      jest.spyOn(repository, 'findByIds').mockResolvedValue(firs.slice(1))

      const result = await handler.execute(
        new ListFIRsQuery('tenant-123', 'user-123', undefined, { page: 1, limit: 100_000 })
      )

      expect(result.value.items).toHaveLength(2)
      expect(result.value.total).toBe(2)
      expect(result.value.totalPages).toBe(1)
      expect(result.value.nonLeggibili).toBe(0)
    })

    it('illeggibile solo con le relazioni: esce da total sulla pagina che lo contiene', async () => {
      const firs = Array.from({ length: 11 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)
      jest
        .spyOn(repository, 'findByIds')
        .mockImplementation(async (ids: string[], _t?: string, opzioni?: OpzioniElencoFir) => {
          if (ids.includes(firs[10].id)) opzioni?.onNonLeggibile?.(firs[10].id)
          return firs.filter(f => ids.includes(f.id) && f.id !== firs[10].id)
        })
      const pagina = async (page: number) =>
        (
          await handler.execute(
            new ListFIRsQuery('tenant-123', 'user-123', undefined, { page, limit: 10 })
          )
        ).value

      // Limite noto: le altre pagine non caricano le sue relazioni e lo contano ancora.
      expect(await pagina(1)).toMatchObject({ total: 11, nonLeggibili: 0 })
      expect(await pagina(2)).toMatchObject({ total: 10, nonLeggibili: 1, items: [] })
    })

    it('should list all FIRs for tenant', async () => {
      const fir1 = createFIR('tenant-123')
      const fir2 = createFIR('tenant-123')
      const fir3 = createFIR('tenant-456') // Different tenant
      repository.addFIRs([fir1, fir2, fir3])

      const query = new ListFIRsQuery('tenant-123', 'user-123')

      const result = await handler.execute(query)

      expect(result.isSuccess).toBe(true)
      expect(result.value.items.length).toBe(2)
      expect(result.value.total).toBe(2)
    })

    it('should apply pagination (page 1)', async () => {
      const firs = Array.from({ length: 15 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)

      const query = new ListFIRsQuery('tenant-123', 'user-123', undefined, { page: 1, limit: 10 })

      const result = await handler.execute(query)

      expect(result.value.items.length).toBe(10)
      expect(result.value.page).toBe(1)
      expect(result.value.limit).toBe(10)
      expect(result.value.total).toBe(15)
      expect(result.value.totalPages).toBe(2)
    })

    it('should apply pagination (page 2)', async () => {
      const firs = Array.from({ length: 15 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)

      const query = new ListFIRsQuery('tenant-123', 'user-123', undefined, { page: 2, limit: 10 })

      const result = await handler.execute(query)

      expect(result.value.items.length).toBe(5) // Remaining items
      expect(result.value.page).toBe(2)
    })

    it('cerca su numero, parti e CER prima di tagliare la pagina', async () => {
      const vecchio = createFIR('tenant-123')
      vecchio.emetti('FIR-2024-000777', {
        firmatario: 'Test',
        timestamp: new Date(),
        certificato: 'cert',
      })
      // il formulario cercato e' oltre la prima pagina
      repository.addFIRs([createFIR('tenant-123'), createFIR('tenant-123'), vecchio])
      const cerca = (testo: string) =>
        handler.execute(
          new ListFIRsQuery('tenant-123', 'user-123', { cerca: testo }, { page: 1, limit: 2 })
        )

      const perNumero = await cerca('  2024-000777 ')
      expect(perNumero.value.items.map(f => f.id)).toEqual([vecchio.id])
      expect(perNumero.value.total).toBe(1)
      expect((await cerca('13 02 05')).value.total).toBe(3)
      expect((await cerca('introvabile')).value.total).toBe(0)
    })

    it('cerca anche nelle ragioni sociali di produttore e destinatario', async () => {
      const conParti = (id: string, produttore: string, destinatario: string) =>
        ({
          id,
          numeroProgressivo: null,
          produttore: { ragioneSociale: produttore },
          destinatario: { ragioneSociale: destinatario },
          rifiuto: { cerCode: '150101' },
        }) as unknown as FIR
      jest
        .spyOn(repository, 'findByTenant')
        .mockResolvedValue([
          conParti('a', 'Officina Alfa', 'Impianto Beta'),
          conParti('b', 'Cantiere Gamma', 'Impianto Delta'),
        ])
      const cerca = async (testo: string) =>
        (
          await handler.execute(new ListFIRsQuery('tenant-123', 'user-123', { cerca: testo }))
        ).value.items.map(f => f.id)

      expect(await cerca('ALFA')).toEqual(['a'])
      expect(await cerca('delta')).toEqual(['b'])
    })

    it('cerca anche sul numero RENTRI e sul CER scritto senza spazi', async () => {
      const con = (id: string, rentriNumeroFir: string | null, cerCode: string) =>
        ({
          id,
          numeroProgressivo: null,
          rentriNumeroFir,
          rifiuto: { cerCode },
        }) as unknown as FIR
      jest
        .spyOn(repository, 'findByTenant')
        .mockResolvedValue([con('a', 'ZZZZZ 000123 AB', '15 01 01'), con('b', null, '170904')])
      const cerca = async (testo: string) =>
        (
          await handler.execute(new ListFIRsQuery('tenant-123', 'user-123', { cerca: testo }))
        ).value.items.map(f => f.id)

      expect(await cerca('000123')).toEqual(['a'])
      expect(await cerca('150101')).toEqual(['a'])
      expect(await cerca('17 09 04')).toEqual(['b'])
    })

    it('should filter by stato', async () => {
      const fir1 = createFIR('tenant-123')
      const fir2 = createFIR('tenant-123')
      // Emit fir2 to change state
      fir2.emetti('FIR-2025-000001', {
        firmatario: 'Test',
        timestamp: new Date(),
        certificato: 'cert',
      })
      repository.addFIRs([fir1, fir2])

      const query = new ListFIRsQuery('tenant-123', 'user-123', {
        stato: FIRStato.EMESSO,
      })

      const result = await handler.execute(query)

      expect(result.value.items.length).toBe(1)
      expect(result.value.items[0].stato).toBe(FIRStato.EMESSO)
    })

    it('should use default pagination (page 1, limit 10)', async () => {
      const firs = Array.from({ length: 3 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)

      const query = new ListFIRsQuery('tenant-123', 'user-123') // No pagination specified

      const result = await handler.execute(query)

      expect(result.value.page).toBe(1)
      expect(result.value.limit).toBe(10)
      expect(result.value.items.length).toBe(3)
    })

    it('should return empty list if no FIRs', async () => {
      const query = new ListFIRsQuery('tenant-123', 'user-123')

      const result = await handler.execute(query)

      expect(result.isSuccess).toBe(true)
      expect(result.value.items.length).toBe(0)
      expect(result.value.total).toBe(0)
    })

    it('should calculate totalPages correctly', async () => {
      const firs = Array.from({ length: 25 }, () => createFIR('tenant-123'))
      repository.addFIRs(firs)

      const query = new ListFIRsQuery('tenant-123', 'user-123', undefined, { page: 1, limit: 10 })

      const result = await handler.execute(query)

      expect(result.value.totalPages).toBe(3) // 25 items / 10 per page = 3 pages
    })
  })
})
