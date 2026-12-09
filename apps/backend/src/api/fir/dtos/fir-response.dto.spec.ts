/**
 * FIRResponseDto - TDD per l'esposizione dello stato RENTRI (R1 Task 3)
 *
 * Finché questi campi non compaiono nel DTO, il frontend non ha modo di
 * mostrare lo stato RENTRI nella lista dei formulari: la view-model del
 * dominio (FIR aggregate) esiste già, ma non attraversa il confine HTTP.
 */
import { FIRResponseDto } from './fir-response.dto'
import {
  FIR,
  FirmaDigitale,
  RentriOrigineLegame,
} from '../../../domain/fir/aggregates/fir.aggregate'
import { UnitaMisura } from '../../../domain/fir/value-objects/quantita'

const createValidFIRProps = () => ({
  produttoreId: 'tenant-producer-123',
  rifiuto: {
    cerCode: '13 02 05*',
    quantita: 120,
    unitaMisura: UnitaMisura.KG,
  },
  trasportatoreId: 'tenant-transporter-456',
  destinatarioId: 'tenant-destination-789',
})

const createMockFirma = (firmatario: string): FirmaDigitale => ({
  firmatario,
  timestamp: new Date(),
  certificato: 'mock-certificate-' + firmatario,
})

describe('FIRResponseDto.fromDomain — stato RENTRI', () => {
  it('espone lo stato PENDING e canSyncToRENTRI=false per un FIR in BOZZA', () => {
    const fir = FIR.create(createValidFIRProps())

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.rentriSyncStatus).toBe('PENDING')
    expect(dto.rentriNumeroFir).toBeNull()
    expect(dto.rentriNumeroFirProposto).toBeNull()
    expect(dto.rentriOrigineLegame).toBeNull()
    expect(dto.rentriLastSyncError).toBeNull()
    // BOZZA non è trasmissibile: la lista non deve proporre l'azione.
    expect(dto.canSyncToRENTRI).toBe(false)
  })

  it('espone canSyncToRENTRI=true per un FIR emesso non ancora legato', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000001', createMockFirma('Produttore SRL'))

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.rentriSyncStatus).toBe('PENDING')
    expect(dto.canSyncToRENTRI).toBe(true)
  })

  it('espone il numero ufficiale dopo la sincronizzazione riuscita', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000002', createMockFirma('Produttore SRL'))
    fir.avviaTentativoRentri(new Date())
    fir.markRENTRISynced('RENTRI-999')

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.rentriSyncStatus).toBe('SYNCED')
    expect(dto.rentriNumeroFir).toBe('RENTRI-999')
    expect(dto.rentriOrigineLegame).toBe(RentriOrigineLegame.TRASMESSO_DA_NOI)
    expect(dto.rentriNumeroFirProposto).toBeNull()
    // Già legato: non ritrasmissibile.
    expect(dto.canSyncToRENTRI).toBe(false)
  })

  it('distingue il legame proposto (modalità ibrida) dal numero ufficiale', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000003', createMockFirma('Produttore SRL'))
    fir.avviaTentativoRentri(new Date())
    fir.proporreLegameRENTRI('RENTRI-PROPOSTO-1')

    const dto = FIRResponseDto.fromDomain(fir)

    // Una proposta NON è un legame ufficiale: rentriNumeroFir resta null.
    expect(dto.rentriNumeroFir).toBeNull()
    expect(dto.rentriNumeroFirProposto).toBe('RENTRI-PROPOSTO-1')
  })

  it("espone l'ultimo errore e resta trasmissibile dopo un fallimento con tentativi residui", () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000004', createMockFirma('Produttore SRL'))
    fir.avviaTentativoRentri(new Date())
    fir.markRENTRISyncFailed('Timeout verso RENTRI')

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.rentriSyncStatus).toBe('FAILED')
    expect(dto.rentriLastSyncError).toBe('Timeout verso RENTRI')
    expect(dto.rentriSyncAttempts).toBe(1)
    expect(dto.canSyncToRENTRI).toBe(true)
  })
})

describe('FIRResponseDto.fromDomain — data di presa in carico effettiva', () => {
  it('dataPresaCaricoEffettiva è nulla senza la firma del trasportatore', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000005', createMockFirma('Produttore SRL'))
    // Come fa il repository: emesso, mai preso in carico, ma `transport_date` contiene il
    // ripiego `new Date()` del primo salvataggio.
    Object.assign(fir, { _dataPresaCarico: new Date('2026-01-08T10:00:00Z') })

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.dataPresaCaricoEffettiva).toBeNull()
    expect(dto.dataPresaCarico).toEqual(new Date('2026-01-08T10:00:00Z'))
  })

  it('dataPresaCaricoEffettiva è la data della presa in carico registrata in WasteFlow', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000006', createMockFirma('Produttore SRL'))
    fir.presaInCarico(new Date('2025-12-28T09:00:00Z'), createMockFirma('TRASPORTATORE'))

    expect(FIRResponseDto.fromDomain(fir).dataPresaCaricoEffettiva).toEqual(
      new Date('2025-12-28T09:00:00Z')
    )
  })
})

describe('FIRResponseDto.fromDomain — scostamentoPeso (F2-7)', () => {
  it("è null finché non c'è la quantità verificata a destino", () => {
    const fir = FIR.create(createValidFIRProps())

    expect(FIRResponseDto.fromDomain(fir).scostamentoPeso).toBeNull()
  })

  it('espone lo scostamento dopo la consegna, anche oltre soglia', () => {
    const fir = FIR.create(createValidFIRProps()) // 120 kg
    fir.emetti('FIR-2026-000001', createMockFirma('Produttore SRL'))
    fir.presaInCarico(new Date(), createMockFirma('Trasportatore SRL'))
    fir.confermaConsegna(150, createMockFirma('Destinatario SRL'))

    expect(FIRResponseDto.fromDomain(fir).scostamentoPeso).toEqual({
      differenza: 30,
      percentuale: 25,
      unita: 'kg',
      oltreSoglia: true,
    })
  })
})

describe('FIRResponseDto.fromDomain — campi per la modifica (D12)', () => {
  it('una bozza espone versione, provenienza, tipo tratta e modificabile=true', () => {
    const fir = FIR.create({
      ...createValidFIRProps(),
      provenienza: 'SPECIALE' as any,
      tipoTrattaPrincipale: 'TERRESTRE' as any,
    })
    fir.registraVersioneSalvata(4)

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.versione).toBe(4)
    expect(dto.provenienza).toBe('SPECIALE')
    expect(dto.tipoTrattaPrincipale).toBe('TERRESTRE')
    expect(dto.modificabile).toBe(true)
    expect(dto.motivoNonModificabile).toBeNull()
  })

  it('un FIR emesso non e modificabile e ne da il motivo', () => {
    const fir = FIR.create(createValidFIRProps())
    fir.emetti('FIR-2026-000001', createMockFirma('Produttore SRL'))

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.modificabile).toBe(false)
    expect(dto.motivoNonModificabile).toBe('NON_BOZZA')
  })

  it("un FIR annullato espone il motivo dell'annullamento, uno non annullato null", () => {
    const fir = FIR.create(createValidFIRProps())
    expect(FIRResponseDto.fromDomain(fir).motivoAnnullamento).toBeNull()

    fir.annulla('Rifiuto errato: ritiro cancellato dal cliente')

    const dto = FIRResponseDto.fromDomain(fir)
    expect(dto.stato).toBe('ANNULLATO')
    expect(dto.motivoAnnullamento).toBe('Rifiuto errato: ritiro cancellato dal cliente')
  })

  it('un motivo residuo su un FIR non annullato non esce dal mapper', () => {
    const fir = FIR.create(createValidFIRProps())
    Object.assign(fir, { _motivoAnnullamento: 'residuo' })
    expect(fir.stato).not.toBe('ANNULLATO')
    expect(FIRResponseDto.fromDomain(fir).motivoAnnullamento).toBeNull()
  })

  it('le tratte aggiuntive espongono trasportatoreId', () => {
    const fir = FIR.create({
      ...createValidFIRProps(),
      trasportatoriAggiuntivi: [
        { ordine: 2, tipoTratta: 'FERROVIARIA' as any, trasportatoreId: 't2', denominazione: 'X' },
      ],
    } as any)

    expect(FIRResponseDto.fromDomain(fir).trasportatoriAggiuntivi[0].trasportatoreId).toBe('t2')
  })
})

describe('FIRResponseDto.fromDomain — codice fiscale e sede delle parti (F2-10 D9.11)', () => {
  it('espone codiceFiscale e sedeId di ogni parte', () => {
    const fir = FIR.create({
      ...createValidFIRProps(),
      produttore: {
        ragioneSociale: 'Mario Rossi',
        partitaIva: '',
        codiceFiscale: 'RSSMRA80A01H501U',
        sedeId: '11111111-1111-4111-8111-111111111111',
      },
      destinatario: {
        ragioneSociale: 'Destinatario SRL',
        partitaIva: '12345678903',
        sedeId: '22222222-2222-4222-8222-222222222222',
      },
      trasportatore: {
        ragioneSociale: 'Trasporti SRL',
        partitaIva: '',
        codiceFiscale: 'BNCLRA85M41F205C',
      },
    })

    const dto = FIRResponseDto.fromDomain(fir)

    expect(dto.produttore).toMatchObject({
      codiceFiscale: 'RSSMRA80A01H501U',
      sedeId: '11111111-1111-4111-8111-111111111111',
    })
    expect(dto.destinatario).toMatchObject({
      partitaIva: '12345678903',
      sedeId: '22222222-2222-4222-8222-222222222222',
    })
    expect(dto.trasportatore).toMatchObject({ codiceFiscale: 'BNCLRA85M41F205C' })
    expect(dto.trasportatore?.sedeId).toBeUndefined()
  })
})

describe('FIRResponseDto.fromDomain — continuita e numero vidimato (K10)', () => {
  it('senza dati di continuita ne numero consumato: null', () => {
    const dto = FIRResponseDto.fromDomain(FIR.create(createValidFIRProps()))
    expect(dto.continuita).toBeNull()
    expect(dto.numeroVidimatoConsumato).toBeNull()
  })

  it('espone periodo e numero consumato riempiti dal repository', () => {
    const fir = FIR.create(createValidFIRProps())
    const dal = new Date('2026-12-09T08:30:00Z')
    Object.assign(fir, {
      _continuita: { periodoId: 'p-1', dal },
      _numeroVidimatoConsumato: 'MI-0001-000123',
    })
    const dto = FIRResponseDto.fromDomain(fir)
    expect(dto.continuita).toEqual({ periodoId: 'p-1', dal })
    expect(dto.numeroVidimatoConsumato).toBe('MI-0001-000123')
  })
})
