import { TestBed } from '@angular/core/testing'
import { Router, provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { MessageService } from 'primeng/api'
import { AuthService } from '../../core/services/auth.service'
import { AuthCallbackComponent } from './auth-callback.component'

describe('AuthCallbackComponent: nonce del login', () => {
  const NONCE = 'AbC_def-1234567890xyz'
  let completeSpidLogin: jasmine.Spy
  let navigate: jasmine.Spy
  let navigateByUrl: jasmine.Spy
  let messaggi: jasmine.Spy
  const urlOriginale = window.location.href

  function avvia(fragment: string): void {
    history.replaceState(null, '', `/auth/callback${fragment}`)
    completeSpidLogin = jasmine.createSpy('completeSpidLogin').and.returnValue(of({ user: {} }))
    TestBed.configureTestingModule({
      imports: [AuthCallbackComponent],
      providers: [
        provideRouter([]),
        MessageService,
        { provide: AuthService, useValue: { completeSpidLogin } },
      ],
    })
    const router = TestBed.inject(Router)
    navigate = spyOn(router, 'navigate').and.resolveTo(true)
    navigateByUrl = spyOn(router, 'navigateByUrl').and.resolveTo(true)
    messaggi = spyOn(TestBed.inject(MessageService), 'add')
    const fixture = TestBed.createComponent(AuthCallbackComponent)
    fixture.detectChanges()
    fixture.nativeElement.remove()
  }

  beforeEach(() => sessionStorage.clear())
  afterEach(() => {
    history.replaceState(null, '', urlOriginale)
    sessionStorage.clear()
  })

  it('nonce uguale a quello salvato: completa il login e porta alla pagina di ritorno', () => {
    sessionStorage.setItem('loginNonce', NONCE)
    avvia(`#accessToken=a&refreshToken=r&expiresIn=900&nonce=${NONCE}&returnUrl=%2Ffir`)
    expect(completeSpidLogin).toHaveBeenCalledWith('a', 'r')
    expect(navigateByUrl).toHaveBeenCalledWith('/fir')
    expect(sessionStorage.getItem('loginNonce')).toBeNull()
  })

  it('nonce uguale e nessun ritorno: dashboard', () => {
    sessionStorage.setItem('loginNonce', NONCE)
    avvia(`#accessToken=a&refreshToken=r&nonce=${NONCE}`)
    expect(navigateByUrl).toHaveBeenCalledWith('/dashboard')
  })

  it('nonce diverso: nessun token in storage, ritorno a /login con messaggio', () => {
    sessionStorage.setItem('loginNonce', NONCE)
    avvia('#accessToken=a&refreshToken=r&nonce=AltroNonce0123456789x')
    expect(completeSpidLogin).not.toHaveBeenCalled()
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(localStorage.getItem('refreshToken')).toBeNull()
    expect(navigate).toHaveBeenCalledWith(['/login'])
    expect(messaggi).toHaveBeenCalled()
    expect(window.location.hash).toBe('')
    expect(sessionStorage.getItem('loginNonce')).toBeNull()
  })

  it('nonce assente nel fragment (login avviato da una scheda vecchia): rifiutato', () => {
    sessionStorage.setItem('loginNonce', NONCE)
    avvia('#accessToken=a&refreshToken=r')
    expect(completeSpidLogin).not.toHaveBeenCalled()
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(navigate).toHaveBeenCalledWith(['/login'])
  })

  it('nessun nonce salvato (link forgiato aperto da un altro browser): rifiutato', () => {
    avvia(`#accessToken=a&refreshToken=r&nonce=${NONCE}`)
    expect(completeSpidLogin).not.toHaveBeenCalled()
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(navigate).toHaveBeenCalledWith(['/login'])
  })

  it('senza token: /login e il nonce salvato si cancella', () => {
    sessionStorage.setItem('loginNonce', NONCE)
    avvia(`#nonce=${NONCE}`)
    expect(completeSpidLogin).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith(['/login'])
    expect(sessionStorage.getItem('loginNonce')).toBeNull()
  })

  describe('errore dal backend', () => {
    it('utente_disabilitato: messaggio specifico, nessun token, nonce consumato, fragment ripulito', () => {
      sessionStorage.setItem('loginNonce', NONCE)
      avvia(`#errore=utente_disabilitato&nonce=${NONCE}`)
      expect(completeSpidLogin).not.toHaveBeenCalled()
      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(localStorage.getItem('refreshToken')).toBeNull()
      expect(sessionStorage.getItem('loginNonce')).toBeNull()
      expect(window.location.hash).toBe('')
      expect(navigate).toHaveBeenCalledWith(['/login'])
      const dettaglio = messaggi.calls.mostRecent().args[0].detail as string
      expect(dettaglio).toContain('utente è disabilitato')
      expect(dettaglio).toContain('amministratore della tua azienda')
    })

    it('utente_disabilitato senza nonce valido (link forgiato): avviso generico di accesso non verificato', () => {
      avvia('#errore=utente_disabilitato')
      expect(completeSpidLogin).not.toHaveBeenCalled()
      const dettaglio = messaggi.calls.mostRecent().args[0].detail as string
      expect(dettaglio).toContain('non verificato')
      expect(dettaglio).not.toContain('disabilitato')
      expect(navigate).toHaveBeenCalledWith(['/login'])
    })

    it('errore sconosciuto: messaggio generico, nessun token', () => {
      sessionStorage.setItem('loginNonce', NONCE)
      avvia(`#errore=qualcosa_di_strano&nonce=${NONCE}`)
      expect(completeSpidLogin).not.toHaveBeenCalled()
      expect(navigate).toHaveBeenCalledWith(['/login'])
      const dettaglio = messaggi.calls.mostRecent().args[0].detail as string
      expect(dettaglio).not.toContain('disabilitato')
      expect(sessionStorage.getItem('loginNonce')).toBeNull()
    })

    it('errore insieme a token: i token sono ignorati', () => {
      sessionStorage.setItem('loginNonce', NONCE)
      avvia(`#errore=utente_disabilitato&accessToken=a&refreshToken=r&nonce=${NONCE}`)
      expect(completeSpidLogin).not.toHaveBeenCalled()
      expect(navigateByUrl).not.toHaveBeenCalled()
      expect(localStorage.getItem('accessToken')).toBeNull()
      expect(navigate).toHaveBeenCalledWith(['/login'])
    })
  })
})
