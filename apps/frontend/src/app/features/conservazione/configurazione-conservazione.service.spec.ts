import { provideHttpClient } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { ConfigurazioneConservazioneService } from './configurazione-conservazione.service'

describe('ConfigurazioneConservazioneService', () => {
  let servizio: ConfigurazioneConservazioneService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] })
    servizio = TestBed.inject(ConfigurazioneConservazioneService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => http.verify())

  it('leggi: GET /conservazione/configurazione', () => {
    servizio.leggi().subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/configurazione'))
    expect(r.request.method).toBe('GET')
    r.flush({})
  })

  it('salva: PUT con il corpo', () => {
    servizio
      .salva({ conservatore: 'fake', ambiente: 'TEST', idArchivio: 'A0', versione: 0 })
      .subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/configurazione'))
    expect(r.request.method).toBe('PUT')
    expect(r.request.body.versione).toBe(0)
    r.flush({})
  })

  it('verifica: POST /verifica', () => {
    servizio.verifica().subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/configurazione/verifica'))
    expect(r.request.method).toBe('POST')
    r.flush({})
  })

  it('impostaVersamentoAttivo: PATCH con attivo e versione', () => {
    servizio.impostaVersamentoAttivo(true, 3).subscribe()
    const r = http.expectOne(x => x.url.endsWith('/conservazione/configurazione/versamento-attivo'))
    expect(r.request.method).toBe('PATCH')
    expect(r.request.body).toEqual({ attivo: true, versione: 3 })
    r.flush({})
  })
})
