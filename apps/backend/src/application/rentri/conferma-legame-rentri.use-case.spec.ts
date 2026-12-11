import { ConfermaLegameRENTRIUseCase } from './conferma-legame-rentri.use-case'
import { FirModificatoNelFrattempoError } from '../../core/domain/errors'
import { DomainException } from '../../domain/shared/domain-exception'

/**
 * ConfermaLegameRENTRIUseCase — TDD (R1 Task 2)
 *
 * Chiude il ciclo aperto dalla modalità IBRIDA: senza questo use case
 * `FIR.proporreLegameRENTRI` non avrebbe mai un modo di concludersi.
 */
describe('ConfermaLegameRENTRIUseCase', () => {
  let useCase: ConfermaLegameRENTRIUseCase
  let mockFIRRepository: any
  let mockLogger: any

  const FIR_ID = 'fir-123'
  const TENANT_ID = 'tenant-456'
  const NUMERO = 'RENTRI-NUM-000555'
  const VISTO = { numeroFirProposto: NUMERO, versione: 3 }

  beforeEach(() => {
    mockFIRRepository = {
      findById: jest.fn(),
      save: jest.fn(),
    }
    mockLogger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }

    useCase = new ConfermaLegameRENTRIUseCase(mockFIRRepository, mockLogger)
  })

  it('conferma una proposta pendente, legando ufficialmente il FIR', async () => {
    const mockFIR: any = {
      id: FIR_ID,
      tenantId: TENANT_ID,
      versione: 3,
      rentriNumeroFirProposto: NUMERO,
      rentriNumeroFir: null,
      confermaLegameRENTRI: jest.fn(function (this: any) {
        this.rentriNumeroFir = 'RENTRI-NUM-000555'
      }),
    }
    mockFIRRepository.findById.mockResolvedValue(mockFIR)

    const result = await useCase.execute(FIR_ID, TENANT_ID, VISTO, 'correlazione-1')

    expect(mockFIR.confermaLegameRENTRI).toHaveBeenCalledWith('correlazione-1')
    expect(mockFIRRepository.save).toHaveBeenCalledWith(mockFIR, { verificaVersione: true })
    expect(result.numeroFir).toBe('RENTRI-NUM-000555')
  })

  it('rifiuta se il FIR non esiste', async () => {
    mockFIRRepository.findById.mockResolvedValue(null)

    await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toThrow(DomainException)
    expect(mockFIRRepository.save).not.toHaveBeenCalled()
  })

  it('rifiuta un tenant diverso da quello proprietario del FIR', async () => {
    const mockFIR: any = {
      id: FIR_ID,
      tenantId: 'altro-tenant',
      versione: 3,
      rentriNumeroFirProposto: NUMERO,
    }
    mockFIRRepository.findById.mockResolvedValue(mockFIR)

    await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toThrow(DomainException)
    expect(mockFIRRepository.save).not.toHaveBeenCalled()
  })

  it('rifiuta se non esiste alcuna proposta pendente', async () => {
    const mockFIR: any = {
      id: FIR_ID,
      tenantId: TENANT_ID,
      rentriNumeroFirProposto: null,
    }
    mockFIRRepository.findById.mockResolvedValue(mockFIR)

    await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toThrow(DomainException)
    expect(mockFIRRepository.save).not.toHaveBeenCalled()
  })

  it('propaga l errore del repository (salvataggio condizionato fallito) senza loggare l esito', async () => {
    const mockFIR: any = {
      id: FIR_ID,
      tenantId: TENANT_ID,
      versione: 3,
      rentriNumeroFirProposto: NUMERO,
      confermaLegameRENTRI: jest.fn(),
    }
    mockFIRRepository.findById.mockResolvedValue(mockFIR)
    mockFIRRepository.save.mockRejectedValue(new FirModificatoNelFrattempoError(FIR_ID))

    await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toBeInstanceOf(
      FirModificatoNelFrattempoError
    )
    expect(mockLogger.info).not.toHaveBeenCalled()
  })

  describe('legame alla vista dell utente', () => {
    const firConProposta = (numero: string, versione: number): any => ({
      id: FIR_ID,
      tenantId: TENANT_ID,
      versione,
      rentriNumeroFirProposto: numero,
      rentriNumeroFir: null,
      confermaLegameRENTRI: jest.fn(),
    })

    it('numero proposto diverso da quello visto: 409 e nessun salvataggio', async () => {
      const fir = firConProposta('RENTRI-NUM-ALTRO', 3)
      mockFIRRepository.findById.mockResolvedValue(fir)

      await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toBeInstanceOf(
        FirModificatoNelFrattempoError
      )
      expect(fir.confermaLegameRENTRI).not.toHaveBeenCalled()
      expect(mockFIRRepository.save).not.toHaveBeenCalled()
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ motivo: 'NUMERO_PROPOSTO_DIVERSO' })
      )
      expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(NUMERO)
    })

    it('versione diversa da quella vista: 409 e nessun salvataggio', async () => {
      const fir = firConProposta(NUMERO, 4)
      mockFIRRepository.findById.mockResolvedValue(fir)

      await expect(useCase.execute(FIR_ID, TENANT_ID, VISTO)).rejects.toBeInstanceOf(
        FirModificatoNelFrattempoError
      )
      expect(fir.confermaLegameRENTRI).not.toHaveBeenCalled()
      expect(mockFIRRepository.save).not.toHaveBeenCalled()
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ motivo: 'VERSIONE_DIVERSA' })
      )
    })

    it('numero e versione visti coincidono: salva con la verifica di versione', async () => {
      const fir = firConProposta(NUMERO, 3)
      fir.confermaLegameRENTRI.mockImplementation(function (this: any) {
        this.rentriNumeroFir = NUMERO
      })
      mockFIRRepository.findById.mockResolvedValue(fir)

      await useCase.execute(FIR_ID, TENANT_ID, VISTO)

      expect(mockFIRRepository.save).toHaveBeenCalledWith(fir, { verificaVersione: true })
    })
  })
})
