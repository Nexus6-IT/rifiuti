import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { MessageService } from 'primeng/api'
import { tenantInterceptor } from '../../core/interceptors/tenant.interceptor'
import { AdminTenantContextService } from '../../core/services/admin-tenant-context.service'
import { POSIZIONE } from '../../core/services/ricarica-pagina'
import { LayoutComponent } from '../../shared/components/layout.component'
import { environment } from '../../../environments/environment'
import { PianificazioneGiriComponent } from './pianificazione-giri.component'

/** «Pianifica giri» insieme al guscio vero: cambio di azienda e scorrimento della mappa. */
describe('PianificazioneGiriComponent nel guscio', () => {
  const CHIAVI = [
    'accessToken',
    'refreshToken',
    'wf_admin_tenant',
    'wf_impersonator_token',
    'wf_impersonator_refresh',
    'wf_impersonating_name',
  ]
  const primaDelTest = new Map<string, string | null>()
  let diKarma: typeof window.onbeforeunload
  /** Una voce per ogni ricarica: dove porta e se il browser avrebbe avvisato. */
  let ricariche: Array<{ verso: string; avviso: boolean }>
  let layout: LayoutComponent
  let http: HttpTestingController

  const avvisa = (): boolean =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

  beforeEach(() => {
    CHIAVI.forEach(c => {
      primaDelTest.set(c, localStorage.getItem(c))
      localStorage.removeItem(c)
    })
    // Karma legge `onbeforeunload` come un ricaricamento della pagina: si sospende per il test.
    diKarma = window.onbeforeunload
    window.onbeforeunload = null
    ricariche = []
    const ricarica = (verso: string | URL): void => {
      ricariche.push({ verso: String(verso), avviso: avvisa() })
    }
    TestBed.configureTestingModule({
      imports: [LayoutComponent, PianificazioneGiriComponent],
      providers: [
        provideHttpClient(withInterceptors([tenantInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
        provideNoopAnimations(),
        MessageService,
        { provide: POSIZIONE, useValue: { reload: () => ricarica('qui'), assign: ricarica } },
      ],
    })
    http = TestBed.inject(HttpTestingController)
    layout = TestBed.createComponent(LayoutComponent).componentInstance
    const pagina = TestBed.createComponent(PianificazioneGiriComponent).componentInstance
    pagina.bozza.set({ giri: [], sbloccati: [], esclusi: [], corretta: true })
  })

  afterEach(() => {
    window.onbeforeunload = diKarma
    primaDelTest.forEach((valore, c) =>
      valore === null ? localStorage.removeItem(c) : localStorage.setItem(c, valore)
    )
  })

  const percorsi: Array<{ nome: string; verso: string; cambia: () => void }> = [
    {
      nome: 'azienda cambiata dall’utente',
      verso: 'qui',
      cambia: () => {
        layout.onUserTenantChange('t2')
        http.expectOne(`${environment.apiUrl}/me/switch-tenant`).flush({ accessToken: 'finto' })
      },
    },
    {
      nome: 'azienda scelta dal super admin',
      verso: 'qui',
      cambia: () => layout.onTenantChange('t2'),
    },
    { nome: 'azienda tolta dal super admin', verso: 'qui', cambia: () => layout.onTenantClear() },
    {
      nome: 'fine dell’impersonificazione',
      verso: '/dashboard',
      cambia: () => layout.exitImpersonation(),
    },
    {
      nome: 'azienda non più accessibile',
      verso: 'qui',
      cambia: () => {
        TestBed.inject(AdminTenantContextService).set('t2', 'Cliente Srl')
        const url = `${environment.apiUrl}/registro`
        TestBed.inject(HttpClient)
          .get(url)
          .subscribe({ error: () => undefined })
        http
          .expectOne(url)
          .flush(
            { error: 'AZIENDA_SELEZIONATA_NON_ACCESSIBILE' },
            { status: 403, statusText: 'Forbidden' }
          )
      },
    },
  ]
  for (const { nome, verso, cambia } of percorsi) {
    it(`${nome}: la ricarica voluta dall’app non fa scattare l’avviso`, () => {
      expect(avvisa()).withContext('ricarica chiesta dall’utente').toBeTrue()
      cambia()
      expect(ricariche).toEqual([{ verso, avviso: false }])
    })
  }

  it('il guscio non ferma la mappa sticky, ma solo con questa pagina aperta', () => {
    const guscio = TestBed.createComponent(LayoutComponent)
    document.body.appendChild(guscio.nativeElement)
    guscio.detectChanges()
    const main = (guscio.nativeElement as HTMLElement).querySelector('main') as HTMLElement
    expect(getComputedStyle(main).overflowX).toBe('hidden')
    const pagina = main.appendChild(document.createElement('app-pianificazione-giri'))
    expect(getComputedStyle(main).overflowX).toBe('clip')
    pagina.remove()
    expect(getComputedStyle(main).overflowX).toBe('hidden')
  })
})
