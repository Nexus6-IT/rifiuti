import { Component } from '@angular/core'
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing'
import {
  HttpClientTestingModule,
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing'
import { Router, RouterOutlet, provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { environment } from '../../../environments/environment'
import { authGuard } from '../../core/guards/auth.guard'
import { AdminTenantContextService } from '../../core/services/admin-tenant-context.service'
import { AuthService } from '../../core/services/auth.service'
import { ATTESA_RICARICA_MS, POSIZIONE, RicaricaVoluta } from '../../core/services/ricarica-pagina'
import { oraLocale } from '../../features/rentri/continuita/continuita.service'
import { AvvisoRuoloComponent } from './avviso-ruolo.component'

@Component({
  standalone: true,
  imports: [RouterOutlet, AvvisoRuoloComponent],
  template: `<app-avviso-ruolo (aziendaCambiata)="cambi = cambi + 1" /><router-outlet />`,
})
class GuscioDiProva {
  cambi = 0
}

@Component({ standalone: true, template: '' })
class Pagina {}

@Component({ standalone: true, imports: [RouterOutlet], template: '<router-outlet />' })
class Radice {}

describe('AvvisoRuoloComponent', () => {
  const url = `${environment.apiUrl}/me/company`
  let http: HttpTestingController
  let fixture: ComponentFixture<Radice>

  const token = (campi: Record<string, unknown> = {}): string =>
    `h.${btoa(
      JSON.stringify({
        sub: 'u',
        tenantId: 'a',
        role: 'VIEWER',
        exp: Date.now() / 1000 + 3600,
        // Forza `-` e `_` nel base64url, come in un token vero.
        nota: '~~~???',
        ...campi,
      })
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')}.s`

  const azienda = (ruolo: string, id = 'a') => ({ id, ragioneSociale: id, partitaIva: '1', ruolo })
  const guasto = (r: TestRequest) => r.flush('x', { status: 503, statusText: 'x' })
  const ruolo = () => TestBed.inject(AuthService).currentUser()?.role
  const avviso = () =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-testid="avviso-ruolo"]')
  const avvisoAzienda = () =>
    (fixture.nativeElement as HTMLElement).querySelector('[data-testid="avviso-azienda"]')

  function apri(campi: Record<string, unknown> = {}): void {
    localStorage.setItem('accessToken', token(campi))
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        provideRouter([
          {
            path: '',
            component: GuscioDiProva,
            canActivate: [authGuard],
            children: [
              { path: 'uno', component: Pagina },
              { path: 'due', component: Pagina },
              { path: 'tre', component: Pagina },
            ],
          },
        ]),
      ],
    })
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(Radice)
    vai('/uno')
  }

  function vai(percorso: string): void {
    void TestBed.inject(Router).navigateByUrl(percorso)
    aggiorna()
  }

  function aggiorna(): void {
    tick()
    fixture.detectChanges()
  }

  /** Come fa il browser: il token e' gia' in localStorage quando l'evento arriva alle altre schede. */
  function altraScheda(nuovo: string | null): void {
    if (nuovo) localStorage.setItem('accessToken', nuovo)
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken', newValue: nuovo }))
    aggiorna()
  }

  beforeEach(() => localStorage.clear())
  afterEach(() => {
    fixture.destroy()
    localStorage.clear()
  })

  /** Prima apertura con due 503: la pagina si apre senza ruolo. */
  function apriSenzaRuolo(): void {
    apri()
    guasto(http.expectOne(url))
    tick(1000)
    guasto(http.expectOne(url))
    aggiorna()
    expect(TestBed.inject(Router).url).toBe('/uno')
    expect(ruolo()).toBeUndefined()
  }

  it('due 503 alla prima apertura: la navigazione successiva richiede il ruolo senza bloccare la pagina', fakeAsync(() => {
    apriSenzaRuolo()

    vai('/due')
    // La pagina e' gia' aperta mentre la richiesta e' in volo, e un'altra navigazione non la raddoppia.
    expect(TestBed.inject(Router).url).toBe('/due')
    vai('/tre')
    http.expectOne(url).flush(azienda('OPERATOR'))
    aggiorna()

    expect(ruolo()).toBe('OPERATOR')
    expect(avviso()).toBeNull()
    vai('/uno')
    http.expectNone(url)
  }))

  it('avviso col pulsante «Riprova», che sparisce quando il ruolo arriva', fakeAsync(() => {
    apriSenzaRuolo()
    expect(avviso()?.textContent).toContain('Non è stato possibile leggere il tuo ruolo.')
    const pulsante = avviso()?.querySelector('button')
    expect(pulsante?.textContent?.trim()).toBe('Riprova')

    pulsante?.click()
    pulsante?.click()
    aggiorna()
    expect(avviso()?.textContent).toContain('Nuovo tentativo in corso')
    http.expectOne(url).flush(azienda('ADMIN'))
    aggiorna()
    expect(ruolo()).toBe('ADMIN')
    expect(avviso()).toBeNull()
  }))

  it('429 lungo: dice a che ora si riprova, e «in corso» solo durante il tentativo', fakeAsync(() => {
    apriSenzaRuolo()
    vai('/due')
    http
      .expectOne(url)
      .flush('x', { status: 429, statusText: 'x', headers: { 'Retry-After-long': '600' } })
    aggiorna()
    const ora = oraLocale(
      new Date(Math.ceil((Date.now() + 600_000) / 60_000) * 60_000).toISOString()
    )
    expect(avviso()?.textContent).toContain(`Troppe richieste: nuovo tentativo alle ${ora}`)
    expect(avviso()?.textContent).not.toContain('in corso')

    tick(600_000)
    aggiorna()
    expect(avviso()?.textContent).toContain('Nuovo tentativo in corso')
    expect(avviso()?.textContent).not.toContain('Troppe richieste')
    http.expectOne(url).flush(azienda('OPERATOR'))
    aggiorna()
    expect(avviso()).toBeNull()
  }))

  it('SUPER_ADMIN: nessun avviso e nessuna richiesta', fakeAsync(() => {
    apri({ role: 'SUPER_ADMIN' })
    vai('/due')
    http.expectNone(url)
    expect(TestBed.inject(Router).url).toBe('/due')
    expect(avviso()).toBeNull()
  }))

  describe('switch di azienda in un altra scheda', () => {
    function apriConRuolo(): void {
      apri()
      http.expectOne(url).flush(azienda('ADMIN'))
      aggiorna()
      expect(ruolo()).toBe('ADMIN')
    }
    const guscio = () =>
      fixture.debugElement.query(d => d.componentInstance instanceof GuscioDiProva)
        .componentInstance as GuscioDiProva

    it('rilegge azienda e ruolo, e avvisa senza ricaricare la pagina', fakeAsync(() => {
      apriConRuolo()
      altraScheda(token({ tenantId: 'b' }))

      expect(ruolo()).toBeUndefined()
      http.expectOne(url).flush(azienda('VIEWER', 'b'))
      aggiorna()
      expect(ruolo()).toBe('VIEWER')
      expect(guscio().cambi).toBe(1)
      expect(avvisoAzienda()?.textContent).toContain('altra scheda')
      expect(avvisoAzienda()?.querySelector('button')?.textContent?.trim()).toBe(
        'Ricarica la pagina'
      )

      // Tornata l'azienda con cui la pagina e' stata aperta, i suoi dati valgono di nuovo.
      altraScheda(token({ tenantId: 'a' }))
      http.expectOne(url).flush(azienda('ADMIN'))
      aggiorna()
      expect(ruolo()).toBe('ADMIN')
      expect(avvisoAzienda()).toBeNull()
    }))

    it('«Ricarica la pagina» e una ricarica voluta: nessuna pagina chiede conferma', fakeAsync(() => {
      const posizione = jasmine.createSpyObj('Location', ['assign', 'reload'])
      TestBed.overrideProvider(POSIZIONE, { useValue: posizione })
      apriConRuolo()
      altraScheda(token({ tenantId: 'b' }))
      http.expectOne(url).flush(azienda('VIEWER', 'b'))
      aggiorna()

      avvisoAzienda()!.querySelector('button')!.click()
      expect(TestBed.inject(RicaricaVoluta).inCorso).toBeTrue()
      expect(posizione.reload).toHaveBeenCalledTimes(1)
      tick(ATTESA_RICARICA_MS)
    }))

    it('rinnovo del token nella stessa azienda o logout: non cambia nulla', fakeAsync(() => {
      apriConRuolo()
      altraScheda(token({ exp: Date.now() / 1000 + 7200 }))
      altraScheda(null)
      http.expectNone(url)
      expect(ruolo()).toBe('ADMIN')
      expect(guscio().cambi).toBe(0)
      expect(avvisoAzienda()).toBeNull()
    }))

    it('altro utente nel token: la selezione dell azienda di prima si azzera prima di chiedere il ruolo', fakeAsync(() => {
      localStorage.setItem('wf_admin_tenant', JSON.stringify({ id: 'scelta', name: 'Scelta' }))
      apri({ role: 'SUPER_ADMIN', sub: 'super' })
      const contesto = TestBed.inject(AdminTenantContextService)
      const company = spyOn(TestBed.inject(AuthService), 'caricaRuolo').and.callFake(() => {
        expect(contesto.selectedTenantId()).toBeNull()
        return of(null)
      })
      expect(contesto.selectedTenantId()).toBe('scelta')

      altraScheda(token({ sub: 'v', tenantId: 'b' }))
      expect(company).toHaveBeenCalled()
      expect(contesto.selectedTenantId()).toBeNull()
    }))

    it('stesso utente, altra azienda nel token: la selezione resta', fakeAsync(() => {
      localStorage.setItem('wf_admin_tenant', JSON.stringify({ id: 'scelta', name: 'Scelta' }))
      apriConRuolo()
      altraScheda(token({ tenantId: 'b' }))
      http.expectOne(url).flush(azienda('ADMIN', 'b'))
      expect(TestBed.inject(AdminTenantContextService).selectedTenantId()).toBe('scelta')
    }))

    it('altro utente nel token: il ruolo di casa segue il token nuovo', fakeAsync(() => {
      apri({ role: 'SUPER_ADMIN', sub: 'super' })
      altraScheda(token({ sub: 'v', role: 'VIEWER', tenantId: 'b' }))
      expect(TestBed.inject(AuthService).ruoloDiCasa()).toBe('VIEWER')
      http.expectOne(url).flush(azienda('VIEWER', 'b'))
      aggiorna()
      expect(ruolo()).toBe('VIEWER')
    }))
  })
})
