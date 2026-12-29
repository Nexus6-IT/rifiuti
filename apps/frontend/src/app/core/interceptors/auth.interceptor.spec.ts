import { TestBed } from '@angular/core/testing'
import {
  HttpClient,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http'
import { fakeAsync, tick } from '@angular/core/testing'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { Router } from '@angular/router'
import { authInterceptor } from './auth.interceptor'
import { tenantInterceptor } from './tenant.interceptor'
import { RICARICA_PAGINA } from '../services/ricarica-pagina'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'
import { environment } from '../../../environments/environment'

/**
 * Refresh del token rifiutato perché l'azienda scelta con lo switch non è più accessibile:
 * niente richiesta ripetuta, niente ricarica in loop, si torna al login senza selezione.
 */
describe('authInterceptor — refresh rifiutato per azienda non accessibile', () => {
  let http: HttpClient
  let backend: HttpTestingController
  let contesto: AdminTenantContextService
  let ricarica: jasmine.Spy
  let router: { url: string; navigate: jasmine.Spy }

  const urlRegistro = `${environment.apiUrl}/registro`
  const urlRefresh = `${environment.apiUrl}/auth/refresh`

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('accessToken', 'token-scaduto')
    localStorage.setItem('refreshToken', 'refresh-dello-switch')
    ricarica = jasmine.createSpy('ricarica')
    router = { url: '/registro', navigate: jasmine.createSpy('navigate') }
    TestBed.configureTestingModule({
      providers: [
        // stesso ordine di app.config.ts
        provideHttpClient(withInterceptors([authInterceptor, tenantInterceptor])),
        provideHttpClientTesting(),
        { provide: RICARICA_PAGINA, useValue: ricarica },
        { provide: Router, useValue: router },
      ],
    })
    http = TestBed.inject(HttpClient)
    backend = TestBed.inject(HttpTestingController)
    contesto = TestBed.inject(AdminTenantContextService)
  })

  afterEach(() => {
    // Il profilo dell'avvio: col token scaduto parte dopo lo stesso rinnovo della richiesta.
    backend.match(`${environment.apiUrl}/auth/profile`)
    backend.verify()
    localStorage.clear()
  })

  it('non ripete la richiesta, svuota sessione e selezione e torna al login', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: unknown
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })

    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend.expectOne(urlRefresh).flush(
      {
        statusCode: 403,
        error: 'AZIENDA_SELEZIONATA_NON_ACCESSIBILE',
        message: "L'azienda selezionata non è più accessibile: selezionane un'altra.",
      },
      { status: 403, statusText: 'Forbidden' }
    )

    // backend.verify(): nessun secondo POST /registro (la richiesta non viene ripetuta)
    expect(errore).toBeTruthy()
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(localStorage.getItem('refreshToken')).toBeNull()
    expect(contesto.selectedTenantId()).toBeNull()
    expect(router.navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/registro' },
    })
    // il login è la ripartenza: nessuna ricarica che si sovrapponga alla navigazione
    expect(ricarica).not.toHaveBeenCalled()
  })

  it('sessione rifiutata mentre la pagina si sta aprendo: il ritorno e quella, non la precedente', () => {
    Object.assign(router, {
      url: '/',
      getCurrentNavigation: () => ({ extractedUrl: { toString: () => '/fir/7' } }),
    })
    http.get(urlRegistro).subscribe({ error: () => undefined })
    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend.expectOne(urlRefresh).flush(null, { status: 401, statusText: 'Unauthorized' })
    expect(router.navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/fir/7' },
    })
  })

  it('refresh con verifica non disponibile (503): sessione e selezione restano, si riprova', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: any
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })

    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend.expectOne(urlRefresh).flush(
      {
        statusCode: 503,
        error: 'VERIFICA_AZIENDA_NON_DISPONIBILE',
        message: "Verifica dell'azienda selezionata non disponibile, riprova.",
      },
      { status: 503, statusText: 'Service Unavailable' }
    )

    expect(errore?.status).toBe(503)
    expect(localStorage.getItem('refreshToken')).toBe('refresh-dello-switch')
    expect(contesto.selectedTenantId()).toBe('tenant-cliente')
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('refresh respinto dal limite di frequenza (429): nessun logout, sessione e selezione restano', () => {
    contesto.set('tenant-cliente', 'Cliente Srl')
    let errore: any
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })

    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend
      .expectOne(urlRefresh)
      .flush({ message: 'Too Many Requests' }, { status: 429, statusText: 'Too Many Requests' })

    expect(errore?.status).toBe(429)
    expect(localStorage.getItem('refreshToken')).toBe('refresh-dello-switch')
    expect(contesto.selectedTenantId()).toBe('tenant-cliente')
    expect(router.navigate).not.toHaveBeenCalled()
  })

  // Un 404 del rinnovo non e' un «non trovato» della richiesta: chi l'ha fatta riceve un 503.
  for (const [status, atteso] of [
    [0, 0],
    [404, 503],
    [409, 503],
    [429, 429],
    [500, 500],
    [502, 502],
    [504, 504],
  ]) {
    it(`rinnovo non riuscito con ${status} (rete assente, deploy in corso): la sessione resta`, () => {
      contesto.set('tenant-cliente', 'Cliente Srl')
      let errore: any
      http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })
      backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
      const rinnovo = backend.expectOne(urlRefresh)
      if (status === 0) rinnovo.error(new ProgressEvent('error'))
      else rinnovo.flush('giu', { status, statusText: 'KO' })

      expect(errore).toBeInstanceOf(HttpErrorResponse)
      expect(errore?.status).toBe(atteso)
      expect(localStorage.getItem('refreshToken')).toBe('refresh-dello-switch')
      expect(contesto.selectedTenantId()).toBe('tenant-cliente')
      expect(router.navigate).not.toHaveBeenCalled()

      // Tornato il server, la richiesta dopo rinnova e va a buon fine.
      http.post(urlRegistro, {}).subscribe()
      backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
      backend.expectOne(urlRefresh).flush({ accessToken: 'token-nuovo' })
      expect(backend.expectOne(urlRegistro).request.headers.get('Authorization')).toBe(
        'Bearer token-nuovo'
      )
    })
  }

  it('rinnovo senza risposta: dopo 15 secondi il chiamante riceve un 503 e la sessione resta', fakeAsync(() => {
    let errore: any
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })
    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    expect(backend.expectOne(urlRefresh).cancelled).toBeFalse()
    tick(15_000)
    expect(errore).toBeInstanceOf(HttpErrorResponse)
    expect(errore?.status).toBe(503)
    expect(localStorage.getItem('refreshToken')).toBe('refresh-dello-switch')
    expect(router.navigate).not.toHaveBeenCalled()
  }))

  for (const pagina of ['/verify/f1', '/auth/callback', '/legal/privacy', '/login']) {
    it(`sessione finita su ${pagina}, pubblica: si pulisce ma non si lascia la pagina`, () => {
      router.url = pagina
      http.get(urlRegistro).subscribe({ error: () => undefined })
      backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
      backend.expectOne(urlRefresh).flush(null, { status: 401, statusText: 'KO' })
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(router.navigate).not.toHaveBeenCalled()
    })
  }

  for (const status of [401, 403]) {
    it(`rinnovo rifiutato con ${status}: sessione finita`, () => {
      http.post(urlRegistro, {}).subscribe({ error: () => undefined })
      backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
      backend.expectOne(urlRefresh).flush(null, { status, statusText: 'KO' })
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(router.navigate).toHaveBeenCalled()
    })
  }

  for (const status of [400, 409, 500]) {
    it(`ritento dopo il rinnovo con ${status}: l'errore arriva al chiamante, niente logout`, () => {
      let errore: any
      http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })
      backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
      backend.expectOne(urlRefresh).flush({ accessToken: 'token-nuovo' })
      backend.expectOne(urlRegistro).flush({ message: 'no' }, { status, statusText: 'x' })
      expect(errore?.status).toBe(status)
      expect(localStorage.getItem('accessToken')).toBe('token-nuovo')
      expect(router.navigate).not.toHaveBeenCalled()
    })
  }

  it('ritento dopo il rinnovo ancora con 401: sessione finita, un solo rinnovo e login', () => {
    let errore: any
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })
    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend.expectOne(urlRefresh).flush({ accessToken: 'token-nuovo' })
    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    expect(errore?.status).toBe(401)
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(router.navigate).toHaveBeenCalledWith(['/login'], {
      queryParams: { returnUrl: '/registro' },
    })
  })

  it('rinnovo fallito: sessione finita e login, con il 401 di partenza al chiamante', () => {
    let errore: any
    http.post(urlRegistro, {}).subscribe({ error: e => (errore = e) })
    backend.expectOne(urlRegistro).flush(null, { status: 401, statusText: 'Unauthorized' })
    backend.expectOne(urlRefresh).flush(null, { status: 400, statusText: 'Bad Request' })
    expect(errore?.status).toBe(401)
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(router.navigate).toHaveBeenCalled()
  })
})

describe('authInterceptor — endpoint pubblico /verify', () => {
  let http: HttpClient
  let backend: HttpTestingController

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('accessToken', 'token')
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        { provide: Router, useValue: { url: '/', navigate: jasmine.createSpy('navigate') } },
      ],
    })
    http = TestBed.inject(HttpClient)
    backend = TestBed.inject(HttpTestingController)
  })

  afterEach(() => {
    backend.verify()
    localStorage.clear()
  })

  it('GET /fir/:id/verify va senza Authorization', () => {
    http.get(`${environment.apiUrl}/fir/abc/verify`).subscribe()
    expect(
      backend.expectOne(r => r.url.endsWith('/fir/abc/verify')).request.headers.has('Authorization')
    ).toBeFalse()
  })

  it('GET /fir/:id/verify-url resta autenticato', () => {
    http.get(`${environment.apiUrl}/fir/abc/verify-url`).subscribe()
    expect(
      backend.expectOne(r => r.url.endsWith('/verify-url')).request.headers.get('Authorization')
    ).toBe('Bearer token')
  })
})
