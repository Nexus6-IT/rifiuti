import { TestBed, fakeAsync, tick } from '@angular/core/testing'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { environment } from '../../../environments/environment'
import { AdminTenantContextService } from './admin-tenant-context.service'
import { ActiveCompany, CompanyService } from './company.service'

describe('CompanyService', () => {
  const url = `${environment.apiUrl}/me/company`
  const azienda = (id: string, ruolo = 'OPERATOR'): ActiveCompany => ({
    id,
    ragioneSociale: id,
    partitaIva: '1',
    ruolo,
  })
  let servizio: CompanyService
  let contesto: AdminTenantContextService
  let http: HttpTestingController

  beforeEach(() => {
    localStorage.clear()
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] })
    servizio = TestBed.inject(CompanyService)
    contesto = TestBed.inject(AdminTenantContextService)
    http = TestBed.inject(HttpTestingController)
  })
  afterEach(() => {
    http.verify()
    localStorage.clear()
  })

  it('una sola richiesta per azienda, e nessun ruolo prima della risposta', () => {
    servizio.loadActiveCompany().subscribe()
    servizio.loadActiveCompany().subscribe()
    expect(servizio.ruolo()).toBeNull()
    http.expectOne(url).flush(azienda('a'))
    expect(servizio.ruolo()).toBe('OPERATOR')
    servizio.loadActiveCompany().subscribe()
  })

  it("cambiata l'azienda, la risposta della precedente non vale piu'", () => {
    contesto.set('a', 'A')
    servizio.loadActiveCompany().subscribe()
    http.expectOne(url).flush(azienda('a', 'ADMIN'))
    expect(servizio.ruolo()).toBe('ADMIN')

    contesto.set('b', 'B')
    expect(servizio.ruolo()).toBeNull()
    expect(servizio.activeCompany()).toBeNull()
    servizio.loadActiveCompany().subscribe()
    http.expectOne(url).flush(azienda('b', 'VIEWER'))
    expect(servizio.ruolo()).toBe('VIEWER')
  })

  it('una risposta arrivata dopo il cambio di sessione si scarta', () => {
    servizio.loadActiveCompany().subscribe()
    const vecchia = http.expectOne(url)
    servizio.azzera()
    vecchia.flush(azienda('a', 'ADMIN'))
    expect(servizio.ruolo()).toBeNull()
  })

  it('un errore del server si ritenta una volta e non resta in cache', fakeAsync(() => {
    const visti: unknown[] = []
    servizio.loadActiveCompany().subscribe(v => visti.push(v))
    http.expectOne(url).flush('x', { status: 503, statusText: 'x' })
    tick(1000)
    http.expectOne(url).flush('x', { status: 503, statusText: 'x' })
    expect(visti).toEqual([null])

    servizio.loadActiveCompany().subscribe()
    http.expectOne(url).flush(azienda('a'))
    expect(servizio.ruolo()).toBe('OPERATOR')
  }))

  it('un 403 non si ritenta', () => {
    servizio.loadActiveCompany().subscribe()
    http.expectOne(url).flush('x', { status: 403, statusText: 'x' })
    expect(servizio.ruolo()).toBeNull()
  })
})
