import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { RENTRISyncService, legameVistoDa } from './rentri-sync.service'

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
