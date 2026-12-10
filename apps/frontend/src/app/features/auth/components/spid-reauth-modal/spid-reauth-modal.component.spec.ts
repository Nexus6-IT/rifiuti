import { ComponentFixture, TestBed } from '@angular/core/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { HttpErrorResponse } from '@angular/common/http'
import { SpidReauthModalComponent } from './spid-reauth-modal.component'

describe('SpidReauthModalComponent (ri-autenticazione dopo un 428)', () => {
  let fixture: ComponentFixture<SpidReauthModalComponent>
  let componente: SpidReauthModalComponent
  let naviga: jasmine.Spy

  const errore428 = (url = 'http://x/api/v1/fir/1/delete'): HttpErrorResponse =>
    new HttpErrorResponse({
      status: 428,
      url,
      error: {
        statusCode: 428,
        error: 'Precondition Required',
        message: 'serve una nuova autenticazione',
        requiredAction: 'SPID_REAUTH',
        lastAuthTime: Date.now() - 20 * 60 * 1000,
        requiredFreshness: 900,
      },
    })

  beforeEach(() => {
    sessionStorage.clear()
    TestBed.configureTestingModule({ imports: [SpidReauthModalComponent, NoopAnimationsModule] })
    fixture = TestBed.createComponent(SpidReauthModalComponent)
    componente = fixture.componentInstance
    naviga = spyOn(componente as never, 'naviga' as never)
    fixture.detectChanges()
  })

  afterEach(() => sessionStorage.clear())

  it('ignora gli errori che non sono un 428 di ri-autenticazione', () => {
    componente.show(new HttpErrorResponse({ status: 500 }), () => undefined)
    expect(componente.visible).toBeFalse()
  })

  it("mostra la finestra con il nome dell'operazione ricavato dall'URL", () => {
    componente.show(errore428(), () => undefined)
    expect(componente.visible).toBeTrue()
    expect(componente.operationName).toBe('Eliminazione FIR')
  })

  it('«Riautentica» avvia SPID con un nonce nel RelayState, salvato in sessionStorage', () => {
    componente.show(errore428(), () => undefined)
    componente.onReauthenticate()

    expect(naviga).toHaveBeenCalledTimes(1)
    const url = naviga.calls.mostRecent().args[0] as string
    const parsed = new URL(url, 'http://x')
    expect(parsed.pathname).toBe('/api/v1/auth/spid/login')
    expect(parsed.searchParams.get('provider')).toBe('spid')
    const relay = parsed.searchParams.get('RelayState') ?? ''
    expect(relay).toMatch(/^ufficio\.[A-Za-z0-9_-]{22}$/)
    expect(sessionStorage.getItem('loginNonce')).toBe(relay.split('.')[1])
    expect(sessionStorage.getItem('pendingOperation')).toBe('retry')
    expect(componente.isReauthenticating).toBeTrue()
  })

  it('ogni avvio genera un nonce nuovo', () => {
    componente.show(errore428(), () => undefined)
    componente.onReauthenticate()
    const primo = sessionStorage.getItem('loginNonce')
    componente.onReauthenticate()
    expect(sessionStorage.getItem('loginNonce')).not.toBe(primo)
  })

  it('«Annulla» chiama la callback, chiude la finestra e non naviga', () => {
    const annulla = jasmine.createSpy('annulla')
    componente.show(errore428(), () => undefined, annulla)
    componente.onCancel()
    expect(annulla).toHaveBeenCalled()
    expect(componente.visible).toBeFalse()
    expect(naviga).not.toHaveBeenCalled()
  })

  it('senza dati di errore le date mostrano «N/A» senza eccezioni', () => {
    expect(componente.formatLastAuthTime()).toBe('N/A')
    expect(componente.calculateTimeSinceAuth()).toBe('N/A')
  })
})
