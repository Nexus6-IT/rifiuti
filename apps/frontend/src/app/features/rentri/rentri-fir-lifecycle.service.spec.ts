import { TestBed } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { RentriFirLifecycleService } from './rentri-fir-lifecycle.service'

describe('RentriFirLifecycleService: reinvio confermato', () => {
  const conferma = { tentativo: 'ev-1', pressoEnte: 'a'.repeat(64) }
  let service: RentriFirLifecycleService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    service = TestBed.inject(RentriFirLifecycleService)
    http = TestBed.inject(HttpTestingController)
  })

  afterEach(() => http.verify())

  /** Il corpo come parte davvero: i campi `undefined` non viaggiano. */
  function corpo(percorso: string): unknown {
    const richiesta = http.expectOne(r => r.url.endsWith(percorso))
    richiesta.flush({})
    return JSON.parse(richiesta.request.serializeBody() as string)
  }

  it('annotazione: il primo invio ha solo il testo', () => {
    service.aggiungiAnnotazione('fir-1', 'nota').subscribe()
    expect(corpo('/fir-1/annotazione')).toEqual({ testo: 'nota' })
  })

  it('annotazione: il reinvio porta la conferma nel campo reinvioConfermato', () => {
    service.aggiungiAnnotazione('fir-1', 'nota', conferma).subscribe()
    expect(corpo('/fir-1/annotazione')).toEqual({ testo: 'nota', reinvioConfermato: conferma })
  })

  it('verifica della sosta tecnica: POST su sosta-tecnica/verifica', () => {
    service.verificaSostaTecnica('fir-1').subscribe()
    const richiesta = http.expectOne(r => r.url.endsWith('/fir-1/sosta-tecnica/verifica'))
    expect(richiesta.request.method).toBe('POST')
    expect(richiesta.request.body).toEqual({})
  })
})
