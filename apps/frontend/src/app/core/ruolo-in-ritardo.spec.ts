import { Component, Type } from '@angular/core'
import {
  ComponentFixture,
  TestBed,
  discardPeriodicTasks,
  fakeAsync,
  tick,
} from '@angular/core/testing'
import {
  HttpClientTestingModule,
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { Router, RouterOutlet, provideRouter } from '@angular/router'
import { ConfirmationService, MessageService } from 'primeng/api'
import { environment } from '../../environments/environment'
import { ModelliStampaComponent } from '../features/impostazioni/modelli-stampa/modelli-stampa.component'
import { RentriBlocchiComponent } from '../features/rentri/rentri-blocchi.component'
import { RentriCodificheDiagnosticaComponent } from '../features/rentri/rentri-codifiche-diagnostica.component'
import { RentriCopieCartaceeComponent } from '../features/rentri/rentri-copie-cartacee.component'
import { RentriCredentialComponent } from '../features/rentri/rentri-credential.component'
import { RentriDiagnosticaComponent } from '../features/rentri/rentri-diagnostica.component'
import { RentriFormulariComponent } from '../features/rentri/rentri-formulari.component'
import { RentriModalitaLegameComponent } from '../features/rentri/rentri-modalita-legame.component'
import { RentriSitiComponent } from '../features/rentri/rentri-siti.component'
import { RentriTrasmissioniComponent } from '../features/rentri/rentri-trasmissioni.component'
import { RentriUnitaLocaleComponent } from '../features/rentri/rentri-unita-locale.component'
import { FattureRicevuteListaComponent } from '../features/sdi/fatture-ricevute/fatture-ricevute-lista.component'
import { authGuard } from './guards/auth.guard'
import { AuthService } from './services/auth.service'
import { CompanyService } from './services/company.service'

@Component({ standalone: true, imports: [RouterOutlet], template: '<router-outlet />' })
class Radice {}

/**
 * Il guard aspetta il ruolo 5 secondi e poi apre comunque la pagina: se il ruolo arriva dopo, la pagina
 * deve caricare i dati allora, una volta sola. Guard, servizi e pagine sono quelli veri.
 */
describe('Ruolo arrivato dopo l attesa del guard', () => {
  const urlRuolo = `${environment.apiUrl}/me/company`
  let http: HttpTestingController
  let fixture: ComponentFixture<Radice>

  /** Nome, pagina e, se una parte dei dati e' di tutti, le sole richieste riservate. */
  const pagine: [string, Type<unknown>, string?][] = [
    ['rentri-unita-locale', RentriUnitaLocaleComponent],
    ['rentri-siti', RentriSitiComponent],
    ['rentri-credential', RentriCredentialComponent],
    ['rentri-codifiche-diagnostica', RentriCodificheDiagnosticaComponent],
    ['rentri-diagnostica', RentriDiagnosticaComponent],
    ['rentri-modalita-legame', RentriModalitaLegameComponent],
    ['rentri-blocchi', RentriBlocchiComponent],
    ['rentri-formulari', RentriFormulariComponent],
    ['rentri-trasmissioni', RentriTrasmissioniComponent],
    ['rentri-copie-cartacee', RentriCopieCartaceeComponent],
    ['modelli-stampa', ModelliStampaComponent],
    ['fatture-ricevute-lista (scartate)', FattureRicevuteListaComponent, 'scartate'],
  ]

  const azienda = (ruolo: string) => ({ id: 'a', ragioneSociale: 'a', partitaIva: '1', ruolo })

  function aggiorna(): void {
    tick()
    fixture.detectChanges()
    tick()
    fixture.detectChanges()
  }

  /** Richieste partite dalla pagina da quando lo si e' chiesto l'ultima volta. */
  function leggiRichieste(riservate = ''): string[] {
    return http
      .match(r => r.url !== urlRuolo && !r.url.includes('/auth/'))
      .map(r => r.request.url)
      .filter(url => url.includes(riservate))
  }

  /** Apre la pagina con la lettura del ruolo ancora in volo. */
  function apri(pagina: Type<unknown>): TestRequest {
    const corpo = btoa(
      JSON.stringify({ sub: 'u', tenantId: 'a', role: 'ADMIN', exp: Date.now() / 1000 + 3600 })
    )
    localStorage.setItem('accessToken', `h.${corpo.replace(/=+$/, '')}.s`)
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, NoopAnimationsModule],
      providers: [
        provideRouter([{ path: 'pagina', component: pagina, canActivate: [authGuard] }]),
        MessageService,
        ConfirmationService,
      ],
    })
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(Radice)
    void TestBed.inject(Router).navigateByUrl('/pagina')
    aggiorna()
    return http.expectOne(urlRuolo)
  }

  beforeEach(() => localStorage.clear())
  afterEach(() => {
    fixture.destroy()
    localStorage.clear()
  })

  for (const [nome, pagina, riservate] of pagine) {
    describe(nome, () => {
      const richiesteDellaPagina = () => leggiRichieste(riservate)

      it('ruolo in tempo: i dati si caricano all apertura', fakeAsync(() => {
        apri(pagina).flush(azienda('ADMIN'))
        aggiorna()
        expect(richiesteDellaPagina().length).toBeGreaterThan(0)
        aggiorna()
        expect(richiesteDellaPagina()).toEqual([])
        discardPeriodicTasks()
      }))

      it('ruolo in ritardo: i dati si caricano quando arriva, una volta sola', fakeAsync(() => {
        const ruolo = apri(pagina)
        tick(5000)
        aggiorna()
        expect(TestBed.inject(Router).url).toBe('/pagina')
        expect(richiesteDellaPagina()).toEqual([])

        ruolo.flush(azienda('ADMIN'))
        aggiorna()
        expect(richiesteDellaPagina().length).toBeGreaterThan(0)

        // Il ruolo si rilegge e torna uguale: niente seconda lettura dei dati.
        TestBed.inject(CompanyService).azzera()
        TestBed.inject(AuthService).caricaRuolo().subscribe()
        aggiorna()
        http.expectOne(urlRuolo).flush(azienda('ADMIN'))
        aggiorna()
        expect(richiesteDellaPagina()).toEqual([])
        discardPeriodicTasks()
      }))

      it('ruolo in ritardo senza permesso: nessuna richiesta', fakeAsync(() => {
        const ruolo = apri(pagina)
        tick(5000)
        aggiorna()
        ruolo.flush(azienda('AUTISTA'))
        aggiorna()
        expect(richiesteDellaPagina()).toEqual([])
        discardPeriodicTasks()
      }))
    })
  }
})
