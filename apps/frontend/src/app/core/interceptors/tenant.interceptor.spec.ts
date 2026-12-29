import { TestBed } from '@angular/core/testing'
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { èUrlBackend, tenantInterceptor } from './tenant.interceptor'
import { RICARICA_PAGINA } from '../services/ricarica-pagina'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'
import { environment } from '../../../environments/environment'
import { environment as environmentProd } from '../../../environments/environment.prod'

describe('tenantInterceptor', () => {
  let http: HttpClient
  let backend: HttpTestingController
  let contesto: AdminTenantContextService
  let ricarica: jasmine.Spy

  const url = `${environment.apiUrl}/registro`
  const rifiuto = {
    statusCode: 403,
    error: 'AZIENDA_SELEZIONATA_NON_ACCESSIBILE',
    message: "L'azienda selezionata non è più accessibile: selezionane un'altra.",
  }

  beforeEach(() => {
    localStorage.removeItem('wf_admin_tenant')
    ricarica = jasmine.createSpy('ricarica')
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([tenantInterceptor])),
        provideHttpClientTesting(),
        { provide: RICARICA_PAGINA, useValue: ricarica },
      ],
    })
    http = TestBed.inject(HttpClient)
    backend = TestBed.inject(HttpTestingController)
    contesto = TestBed.inject(AdminTenantContextService)
  })

  afterEach(() => {
    backend.verify()
    localStorage.removeItem('wf_admin_tenant')
  })

  it("aggiunge X-Tenant-ID con un'azienda selezionata", () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    http.get(url).subscribe()
    const req = backend.expectOne(url)
    expect(req.request.headers.get('X-Tenant-ID')).toBe('tenant-cliente')
    req.flush([])
  })

  it('parte anche verso un percorso relativo /api/v1 (build di sviluppo con apiUrl assoluto)', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    http.get('/api/v1/consultant/tenants').subscribe()
    const req = backend.expectOne('/api/v1/consultant/tenants')
    expect(req.request.headers.get('X-Tenant-ID')).toBe('tenant-cliente')
    req.flush([])
  })

  it('non parte verso un URL assoluto di un altra origine, nemmeno con /api/v1 nel percorso', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    const esterno = 'https://altro.example/api/v1/registro'
    http.get(esterno).subscribe()
    const req = backend.expectOne(esterno)
    expect(req.request.headers.has('X-Tenant-ID')).toBeFalse()
    req.flush([])
  })

  it('non parte verso un percorso che somiglia a /api/v1 senza esserlo', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    http.get('/api/v10/registro').subscribe()
    const req = backend.expectOne('/api/v10/registro')
    expect(req.request.headers.has('X-Tenant-ID')).toBeFalse()
    req.flush([])
  })

  it('senza azienda selezionata non aggiunge l header', () => {
    http.get('/api/v1/registro').subscribe()
    const req = backend.expectOne('/api/v1/registro')
    expect(req.request.headers.has('X-Tenant-ID')).toBeFalse()
    req.flush([])
  })

  it('su AZIENDA_SELEZIONATA_NON_ACCESSIBILE cancella la selezione e ricarica la pagina', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: unknown
    http.get(url).subscribe({ error: e => (errore = e) })

    backend.expectOne(url).flush(rifiuto, { status: 403, statusText: 'Forbidden' })

    expect(contesto.selectedTenantId()).toBeNull()
    expect(localStorage.getItem('wf_admin_tenant')).toBeNull()
    expect(ricarica).toHaveBeenCalledTimes(1)
    expect(errore).toBeTruthy() // l'errore prosegue verso il chiamante
  })

  it('anche con una risposta blob (download) cancella la selezione e ricarica', async () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: unknown
    const finito = new Promise<void>(fatto =>
      http.get(url, { responseType: 'blob' }).subscribe({
        error: e => {
          errore = e
          fatto()
        },
      })
    )

    backend
      .expectOne(url)
      .flush(new Blob([JSON.stringify(rifiuto)]), { status: 403, statusText: 'Forbidden' })
    await finito

    expect(contesto.selectedTenantId()).toBeNull()
    expect(ricarica).toHaveBeenCalledTimes(1)
    // il chiamante riceve l'errore originale, con il corpo Blob ancora leggibile
    expect((errore as { error: unknown }).error).toEqual(jasmine.any(Blob))
  })

  it('un 403 blob con un altro codice non tocca la selezione', async () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    const finito = new Promise<void>(fatto =>
      http.get(url, { responseType: 'blob' }).subscribe({ error: () => fatto() })
    )

    backend.expectOne(url).flush(new Blob([JSON.stringify({ error: 'ALTRO' })]), {
      status: 403,
      statusText: 'Forbidden',
    })
    await finito

    expect(contesto.selectedTenantId()).toBe('tenant-cliente')
    expect(ricarica).not.toHaveBeenCalled()
  })

  it('più richieste respinte insieme ricaricano una volta sola', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    http.get(url).subscribe({ error: () => undefined })
    http.get(url).subscribe({ error: () => undefined })

    for (const req of backend.match(url)) {
      req.flush(rifiuto, { status: 403, statusText: 'Forbidden' })
    }

    expect(ricarica).toHaveBeenCalledTimes(1)
  })

  it('un altro 403 (ruolo insufficiente) non tocca la selezione', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    http.get(url).subscribe({ error: () => undefined })

    backend
      .expectOne(url)
      .flush(
        { statusCode: 403, error: 'REGISTRO_RISERVATO_OPERATORI', message: 'Solo…' },
        { status: 403, statusText: 'Forbidden' }
      )

    expect(contesto.selectedTenantId()).toBe('tenant-cliente')
    expect(ricarica).not.toHaveBeenCalled()
  })

  it('503 VERIFICA_AZIENDA_NON_DISPONIBILE (errore del database): selezione conservata, nessuna ricarica', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: unknown
    http.get(url).subscribe({ error: e => (errore = e) })

    backend.expectOne(url).flush(
      {
        statusCode: 503,
        error: 'VERIFICA_AZIENDA_NON_DISPONIBILE',
        message: "Verifica dell'azienda selezionata non disponibile, riprova.",
      },
      { status: 503, statusText: 'Service Unavailable' }
    )

    expect(errore).toBeTruthy()
    expect(contesto.selectedTenantId()).toBe('tenant-cliente')
    expect(ricarica).not.toHaveBeenCalled()
  })
})

describe('èUrlBackend', () => {
  const sviluppo = 'http://localhost:3000/api/v1'
  const produzione = environmentProd.apiUrl

  it('in produzione (apiUrl relativo) riconosce i percorsi /api/v1 e scarta le altre origini', () => {
    expect(èUrlBackend('/api/v1/registro', produzione)).toBeTrue()
    expect(èUrlBackend('/api/v1', produzione)).toBeTrue()
    expect(èUrlBackend('/api/v1?x=1', produzione)).toBeTrue()
    expect(èUrlBackend('https://altro.example/api/v1/registro', produzione)).toBeFalse()
    expect(èUrlBackend('//altro.example/api/v1/registro', produzione)).toBeFalse()
    expect(èUrlBackend('/api/v10/registro', produzione)).toBeFalse()
    expect(èUrlBackend('/assets/logo.svg', produzione)).toBeFalse()
  })

  it('in sviluppo (apiUrl assoluto) riconosce apiUrl e il percorso relativo, non altre origini', () => {
    expect(èUrlBackend(`${sviluppo}/registro`, sviluppo)).toBeTrue()
    expect(èUrlBackend('/api/v1/registro', sviluppo)).toBeTrue()
    expect(èUrlBackend('http://localhost:3000/api/v1evil', sviluppo)).toBeFalse()
    expect(èUrlBackend('http://localhost:3001/api/v1/registro', sviluppo)).toBeFalse()
    expect(èUrlBackend('https://altro.example/api/v1/registro', sviluppo)).toBeFalse()
  })
})
