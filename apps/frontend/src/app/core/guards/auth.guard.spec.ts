import { TestBed, discardPeriodicTasks, fakeAsync, tick } from '@angular/core/testing'
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree } from '@angular/router'
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { RouterTestingModule } from '@angular/router/testing'
import { Observable, isObservable } from 'rxjs'
import { environment } from '../../../environments/environment'
import { AuthService } from '../services/auth.service'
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
