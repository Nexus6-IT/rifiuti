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
import { By } from '@angular/platform-browser'
import { NoopAnimationsModule } from '@angular/platform-browser/animations'
import { Router, RouterOutlet, provideRouter } from '@angular/router'
import { ConfirmationService, MessageService } from 'primeng/api'
import { environment } from '../../environments/environment'
import { ModelliStampaComponent } from '../features/impostazioni/modelli-stampa/modelli-stampa.component'
import { DestinatariListComponent } from '../features/registry/destinatari-list.component'
import { ProduttoriListComponent } from '../features/registry/produttori-list.component'
import { TrasportatoriListComponent } from '../features/registry/trasportatori-list.component'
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
import { DocumentiListaComponent } from '../features/fatturazione/documenti/documenti-lista.component'
import { MappatureComponent } from '../features/fatturazione/export-contabile/mappature.component'
import { CedenteSchedaComponent } from '../features/fatturazione/impostazioni/cedente-scheda.component'
import { CedenteVista } from '../features/fatturazione/impostazioni/impostazioni.model'
import { FirListComponent } from '../features/fir/fir-list.component'
import { AvvisiTelefonoComponent } from '../features/notifications/avvisi-telefono.component'
import { FattureRicevuteListaComponent } from '../features/sdi/fatture-ricevute/fatture-ricevute-lista.component'
import { authGuard } from './guards/auth.guard'
import { AuthService } from './services/auth.service'
import { CompanyService } from './services/company.service'
import { PORTA_PUSH_UFFICIO, PortaPushUfficio } from './services/push-ufficio.service'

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
    ['avvisi-telefono', AvvisiTelefonoComponent],
    ['documenti-lista (gestionali)', DocumentiListaComponent, 'adattatori'],
    ['mappature (export contabile)', MappatureComponent, 'adattatori'],
  ]

  const azienda = (ruolo: string) => ({ id: 'a', ragioneSociale: 'a', partitaIva: '1', ruolo })

  /** Browser con gli avvisi push disponibili e non ancora accettati. */
  const portaPush: Partial<PortaPushUfficio> = {
    supportato: () => true,
    richiedeInstallazione: () => false,
    permesso: () => 'default',
    endpointAttuale: () => Promise.resolve(null),
  }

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
  function apri(pagina: Type<unknown>, parametri = ''): TestRequest {
    const corpo = btoa(
      JSON.stringify({ sub: 'u', tenantId: 'a', role: 'ADMIN', exp: Date.now() / 1000 + 3600 })
    )
    localStorage.setItem('accessToken', `h.${corpo.replace(/=+$/, '')}.s`)
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, NoopAnimationsModule],
      providers: [
        provideRouter([
          { path: 'pagina', component: pagina, canActivate: [authGuard] },
          { path: 'altrove', component: Radice },
        ]),
        MessageService,
        ConfirmationService,
        { provide: PORTA_PUSH_UFFICIO, useValue: portaPush },
      ],
    })
    http = TestBed.inject(HttpTestingController)
    fixture = TestBed.createComponent(Radice)
    void TestBed.inject(Router).navigateByUrl('/pagina' + parametri)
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

  it('pagina lasciata prima che il ruolo arrivi: nessuna richiesta', fakeAsync(() => {
    const ruolo = apri(RentriSitiComponent)
    tick(5000)
    aggiorna()
    void TestBed.inject(Router).navigateByUrl('/altrove')
    aggiorna()
    ruolo.flush(azienda('ADMIN'))
    aggiorna()
    expect(leggiRichieste()).toEqual([])
  }))

  describe('azione chiesta all apertura', () => {
    const istanza = <T>(tipo: Type<T>): T =>
      fixture.debugElement.query(By.directive(tipo)).componentInstance as T

    /** Apre la pagina senza ruolo e poi lo fa arrivare. */
    function conRuoloInRitardo(pagina: Type<unknown>, ruolo: string, parametri = ''): void {
      const richiesta = apri(pagina, parametri)
      tick(5000)
      aggiorna()
      richiesta.flush(azienda(ruolo))
      aggiorna()
      // Il dialog mette il focus con un timer.
      tick(1000)
    }

    afterEach(() => history.replaceState(null, ''))

    for (const [ruolo, aperto] of [
      ['ADMIN', true],
      ['VIEWER', false],
    ] as const) {
      it(`fir-list ?nuovo=1, ${ruolo}: ${aperto ? 'apre' : 'non apre'} il dialog`, fakeAsync(() => {
        conRuoloInRitardo(FirListComponent, ruolo, '?nuovo=1')
        expect(istanza(FirListComponent).displayCreateDialog).toBe(aperto)
        expect(TestBed.inject(Router).url).toBe('/pagina')
        discardPeriodicTasks()
      }))

      for (const pagina of [
        DestinatariListComponent,
        ProduttoriListComponent,
        TrasportatoriListComponent,
      ]) {
        it(`${pagina.name}, dati dal FIR, ${ruolo}: ${aperto ? 'apre' : 'non apre'} il dialog`, fakeAsync(() => {
          const precompila = { ragioneSociale: 'Rossi', partitaIva: '1', codiceFiscale: '2' }
          history.replaceState({ precompila }, '')
          conRuoloInRitardo(pagina, ruolo)
          const lista = istanza<DestinatariListComponent>(pagina as Type<DestinatariListComponent>)
          expect(lista.displayDialog).toBe(aperto)
          if (aperto) expect(lista.formData.ragioneSociale).toBe('Rossi')
          discardPeriodicTasks()
        }))
      }
    }
  })

  describe('cedente-scheda: i dati arrivano prima del ruolo', () => {
    const vista: CedenteVista = {
      regimeFiscale: 'RF01',
      reaUfficio: 'MI',
      capitaleSociale: null,
      socioUnico: null,
      statoLiquidazione: 'LN',
      registroIvaPredefinitoId: null,
      idTrasmittenteCodice: null,
      versione: 1,
      daTenant: {
        ragioneSociale: 'Azienda',
        partitaIva: null,
        codiceFiscale: null,
        indirizzo: null,
        cap: null,
        comune: null,
        provincia: null,
        numeroRea: null,
      },
      completo: true,
      mancanti: [],
    }
    const urlCedente = (url: string) => url.includes('cedente')
    const rea = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
        '[formControlName="reaUfficio"]'
      )!

    function apriConDati(): TestRequest {
      const ruolo = apri(CedenteSchedaComponent)
      tick(5000)
      aggiorna()
      http.expectOne(r => urlCedente(r.url)).flush(vista)
      aggiorna()
      expect(rea().disabled).toBeTrue()
      return ruolo
    }

    function rileggiRuolo(): TestRequest {
      TestBed.inject(CompanyService).azzera()
      TestBed.inject(AuthService).caricaRuolo().subscribe()
      aggiorna()
      return http.expectOne(urlRuolo)
    }

    it('il form si abilita quando arriva il ruolo, e cio che si digita resta anche se il ruolo si rilegge', fakeAsync(() => {
      apriConDati().flush(azienda('ADMIN'))
      aggiorna()
      expect(rea().disabled).toBeFalse()
      expect(rea().value).toBe('MI')

      rea().value = 'TO'
      rea().dispatchEvent(new Event('input'))
      rileggiRuolo().flush(azienda('ADMIN'))
      aggiorna()
      expect(rea().value).toBe('TO')
      expect(rea().disabled).toBeFalse()
      http.expectNone(r => urlCedente(r.url))
    }))

    it('dati riletti mentre il ruolo non si conosce: il form si riabilita quando torna', fakeAsync(() => {
      apriConDati().flush(azienda('ADMIN'))
      aggiorna()
      const ruolo = rileggiRuolo()
      const scheda = fixture.debugElement.query(By.directive(CedenteSchedaComponent))
      ;(scheda.componentInstance as CedenteSchedaComponent).carica()
      http.expectOne(r => urlCedente(r.url)).flush(vista)
      aggiorna()
      expect(rea().disabled).toBeTrue()
      ruolo.flush(azienda('ADMIN'))
      aggiorna()
      expect(rea().disabled).toBeFalse()
    }))

    it('ruolo senza permesso: il form resta in sola lettura', fakeAsync(() => {
      apriConDati().flush(azienda('VIEWER'))
      aggiorna()
      expect(rea().disabled).toBeTrue()
    }))
  })
})
