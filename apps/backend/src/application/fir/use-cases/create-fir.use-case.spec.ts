/**
 * Create FIR Use Case - TDD Tests
 */

import { CreateFIRUseCase } from './create-fir.use-case'
import { CreateFIRCommand } from '../commands/create-fir.command'
import { IFIRRepository } from '../../../domain/fir/repositories/fir-repository.interface'
import { ICERRepository } from '../../../domain/cer/repositories/cer-repository.interface'
import { ProduttoreRepository } from '../../../domain/registry/repositories/produttore.repository'
import { TrasportatoreRepository } from '../../../domain/registry/repositories/trasportatore.repository'
import { DestinatarioRepository } from '../../../domain/registry/repositories/destinatario.repository'
import { Produttore } from '../../../domain/registry/entities/produttore'
import { Trasportatore } from '../../../domain/registry/entities/trasportatore'
import { Destinatario } from '../../../domain/registry/entities/destinatario'
import { PartitaIVA } from '../../../domain/registry/value-objects/partita-iva'
import { Indirizzo } from '../../../domain/registry/value-objects/indirizzo'
import {
  FIR,
  FIRStato,
  TipoTratta,
  ProvenienzaRifiuto,
} from '../../../domain/fir/aggregates/fir.aggregate'
import { SedeNonValidaPerRuoloError } from '../../../core/domain/errors'
import { formattaNumeroFir } from '../../../domain/fir/numero-fir'
import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'

// Mock Repositories
class MockFIRRepository implements IFIRRepository {
  private progressiveCounter = 0
  private firs: Map<string, FIR> = new Map()

  async findById(id: string): Promise<FIR | null> {
    return this.firs.get(id) || null
  }

  async findByIdPublic(id: string): Promise<FIR | null> {
    return this.firs.get(id) || null
  }

  async findByNumeroProgressivo(numeroProgressivo: string): Promise<FIR | null> {
    for (const fir of this.firs.values()) {
      if (fir.numeroProgressivo === numeroProgressivo) return fir
    }
    return null
  }

  async findByTenant(_tenantId: string, _filters?: any): Promise<FIR[]> {
    return Array.from(this.firs.values())
  }

  async findByStato(stato: FIRStato, _tenantId?: string): Promise<FIR[]> {
    return Array.from(this.firs.values()).filter(f => f.stato === stato)
  }

  async findByIds(ids: string[]): Promise<FIR[]> {
    return Array.from(this.firs.values()).filter(f => ids.includes(f.id))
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

  async save(fir: FIR): Promise<void> {
    this.firs.set(fir.id, fir)
  }

  async delete(id: string): Promise<void> {
    this.firs.delete(id)
  }

  async existsNumeroProgressivo(numeroProgressivo: string): Promise<boolean> {
    return (await this.findByNumeroProgressivo(numeroProgressivo)) !== null
  }

  async emettiConNumerazione(
    fir: FIR,
    anno: number,
    applica: (n: string) => void
  ): Promise<string> {
    this.progressiveCounter = (this.progressiveCounter ?? 0) + 1
    const numero = formattaNumeroFir(anno, this.progressiveCounter)
    applica(numero)
    await this.save(fir)
    return numero
  }

  async count(_filters?: any): Promise<number> {
    return this.firs.size
  }
}

class MockCERRepository implements ICERRepository {
  private existingCodes = new Set<string>()
  /** Codici storici ma non più utilizzabili per un FIR nuovo (v. test dedicati). */
  private nonUtilizzabili = new Set<string>()

  addCode(code: string) {
    this.existingCodes.add(code)
  }

  /** Simula un codice rimosso da RENTRI: esiste ancora (storico) ma non è più selezionabile. */
  marcaComeNonUtilizzabile(code: string) {
    this.existingCodes.add(code)
    this.nonUtilizzabili.add(code)
  }

  async findByCode(code: string): Promise<any> {
    return this.existingCodes.has(code) ? { code } : null
  }

  async findById(_id: string): Promise<any> {
    return null
  }

  async search(_keyword: string, _filters?: any): Promise<any[]> {
    return []
  }

  async findByCategory(_category: string): Promise<any[]> {
    return []
  }

  async findAllPericolosi(): Promise<any[]> {
    return []
  }

  async findPaginated(): Promise<{ items: any[]; total: number }> {
    return { items: [], total: 0 }
  }

  async save(_cer: any): Promise<void> {}

  async saveMany(_cers: any[]): Promise<void> {}

  async count(): Promise<number> {
    return this.existingCodes.size
  }

  async exists(code: string): Promise<boolean> {
    return this.existingCodes.has(code)
  }

  async isUtilizzabilePerNuovoFormulario(code: string): Promise<boolean> {
    return this.existingCodes.has(code) && !this.nonUtilizzabili.has(code)
  }

  async upsertFromRentri(): Promise<void> {}

  async marcaRimossoDaRentriSeAttivo(): Promise<boolean> {
    return false
  }

  async listTuttiICodici(): Promise<string[]> {
    return Array.from(this.existingCodes)
  }
}

// Registry mocks: restituiscono un'anagrafica per ogni id non vuoto, salvo
// quelli aggiunti a `missing` (per simulare anagrafica inesistente).
class MockProduttoreRepository implements ProduttoreRepository {
  missing = new Set<string>()
  async save(): Promise<void> {}
  async findById(id: string): Promise<Produttore | null> {
    if (!id || this.missing.has(id)) return null
    return Produttore.reconstitute({
      id,
      ragioneSociale: 'Produttore SpA',
      dittaId: 'ditta-1',
      sedeId: 'sede-1',
      partitaIVA: PartitaIVA.create('12345678901'),
      sedeLegale: Indirizzo.create({
        via: 'Via Roma',
        civico: '1',
        cap: '00100',
        citta: 'Roma',
        provincia: 'RM',
      }),
      pec: 'prod@pec.it',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  }
  async findByTenantId(): Promise<Produttore[]> {
    return []
  }
  async crea(): Promise<void> {}
  async findByDittaId(): Promise<Produttore | null> {
    return null
  }
  async delete(): Promise<void> {}
}

class MockTrasportatoreRepository implements TrasportatoreRepository {
  missing = new Set<string>()
  async save(): Promise<void> {}
  async findById(id: string): Promise<Trasportatore | null> {
    if (!id || this.missing.has(id)) return null
    return Trasportatore.reconstitute({
      id,
      ragioneSociale: 'Trasporti Srl',
      dittaId: 'ditta-1',
      sedeId: 'sede-1',
      partitaIVA: PartitaIVA.create('22345678901'),
      sedeLegale: Indirizzo.create({
        via: 'Via Po',
        civico: '2',
        cap: '10100',
        citta: 'Torino',
        provincia: 'TO',
      }),
      numeroIscrizione: 'ALBO-123',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  }
  async findByTenantId(): Promise<Trasportatore[]> {
    return []
  }
  async crea(): Promise<void> {}
  async findByDittaId(): Promise<Trasportatore | null> {
    return null
  }
  async findByNumeroIscrizione(): Promise<Trasportatore | null> {
    return null
  }
  async delete(): Promise<void> {}
}

class MockDestinatarioRepository implements DestinatarioRepository {
  missing = new Set<string>()
  async save(): Promise<void> {}
  async findById(id: string): Promise<Destinatario | null> {
    if (!id || this.missing.has(id)) return null
    return Destinatario.reconstitute({
      id,
      ragioneSociale: 'Impianto Recupero Srl',
      dittaId: 'ditta-1',
      sedeId: 'sede-1',
      partitaIVA: PartitaIVA.create('32345678901'),
      sede: Indirizzo.create({
        via: 'Via Etna',
        civico: '3',
        cap: '95100',
        citta: 'Catania',
        provincia: 'CT',
      }),
      numeroAutorizzazione: 'AUT-999',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  }
  async findByTenantId(): Promise<Destinatario[]> {
    return []
  }
  async crea(): Promise<void> {}
  async findByDittaId(): Promise<Destinatario | null> {
    return null
  }
  async findByNumeroAutorizzazione(): Promise<Destinatario | null> {
    return null
  }
  async delete(): Promise<void> {}
}

describe('CreateFIRUseCase', () => {
  let useCase: CreateFIRUseCase
  let firRepository: MockFIRRepository
  let cerRepository: MockCERRepository
  let produttoreRepository: MockProduttoreRepository
  let trasportatoreRepository: MockTrasportatoreRepository
  let destinatarioRepository: MockDestinatarioRepository

  beforeEach(() => {
    firRepository = new MockFIRRepository()
    cerRepository = new MockCERRepository()
    produttoreRepository = new MockProduttoreRepository()
    trasportatoreRepository = new MockTrasportatoreRepository()
    destinatarioRepository = new MockDestinatarioRepository()
    useCase = new CreateFIRUseCase(
      firRepository,
      cerRepository,
      produttoreRepository,
      trasportatoreRepository,
      destinatarioRepository
    )
  })

  const createValidCommand = (): CreateFIRCommand => {
    return new CreateFIRCommand(
      'tenant-producer-123',
      {
        cerCode: '13 02 05*',
        quantita: 120,
        unitaMisura: UnitaMisura.KG,
        statoFisico: 'Liquido',
      },
      'tenant-transporter-456',
      'tenant-destination-789',
      'user-123',
      'tenant-1',
      ProvenienzaRifiuto.SPECIALE,
      TipoTratta.TERRESTRE
    )
  }

  describe('execute', () => {
    it('should create FIR successfully', async () => {
      cerRepository.addCode('13 02 05*')
      const command = createValidCommand()

      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      expect(result.value).toBeInstanceOf(FIR)
      expect(result.value.stato).toBe(FIRStato.BOZZA)
      expect(result.value.produttoreId).toBe('tenant-producer-123')
      expect(result.value.rifiuto.cerCode).toBe('13 02 05*')
    })

    it('should snapshot the parties anagrafica from the registries', async () => {
      cerRepository.addCode('13 02 05*')
      const result = await useCase.execute(createValidCommand())

      expect(result.isSuccess).toBe(true)
      // snapshot immutabile: ragione sociale e P.IVA reali, non stringhe vuote
      expect(result.value.produttore?.ragioneSociale).toBe('Produttore SpA')
      expect(result.value.produttore?.partitaIva).toBe('12345678901')
      expect(result.value.produttore?.indirizzo).toContain('Roma')
      expect(result.value.trasportatore?.ragioneSociale).toBe('Trasporti Srl')
      expect(result.value.destinatario?.ragioneSociale).toBe('Impianto Recupero Srl')
      // l'operatore creatore è tracciato per la FK producerUserId
      expect(result.value.creatoDaUserId).toBe('user-123')
      // il FIR porta il tenant reale (isolamento multi-tenant, #7)
      expect(result.value.tenantId).toBe('tenant-1')
    })

    it('should fail if produttore is not in the registry', async () => {
      cerRepository.addCode('13 02 05*')
      produttoreRepository.missing.add('tenant-producer-123')

      const result = await useCase.execute(createValidCommand())

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Produttore not found')
      expect(result.code).toBe('ANAGRAFICA_MANCANTE')
    })

    it('should persist FIR to repository', async () => {
      cerRepository.addCode('13 02 05*')
      const command = createValidCommand()

      const result = await useCase.execute(command)

      const saved = await firRepository.findById(result.value.id)
      expect(saved).not.toBeNull()
      expect(saved?.id).toBe(result.value.id)
    })

    it('should fail if CER code does not exist', async () => {
      // CER code not added to repository
      const command = createValidCommand()

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('CER code not found')
      expect(result.code).toBe('CER_NON_VALIDO')
      expect(result.error).toContain('13 02 05*')
    })

    it('should fail with a readable message if the CER code was removed by RENTRI (rimosso, ma storicamente esistente)', async () => {
      // Un codice noto (es. seedato localmente) che l'ente ha smesso di
      // confermare: esiste ancora nel catalogo (findByCode/exists = true),
      // ma non è più utilizzabile per un FIR NUOVO — il rischio centrale del
      // piano R4 Task 4.
      cerRepository.marcaComeNonUtilizzabile('13 02 05*')
      const command = createValidCommand()

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain(
        "Questo codice CER non è più valido secondo il registro dell'ente"
      )
      // Non deve MAI confondersi col messaggio "non trovato": il codice esiste,
      // solo non è più selezionabile per un formulario nuovo.
      expect(result.error).not.toContain('CER code not found')
      expect(result.code).toBe('CER_NON_VALIDO')
    })

    it('should fail if produttoreId is missing', async () => {
      cerRepository.addCode('13 02 05*')
      const command = new CreateFIRCommand(
        '', // Empty produttoreId
        { cerCode: '13 02 05*', quantita: 120 },
        'tenant-transporter-456',
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE
      )

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Produttore, Trasportatore and Destinatario are required')
      expect(result.code).toBe('ANAGRAFICA_MANCANTE')
    })

    it('should fail if trasportatoreId is missing', async () => {
      cerRepository.addCode('13 02 05*')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '13 02 05*', quantita: 120 },
        '', // Empty trasportatoreId
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE
      )

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Produttore, Trasportatore and Destinatario are required')
    })

    it('should fail if destinatarioId is missing', async () => {
      cerRepository.addCode('13 02 05*')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '13 02 05*', quantita: 120 },
        'tenant-transporter-456',
        '', // Empty destinatarioId
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE
      )

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Produttore, Trasportatore and Destinatario are required')
    })

    it('should fail if quantita is invalid (negative)', async () => {
      cerRepository.addCode('13 02 05*')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '13 02 05*', quantita: -100 }, // Invalid quantity
        'tenant-transporter-456',
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE
      )

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Failed to create FIR')
    })

    it('should create FIR with default unitaMisura (KG)', async () => {
      cerRepository.addCode('15 01 01')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '15 01 01', quantita: 50 }, // No unitaMisura specified
        'tenant-transporter-456',
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE
      )

      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      expect(result.value.rifiuto.quantita.unitaMisura).toBe(UnitaMisura.KG)
    })

    it('should snapshot additional carriers for intermodal transport', async () => {
      cerRepository.addCode('13 02 05*')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '13 02 05*', quantita: 120 },
        'tenant-transporter-456',
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE,
        [
          { trasportatoreId: 'carrier-rail', tipoTratta: TipoTratta.FERROVIARIA, ordine: 2 },
          { trasportatoreId: 'carrier-sea', tipoTratta: TipoTratta.MARITTIMA, ordine: 3 },
        ]
      )

      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      const tratte = result.value.trasportatoriAggiuntivi
      expect(tratte).toHaveLength(2)
      expect(tratte[0]).toMatchObject({
        ordine: 2,
        tipoTratta: TipoTratta.FERROVIARIA,
        trasportatoreId: 'carrier-rail',
        denominazione: 'Trasporti Srl',
        partitaIva: '22345678901',
        numeroIscrizioneAlbo: 'ALBO-123',
      })
      expect(tratte[1].tipoTratta).toBe(TipoTratta.MARITTIMA)
    })

    it('should fail if an additional carrier is not in the registry', async () => {
      cerRepository.addCode('13 02 05*')
      trasportatoreRepository.missing.add('carrier-missing')
      const command = new CreateFIRCommand(
        'tenant-producer-123',
        { cerCode: '13 02 05*', quantita: 120 },
        'tenant-transporter-456',
        'tenant-destination-789',
        'user-123',
        'tenant-1',
        ProvenienzaRifiuto.SPECIALE,
        TipoTratta.TERRESTRE,
        [{ trasportatoreId: 'carrier-missing', tipoTratta: TipoTratta.TERRESTRE, ordine: 2 }]
      )

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('Trasportatore not found: carrier-missing')
      expect(result.code).toBe('ANAGRAFICA_MANCANTE')
    })

    it('should create a FIR with no additional carriers (backward compatible)', async () => {
      cerRepository.addCode('13 02 05*')
      const result = await useCase.execute(createValidCommand())

      expect(result.isSuccess).toBe(true)
      expect(result.value.trasportatoriAggiuntivi).toEqual([])
    })

    it('should create multiple FIRs independently', async () => {
      cerRepository.addCode('13 02 05*')
      const command1 = createValidCommand()
      const command2 = createValidCommand()

      const result1 = await useCase.execute(command1)
      const result2 = await useCase.execute(command2)

      expect(result1.isSuccess).toBe(true)
      expect(result2.isSuccess).toBe(true)
      expect(result1.value.id).not.toBe(result2.value.id)

      const count = await firRepository.count()
      expect(count).toBe(2)
    })
  })

  describe('sede delle parti (F2-10 D9)', () => {
    const SEDE_P = 'aaaaaaaa-0000-4000-8000-00000000000a'
    const SEDE_D = 'bbbbbbbb-0000-4000-8000-00000000000b'

    beforeEach(() => {
      cerRepository.addCode('13 02 05*')
    })

    const comandoConSedi = (produttoreSedeId?: string, destinatarioSedeId?: string) => {
      const base = createValidCommand()
      return new CreateFIRCommand(
        base.produttoreId,
        base.rifiuto,
        base.trasportatoreId,
        base.destinatarioId,
        base.userId,
        base.tenantId,
        base.provenienza,
        base.tipoTrattaPrincipale,
        [],
        undefined,
        produttoreSedeId,
        destinatarioSedeId
      )
    }

    it('senza sede nel DTO: i registri sono letti senza opzioni (sede predefinita del ruolo)', async () => {
      const p = jest.spyOn(produttoreRepository, 'findById')
      const d = jest.spyOn(destinatarioRepository, 'findById')
      const result = await useCase.execute(comandoConSedi())
      expect(result.isSuccess).toBe(true)
      expect(p).toHaveBeenCalledWith('tenant-producer-123')
      expect(d).toHaveBeenCalledWith('tenant-destination-789')
      expect(result.value.produttore?.sedeId).toBe('sede-1')
      expect(result.value.destinatario?.sedeId).toBe('sede-1')
      // Il trasportatore non ha sede sul FIR.
      expect(result.value.trasportatore?.sedeId).toBeUndefined()
    })

    it('con le sedi nel DTO: findById(id, { sedeId }) per produttore e destinatario', async () => {
      const p = jest.spyOn(produttoreRepository, 'findById')
      const d = jest.spyOn(destinatarioRepository, 'findById')
      const result = await useCase.execute(comandoConSedi(SEDE_P, SEDE_D))
      expect(result.isSuccess).toBe(true)
      expect(p).toHaveBeenCalledWith('tenant-producer-123', { sedeId: SEDE_P })
      expect(d).toHaveBeenCalledWith('tenant-destination-789', { sedeId: SEDE_D })
    })

    it('sede non valida per il produttore: Result.fail (400), nulla salvato', async () => {
      jest
        .spyOn(produttoreRepository, 'findById')
        .mockRejectedValue(new SedeNonValidaPerRuoloError('produttore'))
      const result = await useCase.execute(comandoConSedi(SEDE_P))
      expect(result.isFailure).toBe(true)
      expect(result.error).toBe('La sede indicata non è una sede attiva del produttore scelto')
      expect(result.code).toBe('SEDE_NON_VALIDA')
      expect(await firRepository.count()).toBe(0)
    })

    it('sede non valida per il destinatario: Result.fail (400), nulla salvato', async () => {
      jest
        .spyOn(destinatarioRepository, 'findById')
        .mockRejectedValue(new SedeNonValidaPerRuoloError('destinatario'))
      const result = await useCase.execute(comandoConSedi(undefined, SEDE_D))
      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('destinatario')
      expect(await firRepository.count()).toBe(0)
    })
  })

  describe('dati di viaggio noti alla creazione (FIR in viaggio P2)', () => {
    const conViaggio = (datiViaggio: Record<string, unknown> | undefined) => {
      const dati = {
        salvaDatiPartenza: jest.fn().mockResolvedValue(undefined),
        leggi: jest.fn(),
        aggiornaQuantitaDopoEnte: jest.fn(),
        aggiornaTrasportoDopoEnte: jest.fn(),
      }
      const uc = new CreateFIRUseCase(
        firRepository,
        cerRepository,
        produttoreRepository,
        trasportatoreRepository,
        destinatarioRepository,
        dati as any
      )
      const base = createValidCommand()
      const comando = new CreateFIRCommand(
        base.produttoreId,
        base.rifiuto,
        base.trasportatoreId,
        base.destinatarioId,
        base.userId,
        base.tenantId,
        base.provenienza,
        base.tipoTrattaPrincipale,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        datiViaggio as any
      )
      cerRepository.addCode('13 02 05*')
      return { uc, dati, comando }
    }

    it('salva rinfusa, conducente e percorso DOPO il save del FIR e la targa va nello snapshot del trasportatore', async () => {
      const { uc, dati, comando } = conViaggio({
        rinfusa: true,
        targaAutomezzo: ' ab123cd ',
        conducenteNome: ' Mario ',
        conducenteCognome: 'Rossi',
        targaRimorchio: 'xy987zw',
        percorso: '',
      })
      const result = await uc.execute(comando)

      expect(result.isSuccess).toBe(true)
      expect(result.value.trasportatore?.targaVeicolo).toBe('AB123CD')
      expect(dati.salvaDatiPartenza).toHaveBeenCalledWith('tenant-1', result.value.id, {
        verificatoInPartenza: undefined,
        rinfusa: true,
        conducenteNome: 'Mario',
        conducenteCognome: 'Rossi',
        targaRimorchio: 'XY987ZW',
        percorso: null,
      })
      expect(result.value.datiViaggio).toMatchObject({
        rinfusa: true,
        conducenteNome: 'Mario',
        targaRimorchio: 'XY987ZW',
        percorso: null,
      })
    })

    it('senza dati di viaggio non scrive nulla e non tocca la targa', async () => {
      const { uc, dati, comando } = conViaggio(undefined)
      const result = await uc.execute(comando)
      expect(result.isSuccess).toBe(true)
      expect(dati.salvaDatiPartenza).not.toHaveBeenCalled()
      expect(result.value.trasportatore?.targaVeicolo).toBeUndefined()
    })

    it('se il FIR non si salva i dati di viaggio non si scrivono', async () => {
      const { uc, dati, comando } = conViaggio({ rinfusa: true })
      jest.spyOn(firRepository, 'save').mockRejectedValueOnce(new Error('db giu'))
      const result = await uc.execute(comando)
      expect(result.isFailure).toBe(true)
      expect(dati.salvaDatiPartenza).not.toHaveBeenCalled()
    })
  })

  describe('P2028 sul salvataggio con il controllo del limite', () => {
    const primaDiScrivere = async () => {}
    const scaduta = Object.assign(new Error('Transaction already closed'), { code: 'P2028' })

    beforeEach(() => cerRepository.addCode('13 02 05*'))

    /** `scritto`: il commit e' arrivato al database prima che Prisma segnalasse la scadenza. */
    function saveScaduto(scritto: boolean) {
      const vero = firRepository.save.bind(firRepository)
      jest.spyOn(firRepository, 'save').mockImplementationOnce(async fir => {
        if (scritto) await vero(fir)
        throw scaduta
      })
    }

    it('il FIR c’e’: la creazione e’ riuscita', async () => {
      saveScaduto(true)
      const result = await useCase.execute(createValidCommand(), { primaDiScrivere })
      expect(result.isSuccess).toBe(true)
      expect(await firRepository.findById(result.value.id)).toBe(result.value)
    })

    it('il FIR non c’e’: 409 che invita a controllare l’elenco', async () => {
      saveScaduto(false)
      await expect(
        useCase.execute(createValidCommand(), { primaDiScrivere })
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('controlla l’elenco'),
      })
    })

    it('il FIR e’ di un’altra azienda: non vale come riuscita', async () => {
      saveScaduto(false)
      jest.spyOn(firRepository, 'findById').mockResolvedValueOnce({ tenantId: 'tenant-2' } as FIR)
      await expect(
        useCase.execute(createValidCommand(), { primaDiScrivere })
      ).rejects.toMatchObject({ status: 409 })
    })

    it('la rilettura fallisce: 409 che dice di controllare l’elenco', async () => {
      saveScaduto(true)
      jest.spyOn(firRepository, 'findById').mockRejectedValueOnce(new Error('db giu'))
      await expect(
        useCase.execute(createValidCommand(), { primaDiScrivere })
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('controlla l’elenco dei formulari prima di riprovare'),
      })
    })

    it('senza controllo del limite non cambia nulla', async () => {
      saveScaduto(true)
      const rilettura = jest.spyOn(firRepository, 'findById')
      const result = await useCase.execute(createValidCommand())
      expect(result.isFailure).toBe(true)
      expect(rilettura).not.toHaveBeenCalled()
    })
  })
})
