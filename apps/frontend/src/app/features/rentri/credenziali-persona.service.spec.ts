import { TestBed } from '@angular/core/testing'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { provideHttpClient } from '@angular/common/http'
import { CredenzialiPersonaService } from './credenziali-persona.service'

describe('CredenzialiPersonaService', () => {
  let servizio: CredenzialiPersonaService
  let http: HttpTestingController

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] })
    servizio = TestBed.inject(CredenzialiPersonaService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => http.verify())

  it('collega invia solo persona e codice: nessun campo per il PIN', () => {
    servizio.collega('u1', 'ABCDEFGHI').subscribe()
    const r = http.expectOne(req => req.url.endsWith('/rentri/credenziali-persona'))
    expect(r.request.method).toBe('POST')
    expect(r.request.body).toEqual({ utenteId: 'u1', credentialsId: 'ABCDEFGHI' })
    r.flush({})
  })

  it('sostituisci, revoca (con e senza motivo), verifica e mia usano le rotte giuste', () => {
    servizio.sostituisci('c1', 'ZYXWVUTSR').subscribe()
    let r = http.expectOne(x => x.url.endsWith('/c1/sostituisci'))
    expect(r.request.body).toEqual({ credentialsId: 'ZYXWVUTSR' })
    r.flush({})

    servizio.revoca('c1', 'telefono perso').subscribe()
    r = http.expectOne(x => x.url.endsWith('/c1/revoca'))
    expect(r.request.body).toEqual({ motivo: 'telefono perso' })
    r.flush({})

    servizio.revoca('c1').subscribe()
    r = http.expectOne(x => x.url.endsWith('/c1/revoca'))
    expect(r.request.body).toEqual({})
    r.flush({})

    servizio.verifica('c1').subscribe()
    r = http.expectOne(x => x.url.endsWith('/c1/verifica'))
    expect(r.request.method).toBe('POST')
    r.flush({})

    servizio.mia().subscribe()
    r = http.expectOne(x => x.url.endsWith('/credenziali-persona/mia'))
    expect(r.request.method).toBe('GET')
    r.flush({})
  })
})
