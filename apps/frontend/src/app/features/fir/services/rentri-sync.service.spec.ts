import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import {
  RENTRISyncService,
  legameVistoDa,
  eFirModificatoNelFrattempo,
  AVVISO_FIR_CAMBIATO,
} from './rentri-sync.service'

describe('RENTRISyncService.confermaLegame', () => {
  let service: RENTRISyncService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    service = TestBed.inject(RENTRISyncService)
    http = TestBed.inject(HttpTestingController)
  })

  afterEach(() => http.verify())

  it('manda nel corpo il numero proposto e la versione visti', () => {
    service.confermaLegame('fir-1', { numeroFirProposto: 'RENTRI-PROP-1', versione: 3 }).subscribe()

    const req = http.expectOne(r => r.url.endsWith('/fir/fir-1/conferma-legame'))
    expect(req.request.method).toBe('POST')
    expect(req.request.body).toEqual({ numeroFirProposto: 'RENTRI-PROP-1', versione: 3 })
    req.flush({ numeroFir: 'RENTRI-PROP-1' })
  })
})

describe('legameVistoDa', () => {
  it('restituisce numero e versione quando sono validi', () => {
    expect(legameVistoDa({ rentriNumeroFirProposto: 'N-1', versione: 0 })).toEqual({
      numeroFirProposto: 'N-1',
      versione: 0,
    })
  })

  it('tollera risposte malformate senza eccezioni', () => {
    for (const fir of [
      {},
      { rentriNumeroFirProposto: 'N-1' },
      { rentriNumeroFirProposto: 'N-1', versione: '3' },
      { rentriNumeroFirProposto: 'N-1', versione: 1.5 },
      { rentriNumeroFirProposto: 'N-1', versione: -1 },
      { rentriNumeroFirProposto: '', versione: 1 },
      { rentriNumeroFirProposto: 42, versione: 1 },
    ]) {
      expect(legameVistoDa(fir)).toBeNull()
    }
    expect(legameVistoDa(null as never)).toBeNull()
  })
})

describe('eFirModificatoNelFrattempo', () => {
  it('riconosce solo il 409 con codice FIR_MODIFICATO_NEL_FRATTEMPO', () => {
    expect(
      eFirModificatoNelFrattempo({ status: 409, error: { error: 'FIR_MODIFICATO_NEL_FRATTEMPO' } })
    ).toBe(true)
  })

  it('rifiuta altri stati, altri codici e valori malformati senza eccezioni', () => {
    expect(
      eFirModificatoNelFrattempo({ status: 400, error: { error: 'FIR_MODIFICATO_NEL_FRATTEMPO' } })
    ).toBe(false)
    expect(eFirModificatoNelFrattempo({ status: 409, error: { error: 'ALTRO' } })).toBe(false)
    expect(eFirModificatoNelFrattempo({ status: 409 })).toBe(false)
    expect(eFirModificatoNelFrattempo({ status: 409, error: null })).toBe(false)
    expect(eFirModificatoNelFrattempo(null)).toBe(false)
    expect(eFirModificatoNelFrattempo(undefined)).toBe(false)
    expect(eFirModificatoNelFrattempo('409')).toBe(false)
  })

  it('il testo dell avviso e un solo punto', () => {
    expect(AVVISO_FIR_CAMBIATO).toEqual({
      severity: 'warn',
      summary: 'FIR cambiato',
      detail:
        'Il FIR è cambiato mentre lo guardavi: ricarico i dati, controlla il numero e conferma di nuovo',
    })
  })
})
