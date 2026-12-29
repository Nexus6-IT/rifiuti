import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { environment } from '../../../environments/environment'
import { testoErrore } from './giri.model'
import { GiriService } from './giri.service'

describe('GiriService', () => {
  let service: GiriService
  let http: HttpTestingController
  const base = `${environment.apiUrl}/giri`

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    service = TestBed.inject(GiriService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => http.verify())

  it('proponi, valuta e conferma mandano in POST la richiesta così com’è', () => {
    const proposta = { data: '2026-12-29', sbloccati: ['r1'], autistiEsclusi: ['u1'] }
    service.proponi(proposta).subscribe()
    const p = http.expectOne(`${base}/proposta`)
    expect(p.request.method).toBe('POST')
    expect(p.request.body).toEqual(proposta)

    const valuta = {
      data: '2026-12-29',
      giri: [{ automezzoId: 'm1', autistaId: null, ritiroIds: ['r2', 'r1'] }],
    }
    service.valuta(valuta).subscribe()
    const v = http.expectOne(`${base}/valuta`)
    expect(v.request.method).toBe('POST')
    expect(v.request.body).toEqual(valuta)

    const conferma = {
      data: '2026-12-29',
      giri: [{ automezzoId: 'm1', autistaId: 'u1', tappe: [{ ritiroId: 'r1', versione: 3 }] }],
      nonAssegnati: [{ ritiroId: 'r2', versione: 1 }],
    }
    let aggiornati = 0
    service.conferma(conferma).subscribe(r => (aggiornati = r.aggiornati))
    const c = http.expectOne(`${base}/conferma`)
    expect(c.request.method).toBe('POST')
    expect(c.request.body).toEqual(conferma)
    c.flush({ aggiornati: 2 })
    expect(aggiornati).toBe(2)
  })

  it('TRASPORTATORE_DIVERSO distingue il ritiro dall’autista', () => {
    expect(testoErrore({ codice: 'TRASPORTATORE_DIVERSO', ritiroId: 'r1' })).toContain('ritiro')
    expect(testoErrore({ codice: 'TRASPORTATORE_DIVERSO', autistaId: 'u1' })).toContain('autista')
  })
})
