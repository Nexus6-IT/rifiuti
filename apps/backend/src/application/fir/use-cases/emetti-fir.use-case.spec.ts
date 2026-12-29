/**
 * Emetti FIR Use Case - TDD Tests
 *
 * Task 4 (pipeline P3): la firma del produttore non è più una costante
 * ('FIRMA-NON-QUALIFICATA') passata dal chiamante, ma prodotta invocando il
 * sottosistema crittografico (DigitalSignatureService) sul documento canonico
 * dell'aggregate FIR crittografico (stessa riga fisica, aggregate separato).
 */

import { EmettiFIRUseCase } from './emetti-fir.use-case'
import { EmettiFIRCommand } from '../commands/emetti-fir.command'
import {
  IFIRRepository,
  OpzioniEmissioneConNumerazione,
} from '../../../domain/fir/repositories/fir-repository.interface'
import { FIR, FIRStato } from '../../../domain/fir/aggregates/fir.aggregate'
import {
  CODICE_CERTIFICATO_MANCANTE,
  MESSAGGIO_CERTIFICATO_MANCANTE,
} from '../../../infrastructure/rentri/rentri-credential.resolver'
import { formattaNumeroFir } from '../../../domain/fir/numero-fir'
import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'
import { FIR as CryptoFIR } from '../../../domain/fir/fir.aggregate'
import { FIRRepository as CryptoFIRRepository } from '../../../domain/fir/fir.repository'
import { DigitalSignatureService } from '../../signatures/digital-signature.service'
import { LoggerService } from '../../../core/logger/logger.service'
import { scortaRentriVuota } from '../../../domain/rentri/scorta-rentri-vuota'
import {
  ContinuitaCambiataError,
  NumeroVidimatoNonOttenibileInContinuitaError,
} from '../../rentri/continuita/continuita-errori'
import { SedePrincipaleNonAttivaError } from '../../rentri/scorta/sede-principale-non-attiva'
import { annoSolareItaliano } from '../../../core/time/anno-italiano'
import {
  FirAnnullatoNelFrattempoError,
  FirModificatoNelFrattempoError,
  FirNonModificabileError,
  FirNonPiuInBozzaError,
} from '../../../core/domain/errors'

// Mock Repository (ciclo di vita)
class MockFIRRepository implements IFIRRepository {
  private firs: Map<string, FIR> = new Map()
  private progressiveCounter = 0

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

  async findByTenant(): Promise<FIR[]> {
    return []
  }

  async findByStato(): Promise<FIR[]> {
    return []
  }

  async findByIds(): Promise<FIR[]> {
    return []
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

  async delete(): Promise<void> {}

  async existsNumeroProgressivo(numeroProgressivo: string): Promise<boolean> {
    return (await this.findByNumeroProgressivo(numeroProgressivo)) !== null
  }

  async emettiConNumerazione(
    fir: FIR,
    anno: number,
    applica: (n: string) => void,
    _opzioni?: OpzioniEmissioneConNumerazione
  ): Promise<string> {
    this.progressiveCounter = (this.progressiveCounter ?? 0) + 1
    const numero = formattaNumeroFir(anno, this.progressiveCounter)
    applica(numero)
    await this.save(fir)
    return numero
  }

  async count(): Promise<number> {
    return this.firs.size
  }

  addFIR(fir: FIR) {
    this.firs.set(fir.id, fir)
  }
}

/**
 * Fake del repository crittografico (fir.repository.ts): rappresenta la
 * STESSA riga fisica FIR letta dall'aggregate crittografico. `firNumber` è
 * mutabile per simulare l'assegnazione del numero progressivo all'emissione
 * (task di stabilità: la firma va verificata come valida anche dopo).
 */
class FakeCryptoFIRRepository implements CryptoFIRRepository {
  firNumber: string | null = null

  // NOTA: `firId` non è più usato per filtrare — il fake risponde per
  // QUALSIASI id richiesto (i test istanziano più FIR lifecycle sullo stesso
  // repository crittografico condiviso). Il parametro resta nel costruttore
  // solo per retrocompatibilità di firma con i call site esistenti.
  constructor(_firId?: string) {}

  private buildCryptoFir(id: string): CryptoFIR {
    return CryptoFIR.create({
      id,
      firNumber: this.firNumber,
      tenantId: 'tenant-uuid-real-001',
      producerPartitaIva: '12345678901',
      producerName: 'Produttore SRL',
      producerAddress: 'Via Test 1',
      cerCode: '13 02 05*',
      quantity: 120,
      unit: 'KG',
    })
  }

  async findById(id: string): Promise<CryptoFIR | null> {
    return this.buildCryptoFir(id)
  }

  async findByIdPublic(id: string): Promise<CryptoFIR | null> {
    return this.findById(id)
  }

  async findByNumeroProgressivo(): Promise<CryptoFIR | null> {
    return null
  }

  async save(fir: CryptoFIR): Promise<CryptoFIR> {
    return fir
  }

  async update(fir: CryptoFIR): Promise<CryptoFIR> {
    return fir
  }

  async delete(): Promise<void> {}

  async getCurrentWorkloadByDriver(): Promise<number> {
    return 0
  }
}

function buildMockLogger(): jest.Mocked<LoggerService> {
  return {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as any
}

/**
 * Fake dell'orchestrazione RENTRI (R1 Task 2): questa suite copre
 * l'emissione del ciclo di vita, non la decisione di trasmissione secondo
 * la modalità (coperta da `trasmetti-fir-secondo-modalita.use-case.spec.ts`).
 * Qui basta uno spy che registra le invocazioni.
 */
function buildMockTrasmissioneRentri(): { eseguiSeAutomatica: jest.Mock } {
  return {
    eseguiSeAutomatica: jest.fn().mockResolvedValue({ avviata: false, motivo: 'MANUALE' }),
  }
}

describe('EmettiFIRUseCase', () => {
  let useCase: EmettiFIRUseCase
  let repository: MockFIRRepository
  let cryptoRepository: FakeCryptoFIRRepository
  let signatureService: DigitalSignatureService
  let trasmissioneRentri: ReturnType<typeof buildMockTrasmissioneRentri>
  let logger: jest.Mocked<LoggerService>

  const TENANT_ID = 'tenant-uuid-real-001'
  const PRODUTTORE_ID = 'produttore-uuid-different-999'

  const createBozzaFIR = (): FIR => {
    return FIR.create({
      produttoreId: PRODUTTORE_ID,
      tenantId: TENANT_ID,
      rifiuto: {
        cerCode: '13 02 05*',
        quantita: 120,
        unitaMisura: UnitaMisura.KG,
      },
      trasportatoreId: 'tenant-transporter-456',
      destinatarioId: 'tenant-destination-789',
    })
  }

  beforeEach(() => {
    repository = new MockFIRRepository()
    const fir = createBozzaFIR()
    repository.addFIR(fir)
    cryptoRepository = new FakeCryptoFIRRepository(fir.id)
    signatureService = new DigitalSignatureService(buildMockLogger())
    trasmissioneRentri = buildMockTrasmissioneRentri()
    logger = buildMockLogger()
    useCase = new EmettiFIRUseCase(
      repository,
      cryptoRepository,
      signatureService,
      trasmissioneRentri as any,
      logger
    )
  })

  // Le suite originali usano un FIR diverso creato ad-hoc in ogni test tramite
  // `createBozzaFIR()` + `repository.addFIR`; il fir di beforeEach resta
  // inutilizzato in quei casi (nessun conflitto, id sempre nuovo per FIR.create).

  describe('execute', () => {
    it('should emit FIR from BOZZA state', async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')

      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      expect(result.value.stato).toBe(FIRStato.EMESSO)
      expect(result.value.numeroProgressivo).toBeDefined()
      expect(result.value.numeroProgressivo).toMatch(/^FIR-\d{4}-\d{6}$/)
    })

    /**
     * R1 Task 2: il punto di aggancio con la trasmissione RENTRI è
     * un'invocazione diretta, non un evento — dopo un'emissione riuscita
     * `TrasmettiFIRSecondoModalitaUseCase.eseguiSeAutomatica` DEVE essere
     * chiamato senza che il chiamante di `EmettiFIRUseCase` debba fare
     * nient'altro: è esattamente "senza alcuna chiamata esplicita".
     */
    it("chiama l'orchestrazione RENTRI dopo un'emissione riuscita, senza alcuna chiamata esplicita del test", async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      expect(trasmissioneRentri.eseguiSeAutomatica).toHaveBeenCalledTimes(1)
      expect(trasmissioneRentri.eseguiSeAutomatica).toHaveBeenCalledWith({
        firId: fir.id,
        tenantId: TENANT_ID,
      })
    })

    describe('esito RENTRI registrato durante l’emissione', () => {
      const preparaEmissione = () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        cryptoRepository = new FakeCryptoFIRRepository(fir.id)
        useCase = new EmettiFIRUseCase(
          repository,
          cryptoRepository,
          signatureService,
          trasmissioneRentri as any,
          logger
        )
        return fir
      }

      it("AUTOMATICA senza certificato: la risposta dell'emissione porta già PERMANENTLY_FAILED RENTRI_CERTIFICATO_MANCANTE", async () => {
        const fir = preparaEmissione()
        // L'orchestrazione salva l'esito su una propria istanza (come in produzione, dove
        // rilegge dal DB): quella in memoria dell'emissione resta PENDING.
        const riletto = createBozzaFIR()
        riletto.markRENTRISyncFailed(MESSAGGIO_CERTIFICATO_MANCANTE, CODICE_CERTIFICATO_MANCANTE)
        trasmissioneRentri.eseguiSeAutomatica.mockImplementation(async () => {
          jest.spyOn(repository, 'findById').mockResolvedValue(riletto)
          return { avviata: false, motivo: 'CERTIFICATO_MANCANTE', esitoRegistrato: true }
        })

        const result = await useCase.execute(
          new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
        )

        expect(result.isSuccess).toBe(true)
        expect(result.value).toBe(riletto)
        expect(result.value.rentriSyncStatus.getStatus()).toBe('PERMANENTLY_FAILED')
        expect(result.value.rentriSyncStatus.getLastErrorCode()).toBe(CODICE_CERTIFICATO_MANCANTE)
      })

      it('rilettura che fallisce: ripiega sul FIR in memoria, con un warn', async () => {
        const fir = preparaEmissione()
        trasmissioneRentri.eseguiSeAutomatica.mockImplementation(async () => {
          jest.spyOn(repository, 'findById').mockRejectedValue(new Error('db giu'))
          return { avviata: false, motivo: 'CERTIFICATO_MANCANTE', esitoRegistrato: true }
        })

        const result = await useCase.execute(
          new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
        )

        expect(result.isSuccess).toBe(true)
        expect(result.value.id).toBe(fir.id)
        expect(result.value.stato).toBe(FIRStato.EMESSO)
        expect(logger.warn).toHaveBeenCalled()
      })

      it('rilettura dopo esitoRegistrato fallita → warn con la causa', async () => {
        const fir = preparaEmissione()
        trasmissioneRentri.eseguiSeAutomatica.mockImplementation(async () => {
          jest.spyOn(repository, 'findById').mockRejectedValue(new Error('db giu'))
          return { avviata: false, motivo: 'CERTIFICATO_MANCANTE', esitoRegistrato: true }
        })

        await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))

        expect(JSON.stringify(logger.warn.mock.calls)).toContain('db giu')
      })
    })

    it("NON chiama l'orchestrazione RENTRI se l'emissione fallisce (FIR non trovato)", async () => {
      const command = new EmettiFIRCommand('non-existent-id', 'user-123', 'Test')

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
    })

    it("un fallimento imprevisto dell'orchestrazione RENTRI non invalida un'emissione già valida", async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      trasmissioneRentri.eseguiSeAutomatica.mockRejectedValue(new Error('boom'))
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
      const result = await useCase.execute(command)

      expect(result.isSuccess).toBe(true)
      expect(result.value.stato).toBe(FIRStato.EMESSO)
      expect(logger.error).toHaveBeenCalled()
    })

    it('should generate sequential numero progressivo', async () => {
      const fir1 = createBozzaFIR()
      const fir2 = createBozzaFIR()
      repository.addFIR(fir1)
      repository.addFIR(fir2)

      const command1 = new EmettiFIRCommand(fir1.id, 'user-1', 'User 1')
      const command2 = new EmettiFIRCommand(fir2.id, 'user-2', 'User 2')

      const result1 = await useCase.execute(command1)
      const result2 = await useCase.execute(command2)

      expect(result1.value.numeroProgressivo).toContain('000001')
      expect(result2.value.numeroProgressivo).toContain('000002')
    })

    it('should persist FIR with firma produttore (firma crittografica reale)', async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')

      await useCase.execute(command)

      const saved = await repository.findById(fir.id)
      expect(saved?.firme.produttore).toBeDefined()
      expect(saved?.firme.produttore?.firmatario).toBe('Mario Rossi')
      expect(saved?.firme.produttore?.timestamp).toBeInstanceOf(Date)
      // La firma non è più una costante: certificato porta il valore reale
      // della firma ECDSA prodotta dal provider.
      expect(saved?.firme.produttore?.certificato).not.toBe('FIRMA-NON-QUALIFICATA')
      expect(saved?.firme.produttore?.documentHash).toBeTruthy()
      expect(saved?.firme.produttore?.publicKey).toContain('BEGIN PUBLIC KEY')
    })

    it('should fail if FIR not found', async () => {
      const command = new EmettiFIRCommand('non-existent-id', 'user-123', 'Test')

      const result = await useCase.execute(command)

      expect(result.isFailure).toBe(true)
      expect(result.error).toContain('FIR not found')
      expect(result.code).toBe('FIR_NON_TROVATO')
    })

    it('should emit domain event on success', async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Test')

      const result = await useCase.execute(command)

      expect(result.value.domainEvents.length).toBe(1)
      expect(result.value.domainEvents[0].eventName).toBe('fir.emesso')
    })

    it('due FIR sullo stesso tenant generano progressivi distinti e crescenti', async () => {
      const fir1 = createBozzaFIR()
      const fir2 = createBozzaFIR()
      repository.addFIR(fir1)
      repository.addFIR(fir2)

      const spy = jest.spyOn(repository, 'emettiConNumerazione')

      const cmd1 = new EmettiFIRCommand(fir1.id, 'u1', 'A')
      const cmd2 = new EmettiFIRCommand(fir2.id, 'u2', 'B')

      const r1 = await useCase.execute(cmd1)
      const r2 = await useCase.execute(cmd2)

      expect(r1.isSuccess).toBe(true)
      expect(r2.isSuccess).toBe(true)

      expect(r1.value.numeroProgressivo).toContain('000001')
      expect(r2.value.numeroProgressivo).toContain('000002')

      const calls = spy.mock.calls
      expect(calls.length).toBe(2)
      expect(calls[0][0].tenantId).toBe(TENANT_ID)
      expect(calls[0][0].tenantId).not.toBe(PRODUTTORE_ID)
      expect(calls[0][1]).toBe(annoSolareItaliano(new Date()))
      expect(calls[1][0].tenantId).toBe(TENANT_ID)
    })

    describe('anno di emissione', () => {
      afterEach(() => {
        jest.useRealTimers()
        jest.restoreAllMocks()
      })

      it("usa l'anno italiano dell'istante di emissione", async () => {
        // 23:30 UTC del 31/12/2026 = 00:30 del 1/1/2027 in Italia
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
        jest.setSystemTime(new Date('2026-12-31T23:30:00Z'))
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        const spy = jest.spyOn(repository, 'emettiConNumerazione')

        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))

        expect(r.isSuccess).toBe(true)
        expect(spy).toHaveBeenCalledTimes(1)
        expect(spy.mock.calls[0][1]).toBe(2027)
        expect(r.value.numeroProgressivo).toMatch(/^FIR-2027-/)
      })

      it('un FIR non più in bozza nel database si rilancia: 409 dal filtro, non Result.fail, e non avvia RENTRI', async () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        jest
          .spyOn(repository, 'emettiConNumerazione')
          .mockRejectedValue(new FirNonPiuInBozzaError(fir.id))
        const saveSpy = jest.spyOn(repository, 'save')

        await expect(
          useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))
        ).rejects.toBeInstanceOf(FirNonPiuInBozzaError)

        expect(saveSpy).not.toHaveBeenCalled()
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })

      it('una corsa persa (versione o annullamento) si rilancia: 409 dal filtro, non Result.fail', async () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        const spy = jest.spyOn(repository, 'emettiConNumerazione')

        const modificato = new FirModificatoNelFrattempoError(fir.id)
        spy.mockRejectedValueOnce(modificato)
        await expect(
          useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))
        ).rejects.toBe(modificato)

        const annullato = new FirAnnullatoNelFrattempoError(fir.id)
        spy.mockRejectedValueOnce(annullato)
        await expect(
          useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))
        ).rejects.toBe(annullato)
        const nonModificabile = new FirNonModificabileError('NON_BOZZA')
        spy.mockRejectedValueOnce(nonModificabile)
        await expect(
          useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))
        ).rejects.toBe(nonModificabile)
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })

      it('un errore non di dominio si rilancia', async () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        jest.spyOn(repository, 'emettiConNumerazione').mockRejectedValue(new Error('db giù'))

        await expect(
          useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Test'))
        ).rejects.toThrow('db giù')
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })
    })

    it('should include numero progressivo in current year', async () => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger
      )

      const command = new EmettiFIRCommand(fir.id, 'user-123', 'Test')

      const result = await useCase.execute(command)
      const currentYear = new Date().getFullYear()

      expect(result.value.numeroProgressivo).toContain(`FIR-${currentYear}-`)
    })

    it(
      'produce una firma crittografica verificabile e stabile: firmata in BOZZA ' +
        '(firNumber assente dal documento), resta valida dopo l’assegnazione del firNumber',
      async () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        cryptoRepository = new FakeCryptoFIRRepository(fir.id)
        useCase = new EmettiFIRUseCase(
          repository,
          cryptoRepository,
          signatureService,
          trasmissioneRentri as any,
          logger
        )

        const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
        const result = await useCase.execute(command)
        expect(result.isSuccess).toBe(true)

        // Simula il "reload": rilegge il FIR dal repository lifecycle.
        const reloaded = await repository.findById(fir.id)
        const firma = reloaded!.firme.produttore!

        // Verifica crittografica diretta con i dati persistiti (documentHash,
        // signatureValue, publicKey) — prova che è una firma reale, non un
        // segnaposto.
        const validBeforeAssignment = await signatureService.verify(
          firma.documentHash!,
          firma.certificato,
          firma.publicKey!
        )
        expect(validBeforeAssignment).toBe(true)

        // Ora simula l'assegnazione del firNumber sulla riga fisica (avvenuta
        // nello stesso use-case, con numeroProgressivo generato).
        cryptoRepository.firNumber = reloaded!.numeroProgressivo

        // Ricalcola il documento canonico DOPO l'assegnazione: deve restare
        // identico (firNumber è escluso di proposito da toSignableDocument),
        // quindi l'hash non cambia e la firma resta verificabile.
        const cryptoFirAfterEmission = await cryptoRepository.findById(fir.id)
        const documentAfterEmission = cryptoFirAfterEmission!.toSignableDocument()
        const hashAfterEmission = signatureService.hashDocument(documentAfterEmission)

        expect(hashAfterEmission).toBe(firma.documentHash)

        const validAfterAssignment = await signatureService.verify(
          firma.documentHash!,
          firma.certificato,
          firma.publicKey!
        )
        expect(validAfterAssignment).toBe(true)
      }
    )

    it(
      'fail-closed: se il provider di firma non è configurato (produzione senza ' +
        'SIGNATURE_PROVIDER) la transizione NON avviene e il FIR resta BOZZA',
      async () => {
        const fir = createBozzaFIR()
        repository.addFIR(fir)
        cryptoRepository = new FakeCryptoFIRRepository(fir.id)
        // Nessun provider iniettato + NODE_ENV=production: createSignature deve
        // rifiutarsi di ripiegare in silenzio su sandbox (Task 1).
        const unconfiguredSignatureService = new DigitalSignatureService(buildMockLogger())
        useCase = new EmettiFIRUseCase(
          repository,
          cryptoRepository,
          unconfiguredSignatureService,
          trasmissioneRentri as any,
          logger
        )

        const originalEnv = process.env.NODE_ENV
        process.env.NODE_ENV = 'production'
        try {
          const command = new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi')
          const result = await useCase.execute(command)

          expect(result.isFailure).toBe(true)
          expect(result.error).toContain('Firma produttore non riuscita')
          expect(result.code).toBe('FIRMA_NON_RIUSCITA')

          // Il FIR NON è stato mutato: resta BOZZA, senza numero né firma.
          const stillBozza = await repository.findById(fir.id)
          expect(stillBozza?.stato).toBe(FIRStato.BOZZA)
          expect(stillBozza?.numeroProgressivo).toBeNull()
          expect(stillBozza?.firme.produttore).toBeUndefined()
        } finally {
          process.env.NODE_ENV = originalEnv
        }
      }
    )
  })

  describe('numero vidimato dalla scorta RENTRI', () => {
    const preparaConSorgente = (sorgente: {
      perEmissione: jest.Mock
      continuitaCambiata?: jest.Mock
    }) => {
      const fir = createBozzaFIR()
      repository.addFIR(fir)
      cryptoRepository = new FakeCryptoFIRRepository(fir.id)
      useCase = new EmettiFIRUseCase(
        repository,
        cryptoRepository,
        signatureService,
        trasmissioneRentri as any,
        logger,
        sorgente as any
      )
      return fir
    }

    it('FIR soggetto a RENTRI: la richiesta di consumo viaggia nella transaction di emissione', async () => {
      const sorgente = {
        perEmissione: jest.fn().mockResolvedValue({ numIscrSito: 'SITO-1', codiceBlocco: 'BLK' }),
      }
      const fir = preparaConSorgente(sorgente)
      const spy = jest.spyOn(repository, 'emettiConNumerazione')

      const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))

      expect(r.isSuccess).toBe(true)
      expect(sorgente.perEmissione).toHaveBeenCalledWith(fir, TENANT_ID)
      expect(spy.mock.calls[0][3]).toEqual({
        numeroVidimato: { numIscrSito: 'SITO-1', codiceBlocco: 'BLK' },
      })
    })

    it('MANUALE: la richiesta porta obbligatorio=false fino alla transaction (scorta vuota non blocca)', async () => {
      const sorgente = {
        perEmissione: jest.fn().mockResolvedValue({ numIscrSito: 'SITO-1', obbligatorio: false }),
      }
      const fir = preparaConSorgente(sorgente)
      const spy = jest.spyOn(repository, 'emettiConNumerazione')

      const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))

      expect(r.isSuccess).toBe(true)
      expect(spy.mock.calls[0][3]).toEqual({
        numeroVidimato: { numIscrSito: 'SITO-1', obbligatorio: false },
      })
    })

    describe('continuita (K6)', () => {
      const richiestaContinuita = {
        numIscrSito: 'SITO-1',
        obbligatorio: true,
        continuitaPeriodoId: 'periodo-1',
      }

      it('il periodo viaggia nella richiesta verso la transaction (nessun campo perso)', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue(richiestaContinuita),
        })
        const spy = jest.spyOn(repository, 'emettiConNumerazione')
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isSuccess).toBe(true)
        expect(spy.mock.calls[0][3]).toEqual({ numeroVidimato: richiestaContinuita })
      })

      it('scorta vuota in continuita: 400 SCORTA_RENTRI_VUOTA col messaggio di continuita (cosa fare), FIR in bozza', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue(richiestaContinuita),
        })
        jest.spyOn(repository, 'emettiConNumerazione').mockRejectedValue(scortaRentriVuota())
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isFailure).toBe(true)
        expect(r.code).toBe('SCORTA_RENTRI_VUOTA')
        expect(r.error).toMatch(/nessun numero vidimato disponibile/i)
        expect(r.error).toMatch(/l'ente non può vidimarne/i)
        expect(r.error).toMatch(/procedura dell'ente per l'indisponibilità/i)
        expect(r.error).not.toContain('vidima un lotto')
        expect((await repository.findById(fir.id))?.stato).toBe(FIRStato.BOZZA)
      })

      it('I1: la decisione dell emissione viaggia a TrasmettiFIR (inContinuita true / false), niente seconda lettura', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue(richiestaContinuita),
        })
        await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(trasmissioneRentri.eseguiSeAutomatica).toHaveBeenCalledWith(
          expect.objectContaining({ inContinuita: true })
        )
        trasmissioneRentri.eseguiSeAutomatica.mockClear()
        const fir2 = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue({ numIscrSito: 'SITO-1' }),
        })
        await useCase.execute(new EmettiFIRCommand(fir2.id, 'user-123', 'Mario Rossi'))
        expect(trasmissioneRentri.eseguiSeAutomatica).toHaveBeenCalledWith(
          expect.objectContaining({ inContinuita: false })
        )
      })

      it('I1: periodo chiuso durante l emissione: invalida la cache e riprova UNA volta, poi emette digitale senza periodo', async () => {
        const perEmissione = jest
          .fn()
          .mockResolvedValueOnce(richiestaContinuita)
          .mockResolvedValueOnce({ numIscrSito: 'SITO-1' })
        const continuitaCambiata = jest.fn()
        const fir = preparaConSorgente({ perEmissione, continuitaCambiata })
        jest
          .spyOn(repository, 'emettiConNumerazione')
          .mockRejectedValueOnce(new ContinuitaCambiataError())
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isSuccess).toBe(true)
        expect(continuitaCambiata).toHaveBeenCalledWith(TENANT_ID)
        expect(perEmissione).toHaveBeenCalledTimes(2)
        expect(trasmissioneRentri.eseguiSeAutomatica).toHaveBeenCalledWith(
          expect.objectContaining({ inContinuita: false })
        )
      })

      it('I1: se anche il secondo tentativo trova la continuita cambiata: fail CONTINUITA_CAMBIATA, FIR in bozza', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue(richiestaContinuita),
          continuitaCambiata: jest.fn(),
        })
        jest
          .spyOn(repository, 'emettiConNumerazione')
          .mockRejectedValue(new ContinuitaCambiataError())
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isFailure).toBe(true)
        expect(r.code).toBe('CONTINUITA_CAMBIATA')
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })

      it('I3/n2: numero vidimato non ottenibile in continuita (nessuna sede): 400 RENTRI_SEDE_PRINCIPALE_MANCANTE col messaggio, FIR in bozza', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest
            .fn()
            .mockRejectedValue(
              new NumeroVidimatoNonOttenibileInContinuitaError('Manca la sede principale.')
            ),
        })
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isFailure).toBe(true)
        expect(r.code).toBe('RENTRI_SEDE_PRINCIPALE_MANCANTE')
        expect(r.error).toBe('Manca la sede principale.')
        expect((await repository.findById(fir.id))?.stato).toBe(FIRStato.BOZZA)
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })

      it('sede principale non attiva: errore col messaggio, FIR in bozza, niente trasmissione', async () => {
        const errore = new SedePrincipaleNonAttivaError(null)
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockRejectedValue(errore),
        })
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.isFailure).toBe(true)
        expect(r.code).toBe('RENTRI_SEDE_PRINCIPALE_NON_ATTIVA')
        expect(r.error).toBe(errore.message)
        expect((await repository.findById(fir.id))?.stato).toBe(FIRStato.BOZZA)
        expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
      })

      it('fuori dalla continuita il messaggio di scorta vuota resta quello di prima', async () => {
        const fir = preparaConSorgente({
          perEmissione: jest.fn().mockResolvedValue({ numIscrSito: 'SITO-1' }),
        })
        jest.spyOn(repository, 'emettiConNumerazione').mockRejectedValue(scortaRentriVuota())
        const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
        expect(r.error).toContain('vidima un lotto')
      })
    })

    it('FIR non soggetto a RENTRI: nessuna opzione, emissione come prima', async () => {
      const sorgente = { perEmissione: jest.fn().mockResolvedValue(null) }
      const fir = preparaConSorgente(sorgente)
      const spy = jest.spyOn(repository, 'emettiConNumerazione')

      const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))

      expect(r.isSuccess).toBe(true)
      expect(spy.mock.calls[0][3]).toBeUndefined()
    })

    it('scorta vuota: Result.fail con codice SCORTA_RENTRI_VUOTA, FIR in bozza, RENTRI non avviato', async () => {
      const sorgente = { perEmissione: jest.fn().mockResolvedValue({ numIscrSito: 'SITO-1' }) }
      const fir = preparaConSorgente(sorgente)
      jest.spyOn(repository, 'emettiConNumerazione').mockRejectedValue(scortaRentriVuota())

      const r = await useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))

      expect(r.isFailure).toBe(true)
      expect(r.code).toBe('SCORTA_RENTRI_VUOTA')
      expect(r.error).toContain('vidima un lotto')
      expect((await repository.findById(fir.id))?.stato).toBe(FIRStato.BOZZA)
      expect(trasmissioneRentri.eseguiSeAutomatica).not.toHaveBeenCalled()
    })

    it('la configurazione RENTRI illeggibile non fa inventare nulla: l errore si propaga, il FIR resta in bozza', async () => {
      const sorgente = { perEmissione: jest.fn().mockRejectedValue(new Error('db giu')) }
      const fir = preparaConSorgente(sorgente)

      await expect(
        useCase.execute(new EmettiFIRCommand(fir.id, 'user-123', 'Mario Rossi'))
      ).rejects.toThrow('db giu')
      expect((await repository.findById(fir.id))?.stato).toBe(FIRStato.BOZZA)
    })
  })
})
