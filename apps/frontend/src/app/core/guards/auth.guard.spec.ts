import { Component } from '@angular/core'
import { TestBed, discardPeriodicTasks, fakeAsync, tick } from '@angular/core/testing'
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
  provideRouter,
} from '@angular/router'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { RouterTestingModule } from '@angular/router/testing'
import { Observable, isObservable } from 'rxjs'
import { environment } from '../../../environments/environment'
import { AuthService } from '../services/auth.service'
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http'
import { TestRequest, provideHttpClientTesting } from '@angular/common/http/testing'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'
import { authInterceptor } from '../interceptors/auth.interceptor'
import { loadingInterceptor } from '../interceptors/loading.interceptor'
import { moduloNonAttivoInterceptor } from '../interceptors/modulo-non-attivo.interceptor'
import { scritturaBloccataInterceptor } from '../interceptors/scrittura-bloccata.interceptor'
import { tenantInterceptor } from '../interceptors/tenant.interceptor'
import { troppeRichiesteInterceptor } from '../interceptors/troppe-richieste.interceptor'
import { MessageService } from 'primeng/api'
import { moduloGuard } from './modulo.guard'
import { authGuard } from './auth.guard'

describe('authGuard: aspetta il ruolo nell azienda attiva', () => {
  const urlAzienda = `${environment.apiUrl}/me/company`
  let http: HttpTestingController

  const token = (role: string): string =>
    `h.${btoa(JSON.stringify({ id: 'u', role, exp: Date.now() / 1000 + 3600 }))}.s`

  function avvia(role: string | null): boolean | UrlTree | Observable<boolean | UrlTree> {
    localStorage.clear()
    if (role) localStorage.setItem('accessToken', token(role))
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule, RouterTestingModule] })
    http = TestBed.inject(HttpTestingController)
    return TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/fir' } as RouterStateSnapshot)
    ) as boolean | UrlTree | Observable<boolean | UrlTree>
  }
  afterEach(() => localStorage.clear())

  it('la pagina si apre dopo la risposta, col ruolo dato dal cliente', () => {
    const esito = avvia('VIEWER')
    const auth = TestBed.inject(AuthService)
    const visti: unknown[] = []
    ;(esito as Observable<unknown>).subscribe(v => visti.push(v))
    expect(visti).toEqual([])
    expect(auth.currentUser()?.role).toBeUndefined()

    http
      .expectOne(urlAzienda)
      .flush({ id: 'c', ragioneSociale: 'C', partitaIva: '1', ruolo: 'OPERATOR' })
    expect(visti).toEqual([true])
    expect(auth.currentUser()?.role).toBe('OPERATOR')
    expect(auth.ruoloDiCasa()).toBe('VIEWER')
  })

  it('server che non risponde: dopo 5 secondi la pagina si apre senza azioni', fakeAsync(() => {
    const visti: unknown[] = []
    ;(avvia('ADMIN') as Observable<unknown>).subscribe(v => visti.push(v))
    tick(5000)
    expect(visti).toEqual([true])
    expect(TestBed.inject(AuthService).currentUser()?.role).toBeUndefined()
    discardPeriodicTasks() // La richiesta resta in volo: puo' ancora arrivare.
  }))

  it('SUPER_ADMIN: entra subito, senza richiesta', () => {
    expect(avvia('SUPER_ADMIN')).toBeTrue()
    http.expectNone(urlAzienda)
    expect(TestBed.inject(AuthService).currentUser()?.role).toBe('SUPER_ADMIN')
  })

  it('senza sessione porta al login con la pagina richiesta', () => {
    const esito = avvia(null)
    expect(isObservable(esito)).toBeFalse()
    expect(TestBed.inject(Router).serializeUrl(esito as UrlTree)).toBe('/login?returnUrl=%2Ffir')
  })
})

describe('authGuard: access token scaduto', () => {
  const api = environment.apiUrl
  let http: HttpTestingController
  let visti: unknown[]

  const token = (ore: number, altro: object = {}): string =>
    `h.${btoa(JSON.stringify({ id: 'u', role: 'ADMIN', exp: Date.now() / 1000 + ore * 3600, ...altro }))}.s`
  const indirizzo = (): string => TestBed.inject(Router).serializeUrl(visti[0] as UrlTree)
  const rinnovo = (): TestRequest => http.expectOne(`${api}/auth/refresh`)
  const nega = (r: TestRequest, status: number): void => {
    if (status) r.flush(null, { status, statusText: 'KO' })
    else r.error(new ProgressEvent('error'))
  }

  function apri(altro: object = {}, refresh = true): void {
    localStorage.setItem('accessToken', token(-1, altro))
    if (refresh) localStorage.setItem('refreshToken', 'rt')
    TestBed.configureTestingModule({
      imports: [RouterTestingModule],
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
      ],
    })
    http = TestBed.inject(HttpTestingController)
    visti = []
    const esito = TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/fir?stato=EMESSO' } as RouterStateSnapshot)
    ) as UrlTree | Observable<unknown>
    if (isObservable(esito)) esito.subscribe(v => visti.push(v))
    else visti.push(esito)
  }

  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it('un solo rinnovo, anche con le richieste dell avvio e della pagina; poi si apre', () => {
    apri()
    TestBed.inject(HttpClient).get(`${api}/altro`).subscribe()
    nega(http.expectOne(`${api}/altro`), 401)
    const r = rinnovo()
    expect(visti).toEqual([])

    const nuovo = token(1)
    r.flush({ accessToken: nuovo })
    const ritento = http.expectOne(`${api}/altro`)
    expect(ritento.request.headers.get('Authorization')).toBe(`Bearer ${nuovo}`)
    http.expectOne(`${api}/auth/profile`).flush({ id: 'u', email: '', role: 'ADMIN' })
    http
      .expectOne(`${api}/me/company`)
      .flush({ id: 'c', ragioneSociale: 'C', partitaIva: '1', ruolo: 'OPERATOR' })
    expect(visti).toEqual([true])
    expect(TestBed.inject(AuthService).currentUser()?.role).toBe('OPERATOR')
    http.expectNone(`${api}/auth/refresh`)
  })

  it('SUPER_ADMIN: rinnovato il token, i guard dopo conoscono gia il ruolo', () => {
    apri({ role: 'SUPER_ADMIN' })
    rinnovo().flush({ accessToken: token(1, { role: 'SUPER_ADMIN' }) })
    expect(visti).toEqual([true])
    expect(TestBed.inject(AuthService).currentUser()?.role).toBe('SUPER_ADMIN')
  })

  for (const status of [400, 401, 403]) {
    it(`rinnovo rifiutato con ${status}: login con la pagina richiesta, senza altri tentativi`, () => {
      localStorage.setItem('wf_admin_tenant', JSON.stringify({ id: 't', name: 'T' }))
      apri()
      nega(rinnovo(), status)
      expect(visti.length).toBe(1)
      expect(indirizzo()).toBe('/login?returnUrl=%2Ffir%3Fstato%3DEMESSO')
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(TestBed.inject(AdminTenantContextService).selectedTenantId()).toBeNull()
      http.expectNone(`${api}/auth/refresh`)
    })
  }

  for (const status of [0, 429, 502]) {
    it(`rinnovo non riuscito con ${status}: la pagina si apre e la sessione resta`, fakeAsync(() => {
      apri()
      nega(rinnovo(), status)
      tick(5000)
      expect(visti).toEqual([true])
      expect(localStorage.getItem('refreshToken')).toBe('rt')
      // L'utente e' noto dal token: il layout mostra l'avviso del ruolo non letto e riprova.
      expect(TestBed.inject(AuthService).ruoloIgnoto()).toBeTrue()
      discardPeriodicTasks()
    }))
  }

  it('server che non risponde al rinnovo: dopo 5 secondi la pagina si apre, il rinnovo prosegue', fakeAsync(() => {
    apri()
    const r = rinnovo()
    tick(4999)
    expect(visti).toEqual([])
    tick(1)
    expect(visti).toEqual([true])
    expect(r.cancelled).toBeFalse()
    expect(localStorage.getItem('refreshToken')).toBe('rt')
    discardPeriodicTasks()
  }))

  it('senza refresh token: subito al login, nessun rinnovo', () => {
    apri({}, false)
    expect(indirizzo()).toBe('/login?returnUrl=%2Ffir%3Fstato%3DEMESSO')
    http.expectNone(`${api}/auth/refresh`)
  })
})

describe('avvio con gli interceptor veri e il token valido', () => {
  const api = environment.apiUrl

  @Component({ standalone: true, template: 'pagina aperta' })
  class Pagina {}

  function prepara(ore: number): HttpTestingController {
    localStorage.clear()
    const corpo = { id: 'u', role: 'ADMIN', exp: Date.now() / 1000 + ore * 3600 }
    localStorage.setItem('accessToken', `h.${btoa(JSON.stringify(corpo))}.s`)
    localStorage.setItem('refreshToken', 'rt')
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: '',
            canActivate: [authGuard],
            children: [
              {
                path: 'fir',
                component: Pagina,
                canActivate: [moduloGuard],
                data: { modulo: 'fir' },
              },
            ],
          },
        ]),
        // Stesso elenco e ordine di app.config.ts.
        provideHttpClient(
          withInterceptors([
            scritturaBloccataInterceptor,
            loadingInterceptor,
            authInterceptor,
            tenantInterceptor,
            moduloNonAttivoInterceptor,
            troppeRichiesteInterceptor,
          ])
        ),
        provideHttpClientTesting(),
        MessageService,
      ],
    })
    return TestBed.inject(HttpTestingController)
  }
  afterEach(() => localStorage.clear())

  it('il profilo si chiede davvero, col token, e aggiorna l utente', fakeAsync(() => {
    const http = prepara(1)
    const auth = TestBed.inject(AuthService)
    tick()
    const profilo = http.expectOne(`${api}/auth/profile`)
    expect(profilo.request.headers.has('Authorization')).toBeTrue()
    profilo.flush({ id: 'u', email: '', firstName: 'Anna', role: 'ADMIN' })
    tick(1000)
    expect(auth.currentUser()?.firstName).toBe('Anna')
  }))

  for (const [nome, ore] of [
    ['valido', 1],
    ['scaduto', -1],
  ] as const) {
    it(`server muto e token ${nome}: dopo 10 secondi la pagina di un modulo si apre`, fakeAsync(() => {
      prepara(ore)
      void TestBed.inject(Router).navigateByUrl('/fir')
      tick(9_999)
      expect(TestBed.inject(Router).url).toBe('/')
      tick(1)
      expect(TestBed.inject(Router).url).toBe('/fir')
      expect(localStorage.getItem('refreshToken')).toBe('rt')
      discardPeriodicTasks()
    }))
  }
})
