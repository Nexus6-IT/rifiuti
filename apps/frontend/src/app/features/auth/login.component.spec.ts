import { ComponentFixture, TestBed } from '@angular/core/testing'
import { ActivatedRoute, Params, Router, provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { Component, Type } from '@angular/core'
import { MessageService } from 'primeng/api'
import { AuthService } from '../../core/services/auth.service'
import { LoginComponent } from './login.component'
import { AuthCallbackComponent } from './auth-callback.component'
import { SpidLoginComponent } from './spid-login/spid-login.component'

const authStub = {
  login: () => ({ subscribe: () => undefined }),
  loginWithSPID: jasmine.createSpy('loginWithSPID'),
  loginWithCIE: () => undefined,
  completeSpidLogin: () => ({ subscribe: () => undefined }),
}

function crea<T>(tipo: Type<T>, queryParams: Record<string, string> = {}): ComponentFixture<T> {
  TestBed.configureTestingModule({
    imports: [tipo],
    providers: [
      provideRouter([]),
      MessageService,
      { provide: AuthService, useValue: authStub },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParams } } },
    ],
  })
  const fixture = TestBed.createComponent(tipo)
  fixture.detectChanges()
  document.body.appendChild(fixture.nativeElement)
  return fixture
}

describe('LoginComponent (restyle «Libro mastro»)', () => {
  let el: HTMLElement
  let fixture: ComponentFixture<LoginComponent>

  beforeEach(() => {
    fixture = crea(LoginComponent)
    el = fixture.nativeElement
  })
  afterEach(() => fixture.nativeElement.remove())

  it('non cita la Pubblica Amministrazione né la conformità garantita', () => {
    const testo = el.textContent ?? ''
    expect(testo).not.toContain('Pubblica Amministrazione')
    expect(testo).not.toContain('garantita')
  })

  it('mostra i testi approvati del pannello', () => {
    const testo = (el.textContent ?? '').replace(/\s+/g, ' ')
    expect(testo).toContain('Formulari, registro e RENTRI in un solo posto')
    expect(testo).toContain(
      'Il gestionale per le aziende che producono, trasportano e recuperano rifiuti.'
    )
    expect(testo).toContain('FIR digitali e trasmissione a RENTRI')
    expect(testo).toContain('Registro di carico e scarico sempre allineato')
    expect(testo).toContain("MUD preparato dai dati dell'anno")
    expect(testo).toContain('WasteFlow · IgniCraft')
    expect(testo).toContain('Gestione digitale dei rifiuti')
  })

  it('usa il segno del marchio e nessuna icona in riquadro nell elenco', () => {
    expect(el.querySelector('.auth__brand app-segno-marchio')).not.toBeNull()
    expect(el.querySelectorAll('.brand-list i').length).toBe(0)
  })

  it('il pannello è piatto, senza sfumature', () => {
    const pannello = el.querySelector('.auth__brand') as HTMLElement
    const stile = getComputedStyle(pannello)
    expect(stile.backgroundImage).toBe('none')
    const dopo = getComputedStyle(pannello, '::after')
    expect(dopo.backgroundImage).toBe('none')
  })

  it('nel pannello nessun testo è in maiuscolo forzato', () => {
    const pannello = el.querySelector('.auth__brand') as HTMLElement
    const maiuscoli = [pannello, ...Array.from(pannello.querySelectorAll<HTMLElement>('*'))].filter(
      e => getComputedStyle(e).textTransform === 'uppercase'
    )
    expect(maiuscoli.length).toBe(0)
  })

  it("«Accedi» è l'unico bottone primario (.wf-primario)", () => {
    const primari = el.querySelectorAll('.wf-primario')
    expect(primari.length).toBe(1)
    expect(primari[0].textContent).toContain('Accedi')
  })

  it('il pannello è separato dal form da un bordo', () => {
    const pannello = el.querySelector('.auth__brand') as HTMLElement
    expect(getComputedStyle(pannello).borderInlineEndWidth).toBe('1px')
  })

  it('sotto i 992px il pannello di marca si nasconde (a 768px il titolo andrebbe su tre righe)', () => {
    const regole: CSSMediaRule[] = []
    for (const foglio of Array.from(document.styleSheets)) {
      try {
        for (const r of Array.from(foglio.cssRules)) {
          if (r instanceof CSSMediaRule && /max-width:\s*991\.98px/.test(r.conditionText)) {
            if (
              Array.from(r.cssRules).some(c =>
                (c as CSSStyleRule).selectorText?.includes('auth__brand')
              )
            ) {
              regole.push(r)
            }
          }
        }
      } catch {
        /* foglio di un'altra origine */
      }
    }
    expect(regole.length).toBeGreaterThan(0)
  })

  it('mantiene il bottone «Accedi»', () => {
    const bottone = el.querySelector('p-button button') as HTMLButtonElement
    expect(bottone.textContent).toContain('Accedi')
  })
})

describe('LoginComponent: storage della sessione bloccato', () => {
  const pulsante = (f: ComponentFixture<LoginComponent>): HTMLButtonElement =>
    f.nativeElement.querySelector('p-button button') as HTMLButtonElement

  beforeEach(() => authStub.loginWithSPID.calls.reset())

  it('con lo storage funzionante nessun avviso e «Accedi» abilitato', () => {
    const fixture = crea(LoginComponent)
    expect(fixture.nativeElement.querySelector('[data-testid="auth-no-storage"]')).toBeNull()
    expect(pulsante(fixture).disabled).toBeFalse()
    fixture.nativeElement.remove()
  })

  it("con lo storage bloccato compare l'avviso e «Accedi» e' disabilitato", () => {
    spyOn(Storage.prototype, 'setItem').and.throwError('SecurityError')
    const fixture = crea(LoginComponent)
    const avviso = fixture.nativeElement.querySelector('[data-testid="auth-no-storage"]')
    expect(avviso?.textContent).toContain(
      'Il browser blocca la memoria della sessione: abilita i cookie e i dati dei siti per accedere'
    )
    expect(pulsante(fixture).disabled).toBeTrue()
    pulsante(fixture).click()
    expect(authStub.loginWithSPID).not.toHaveBeenCalled()
    fixture.nativeElement.remove()
  })

  it("se perfino l'accesso a sessionStorage lancia, la pagina si apre con l'avviso", () => {
    spyOnProperty(window, 'sessionStorage', 'get').and.throwError('SecurityError')
    let fixture!: ComponentFixture<LoginComponent>
    expect(() => (fixture = crea(LoginComponent))).not.toThrow()
    expect(fixture.nativeElement.querySelector('[data-testid="auth-no-storage"]')).not.toBeNull()
    fixture.nativeElement.remove()
  })
})

describe('pagine di callback e SPID: sfondo piatto', () => {
  const tipi: Array<[string, Type<unknown>]> = [
    ['AuthCallbackComponent', AuthCallbackComponent],
    ['SpidLoginComponent', SpidLoginComponent],
  ]
  for (const [nome, tipo] of tipi) {
    it(`${nome} non ha gradient nello stile calcolato`, () => {
      const fixture = crea(tipo)
      const tutti = [fixture.nativeElement as HTMLElement].concat(
        Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('*'))
      )
      const conGradiente = tutti.filter(e =>
        getComputedStyle(e).backgroundImage.includes('gradient')
      )
      fixture.nativeElement.remove()
      expect(conGradiente.length).toBe(0)
    })
  }
})

describe('LoginComponent: ritorno alla pagina richiesta', () => {
  beforeEach(() => authStub.loginWithSPID.calls.reset())

  it('«Accedi» passa il returnUrl al login', () => {
    const fixture = crea(LoginComponent, { returnUrl: '/fir' })
    ;(fixture.nativeElement.querySelector('p-button button') as HTMLButtonElement).click()
    expect(authStub.loginWithSPID).toHaveBeenCalledWith('/fir')
    fixture.nativeElement.remove()
  })

  it('senza returnUrl non ne inventa uno esterno', () => {
    const fixture = crea(LoginComponent, { returnUrl: '//evil.example' })
    ;(fixture.nativeElement.querySelector('p-button button') as HTMLButtonElement).click()
    expect(authStub.loginWithSPID).toHaveBeenCalledWith(undefined)
    fixture.nativeElement.remove()
  })
})

describe('AuthCallbackComponent: atterraggio dopo il login (router vero)', () => {
  @Component({ standalone: true, template: '' })
  class PaginaFinta {}

  // Atterra con un fragment di callback e restituisce l'URL finale del router vero.
  // Il nonce salvato prima di partire e quello nel fragment coincidono (login legittimo).
  const NONCE = 'AbC_def-1234567890xyz'
  const atterra = async (frammento: string): Promise<{ path: string; query: Params }> => {
    sessionStorage.setItem('loginNonce', NONCE)
    history.replaceState(null, '', `${window.location.pathname}#${frammento}&nonce=${NONCE}`)
    TestBed.resetTestingModule()
    TestBed.configureTestingModule({
      imports: [AuthCallbackComponent],
      providers: [
        provideRouter([
          { path: 'fir', component: PaginaFinta },
          { path: 'dashboard', component: PaginaFinta },
          { path: 'login', component: PaginaFinta },
          { path: '**', redirectTo: 'dashboard' },
        ]),
        MessageService,
        { provide: AuthService, useValue: { ...authStub, completeSpidLogin: () => of({}) } },
      ],
    })
    const router = TestBed.inject(Router)
    TestBed.createComponent(AuthCallbackComponent).detectChanges()
    await new Promise(r => setTimeout(r, 50))
    const url = router.parseUrl(router.url)
    return {
      path: '/' + url.root.children['primary']?.segments.map(x => x.path).join('/'),
      query: url.queryParams,
    }
  }

  it('con returnUrl interno e query atterra su /fir con x=1', async () => {
    const r = await atterra('accessToken=a&refreshToken=r&returnUrl=%2Ffir%3Fx%3D1')
    expect(r.path).toBe('/fir')
    expect(r.query).toEqual({ x: '1' })
  })

  it('senza returnUrl atterra su /dashboard', async () => {
    expect((await atterra('accessToken=a&refreshToken=r')).path).toBe('/dashboard')
  })

  for (const rifiutato of ['//evil.example', 'https://evil.example', '/\\evil.example', '/a b']) {
    it(`returnUrl non interno ${JSON.stringify(rifiutato)}: atterra su /dashboard`, async () => {
      const r = await atterra(
        `accessToken=a&refreshToken=r&returnUrl=${encodeURIComponent(rifiutato)}`
      )
      expect(r.path).toBe('/dashboard')
      expect(r.query).toEqual({})
    })
  }
})
