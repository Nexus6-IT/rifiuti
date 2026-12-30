import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop'
import {
  HttpClientTestingModule,
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing'
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http'
import { Component, EnvironmentProviders, Provider } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { Location } from '@angular/common'
import { provideLocationMocks } from '@angular/common/testing'
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { By } from '@angular/platform-browser'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { authInterceptor } from '../../core/interceptors/auth.interceptor'
import { scritturaBloccataInterceptor } from '../../core/interceptors/scrittura-bloccata.interceptor'
import { of, throwError } from 'rxjs'
import { AuthService } from '../../core/services/auth.service'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { ScritturaBloccataService } from '../../core/services/scrittura-bloccata.service'
import { ToastService } from '../../core/services/toast.service'
import { environment } from '../../../environments/environment'
import { CampoDataComponent } from '../../shared/components/campo-data.component'
import { oggiIso } from '../ritiri/ritiri.model'
import { GiroVista, NonAssegnatoVista, PropostaGiriVista, TappaVista } from './giri.model'
import { LEAFLET } from './leaflet.token'
import { MappaGiriComponent } from './mappa-giri.component'
import { PianificazioneGiriComponent } from './pianificazione-giri.component'

const base = `${environment.apiUrl}/giri`
/** Il giorno con cui si apre la pagina. */
const DOMANI = ((d = new Date()) => (d.setDate(d.getDate() + 1), oggiIso(d)))()

const tappa = (id: string, ordine: number, p: Partial<TappaVista> = {}): TappaVista => ({
  ritiroId: id,
  versione: 1,
  trasportatoreId: 't1',
  ordine,
  bloccata: false,
  motivoBlocco: null,
  autistaSalvato: false,
  avvisi: [],
  produttore: `Ditta ${id}`,
  sedeId: `sede-${id}`,
  sede: 'Via Roma 1',
  comune: 'Lodi',
  cerCode: '170504',
  descrizione: 'Terre e rocce',
  quantita: 1250.5,
  unita: 'kg',
  kg: 1250.5,
  adr: false,
  fascia: 'MATTINA',
  latitudine: 45 + ordine / 10,
  longitudine: 9,
  ...p,
})

const fuori = (id: string, p: Partial<NonAssegnatoVista> = {}): NonAssegnatoVista => {
  const { ordine: _ordine, ...resto } = tappa(id, 1)
  return { ...resto, motivo: 'PORTATA', ...p }
}

const giro = (n: 1 | 2, tappe: TappaVista[], p: Partial<GiroVista> = {}): GiroVista => ({
  automezzo: { id: `m${n}`, targa: `AA00${n}BB`, portataKg: 3500, adr: false },
  autista: { id: `u${n}`, etichetta: `Autista ${n}` },
  trasportatoreId: 't1',
  tappe,
  caricoKg: 1250.5,
  km: 12.3,
  avvisi: [],
  ...p,
})

const proposta = (p: Partial<PropostaGiriVista> = {}): PropostaGiriVista => ({
  data: DOMANI,
  giri: [
    giro(1, [tappa('r1', 1), tappa('r2', 2, { versione: 4 })]),
    giro(2, [tappa('r3', 1, { versione: 7 })]),
  ],
  nonAssegnati: [fuori('r4', { versione: 2 })],
  ritiriTerzi: [],
  depositi: [{ trasportatoreId: 't1', etichetta: 'Deposito', latitudine: 45, longitudine: 9 }],
  mezziDisponibili: [1, 2, 3].map(n => ({
    id: `m${n}`,
    targa: `AA00${n}BB`,
    trasportatoreId: 't1',
    portataKg: 3500,
    adr: false,
  })),
  autistiDisponibili: [
    { id: 'u1', etichetta: 'Autista 1', trasportatoreId: 't1', adrValido: true },
    { id: 'u2', etichetta: 'Autista 2', trasportatoreId: 't1', adrValido: false },
    { id: 'u9', etichetta: 'Autista di altri', trasportatoreId: 't9', adrValido: true },
  ],
  kmTotali: 24.6,
  avvisiGenerali: [],
  errori: [],
  ...p,
})

/** Leaflet finto: conta le linee e ricorda i gestori dei click. */
function leafletFinto() {
  const linee: unknown[] = []
  const click = new Map<string, () => void>()
  const strato = (titolo?: string) => {
    const elemento = document.createElement('div')
    const s = {
      getElement: () => elemento,
      addTo: () => s,
      bindTooltip: () => s,
      clearLayers: () => (linee.length = 0),
      on: (_e: string, f: () => void) => {
        if (titolo) click.set(titolo, f)
        return s
      },
    }
    return s
  }
  const mappa = {
    setView: () => mappa,
    fitBounds: () => mappa,
    invalidateSize: () => mappa,
    remove: () => undefined,
  }
  const L = {
    map: () => mappa,
    tileLayer: () => strato(),
    layerGroup: () => strato(),
    circleMarker: () => strato(),
    marker: (_p: unknown, o: { title: string }) => strato(o.title),
    // Ogni linea ha sotto un bordo bianco: si conta solo quella colorata.
    polyline: (punti: unknown, o: { color: string }) => {
      if (o.color !== '#ffffff') linee.push(punti)
      return strato()
    },
    divIcon: (o: unknown) => o,
  }
  return { L, linee, click }
}

@Component({ standalone: true, template: '' })
class AltraPaginaComponent {}

describe('PianificazioneGiriComponent', () => {
  let fixture: ComponentFixture<PianificazioneGiriComponent>
  let http: HttpTestingController
  let finto: ReturnType<typeof leafletFinto>
  let toast: jasmine.SpyObj<ToastService>

  const q = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.body.querySelector<T>(`[data-testid="${id}"]`)
  const bottone = (id: string): HTMLButtonElement => {
    const e = q(id)
    const b = e instanceof HTMLButtonElement ? e : e?.querySelector('button')
    if (!b) throw new Error(`bottone ${id} assente`)
    return b
  }
  const testo = (id: string): string => q(id)?.textContent?.replace(/\s+/g, ' ') ?? ''
  const ridisegna = async (): Promise<void> => {
    fixture.detectChanges()
    await fixture.whenStable()
    fixture.detectChanges()
  }
  const clic = async (id: string): Promise<void> => {
    bottone(id).click()
    await ridisegna()
  }
  const rispondi = async (r: TestRequest, corpo: PropostaGiriVista): Promise<void> => {
    // Nella zona, come una risposta vera: così whenStable aspetta anche il ripristino del focus.
    fixture.ngZone?.run(() => r.flush(corpo))
    await ridisegna()
  }
  const sposta = async (id: string, mezzo: string | null, indice: number): Promise<void> => {
    fixture.componentInstance.sposta(id, mezzo, indice)
    await ridisegna()
  }
  const valuta = (): TestRequest => http.expectOne(`${base}/valuta`)
  const tappeDi = (contenitore: string): string[] =>
    Array.from(q(contenitore)?.querySelectorAll('li[data-ritiro]') ?? []).map(
      e => e.getAttribute('data-ritiro') ?? ''
    )

  let autenticato: boolean

  async function monta(
    ruolo = 'OPERATOR',
    parametri: Record<string, string> = {},
    altri: Array<Provider | EnvironmentProviders> = []
  ): Promise<void> {
    finto = leafletFinto()
    autenticato = true
    toast = jasmine.createSpyObj<ToastService>('ToastService', ['success', 'error', 'info', 'warn'])
    TestBed.configureTestingModule({
      imports: [PianificazioneGiriComponent, HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        provideLocationMocks(),
        { provide: LEAFLET, useValue: finto.L },
        { provide: ToastService, useValue: toast },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ role: ruolo }), isAuthenticated: () => autenticato },
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap(parametri) } },
        },
        ...altri,
      ],
    })
    fixture = TestBed.createComponent(PianificazioneGiriComponent)
    http = TestBed.inject(HttpTestingController)
    // Nel documento, altrimenti il focus non si puo' controllare.
    document.body.appendChild(fixture.nativeElement)
    await ridisegna()
  }

  async function proponi(p: PropostaGiriVista = proposta()): Promise<void> {
    await clic('pg-proponi')
    await rispondi(http.expectOne(`${base}/proposta`), p)
  }

  afterEach(() => http.verify())

  it('«Proponi giri» chiede la proposta per domani, senza partire da solo', async () => {
    await monta()
    http.expectNone(`${base}/proposta`)
    await clic('pg-proponi')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.method).toBe('POST')
    expect(r.request.body).toEqual({ data: DOMANI })
    r.flush(proposta())
  })

  it('il giorno arriva da ?data=, e un valore non valido non conta', async () => {
    await monta('OPERATOR', { data: '2099-11-05' })
    expect(fixture.componentInstance.data()).toBe('2099-11-05')
    for (const data of ['2099-02-31', '05/11/2099', '']) {
      TestBed.resetTestingModule()
      await monta('OPERATOR', { data })
      expect(fixture.componentInstance.data()).withContext(data).toBe(DOMANI)
    }
  })

  it('uscire con correzioni non confermate chiede prima; senza, no', async () => {
    await monta()
    await proponi()
    const pagina = fixture.componentInstance
    expect(pagina.puoUscire()).toBeTrue()

    await sposta('r1', 'm2', 1)
    await rispondi(valuta(), proposta())
    const resta = pagina.puoUscire()
    await ridisegna()
    expect(bottone('pg-scarta-conferma').textContent).toContain('Esci senza confermare')
    await clic('pg-scarta-indietro')
    expect(await resta).toBeFalse()
    expect(q('pg-giro-m1')).not.toBeNull()

    const esce = pagina.puoUscire()
    await ridisegna()
    await clic('pg-scarta-conferma')
    expect(await esce).toBeTrue()
  })

  it('gli autisti esclusi si perdono uscendo: dopo una nuova proposta chiede ancora, e lo dice', async () => {
    await monta()
    await proponi()
    await clic('pg-escludi-m1')
    await rispondi(valuta(), proposta())
    // La nuova proposta scarta le correzioni ma tiene gli esclusi.
    await clic('pg-proponi')
    await clic('pg-scarta-conferma')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.body.autistiEsclusi).toEqual(['u1'])
    await rispondi(r, proposta())

    const pagina = fixture.componentInstance
    const chiusura = new Event('beforeunload', { cancelable: true })
    pagina.primaDiChiudere(chiusura)
    expect(chiusura.defaultPrevented).toBeTrue()
    const resta = pagina.puoUscire()
    await ridisegna()
    expect(document.body.textContent).toContain(
      'se esci perdi le correzioni, gli sblocchi e gli autisti esclusi'
    )
    await clic('pg-scarta-indietro')
    expect(await resta).toBeFalse()

    pagina.cambiaData('2099-11-20')
    await ridisegna()
    expect(document.body.textContent).toContain(
      'perdi le correzioni, gli sblocchi e gli autisti esclusi'
    )
    await clic('pg-scarta-indietro')

    await clic('pg-riammetti-u1')
    await rispondi(valuta(), proposta())
  })

  it('una seconda uscita con la domanda aperta prende il posto della prima', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 1)
    await rispondi(valuta(), proposta())
    const pagina = fixture.componentInstance
    const prima = pagina.puoUscire()
    await ridisegna()
    const seconda = pagina.puoUscire()
    await ridisegna()
    expect(await prima).toBeFalse()
    await clic('pg-scarta-conferma')
    expect(await seconda).toBeTrue()
  })

  it('dopo uno «Sblocca» non confermato uscire e ricaricare chiedono conferma', async () => {
    await monta()
    const bloccata = tappa('r1', 1, { bloccata: true, motivoBlocco: 'MANUALE' })
    await proponi(proposta({ giri: [giro(1, [bloccata, tappa('r2', 2)])] }))
    const pagina = fixture.componentInstance
    expect(pagina.puoUscire()).toBeTrue()
    await clic('pg-sblocca-r1')
    await rispondi(http.expectOne(`${base}/proposta`), proposta())

    const ricarica = new Event('beforeunload', { cancelable: true })
    pagina.primaDiChiudere(ricarica)
    expect(ricarica.defaultPrevented).toBeTrue()
    const esce = pagina.puoUscire()
    await ridisegna()
    await clic('pg-scarta-conferma')
    expect(await esce).toBeTrue()

    await clic('pg-conferma')
    http.expectOne(`${base}/conferma`).flush({ aggiornati: 3 })
    await ridisegna()
    expect(pagina.puoUscire()).toBeTrue()
  })

  it('il giorno scelto resta nell’indirizzo: tornando indietro da un’altra pagina si riapre', async () => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        provideNoopAnimations(),
        provideLocationMocks(),
        provideRouter([
          {
            path: 'ritiri/giri',
            component: PianificazioneGiriComponent,
            canDeactivate: [(p: PianificazioneGiriComponent) => p.puoUscire()],
          },
          { path: 'altra', component: AltraPaginaComponent },
        ]),
        { provide: LEAFLET, useValue: leafletFinto().L },
        { provide: ToastService, useValue: {} },
        {
          provide: AuthService,
          useValue: { currentUser: () => ({ role: 'OPERATOR' }), isAuthenticated: () => true },
        },
      ],
    })
    http = TestBed.inject(HttpTestingController)
    const router = TestBed.inject(Router)
    const location = TestBed.inject(Location)
    router.setUpLocationChangeListener()
    const harness = await RouterTestingHarness.create('/altra')
    // Le navigazioni partite da `history` o dalla pagina finiscono dopo qualche giro.
    const fine = () => new Promise(fatto => setTimeout(fatto, 20))
    const apri = (url: string) => harness.navigateByUrl(url, PianificazioneGiriComponent)
    const pagina = await apri('/ritiri/giri?data=2099-11-05')

    pagina.cambiaData('2099-11-06')
    await fine()
    expect(router.url).toBe('/ritiri/giri?data=2099-11-06')
    expect(harness.routeDebugElement!.componentInstance).toBe(pagina)
    http.expectNone(`${base}/proposta`)

    // Con correzioni: una domanda sola per il cambio di giorno, e una per l'uscita.
    const correggi = () => pagina.bozza.update(b => ({ ...b, corretta: true }))
    correggi()
    pagina.cambiaData('2099-11-07')
    await fine()
    expect(router.url).toContain('2099-11-06')
    pagina.confermaScarto()
    await fine()
    expect(router.url).toContain('2099-11-07')
    expect(pagina.daScartare()).toBeNull()
    correggi()
    const uscita = router.navigateByUrl('/altra')
    await fine()
    expect(pagina.daScartare()?.etichetta).toBe('Esci senza confermare')
    pagina.confermaScarto()
    expect(await uscita).toBeTrue()

    location.back()
    await fine()
    const riaperta = harness.routeDebugElement!.componentInstance as PianificazioneGiriComponent
    expect(riaperta).not.toBe(pagina)
    expect(riaperta.data()).toBe('2099-11-07')
    // I giorni di prima non restano nella cronologia.
    location.back()
    await fine()
    expect(router.url).toBe('/altra')
  })

  it('sessione chiusa o conferma in corso: si esce senza domande', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 1)
    await rispondi(valuta(), proposta())
    autenticato = false
    expect(fixture.componentInstance.puoUscire()).toBeTrue()
    autenticato = true
    await clic('pg-conferma')
    expect(fixture.componentInstance.puoUscire()).toBeTrue()
    http.expectOne(`${base}/conferma`).flush({ aggiornati: 1 })
  })

  it('azienda cambiata in un’altra scheda: conferma non inviata, correzioni salve, pagina usabile', async () => {
    let dellaScheda = true
    await monta('OPERATOR', {}, [
      // Stesso ordine di app.config.ts.
      provideHttpClient(withInterceptors([scritturaBloccataInterceptor, authInterceptor])),
      provideHttpClientTesting(),
      {
        provide: AuthService,
        useValue: {
          currentUser: () => ({ role: 'OPERATOR' }),
          isAuthenticated: () => true,
          getAccessToken: () => 'token',
          eDellaScheda: () => dellaScheda,
        },
      },
    ])
    await proponi()
    await sposta('r1', 'm2', 1)
    const corretta = proposta({
      giri: [
        giro(1, [tappa('r2', 1, { versione: 4 })]),
        giro(2, [tappa('r3', 1, { versione: 7 }), tappa('r1', 2)]),
      ],
    })
    await rispondi(valuta(), corretta)

    dellaScheda = false
    await clic('pg-conferma')
    http.expectNone(`${base}/conferma`)
    expect(TestBed.inject(ScritturaBloccataService).visibile()).toBeTrue()
    // Lo stesso fatto dell'avviso, non un errore di permessi.
    expect(fixture.componentInstance.errore()).toBe(
      "Non salvato: azienda o utente cambiati in un'altra scheda."
    )
    expect(testo('pg-messaggio')).not.toContain('Giri confermati')
    expect(toast.success).not.toHaveBeenCalled()
    expect(tappeDi('pg-giro-m2')).toEqual(['r3', 'r1'])
    expect(bottone('pg-conferma').disabled).toBeFalse()
    const uscita = fixture.componentInstance.puoUscire()
    expect(fixture.componentInstance.daScartare()?.etichetta).toBe('Esci senza confermare')
    fixture.componentInstance.annullaScarto()
    expect(await uscita).toBeFalse()
    await ridisegna()

    // Tornata l'azienda di prima si conferma, e l'errore sparisce.
    dellaScheda = true
    await clic('pg-conferma')
    http.expectOne(`${base}/conferma`).flush({ aggiornati: 3 })
    await ridisegna()
    expect(fixture.componentInstance.errore()).toBeNull()
    expect(testo('pg-messaggio')).toContain('Giri confermati')
  })

  it('token scaduto alla conferma: se il rinnovo non riesce le correzioni restano, poi si conferma', async () => {
    const refreshAccessToken = jasmine.createSpy('refreshAccessToken').and.returnValues(
      // Un 409 del rinnovo non e' «ritiri cambiati»: non deve partire una nuova proposta.
      throwError(() => new HttpErrorResponse({ status: 409 })),
      of('token-nuovo')
    )
    const clearSession = jasmine.createSpy('clearSession')
    await monta('OPERATOR', {}, [
      provideHttpClient(withInterceptors([scritturaBloccataInterceptor, authInterceptor])),
      provideHttpClientTesting(),
      {
        provide: AuthService,
        useValue: {
          currentUser: () => ({ role: 'OPERATOR' }),
          isAuthenticated: () => true,
          getAccessToken: () => 'token',
          getRefreshToken: () => 'refresh',
          eDellaScheda: () => true,
          refreshAccessToken,
          clearSession,
        },
      },
    ])
    await proponi()
    await sposta('r1', 'm2', 1)
    await rispondi(
      valuta(),
      proposta({
        giri: [
          giro(1, [tappa('r2', 1, { versione: 4 })]),
          giro(2, [tappa('r3', 1, { versione: 7 }), tappa('r1', 2)]),
        ],
      })
    )
    const scaduto = { status: 401, statusText: 'Unauthorized' }

    await clic('pg-conferma')
    http.expectOne(`${base}/conferma`).flush(null, scaduto)
    await ridisegna()
    http.expectNone(`${base}/proposta`)
    expect(clearSession).not.toHaveBeenCalled()
    expect(fixture.componentInstance.errore()).toBe('Impossibile confermare i giri.')
    expect(tappeDi('pg-giro-m2')).toEqual(['r3', 'r1'])

    await clic('pg-conferma')
    http.expectOne(`${base}/conferma`).flush(null, scaduto)
    const ritento = http.expectOne(`${base}/conferma`)
    expect(ritento.request.headers.get('Authorization')).toBe('Bearer token-nuovo')
    ritento.flush({ aggiornati: 3 })
    await ridisegna()
    expect(testo('pg-messaggio')).toContain('Giri confermati')
  })

  it('chiudere o ricaricare la scheda avvisa solo con correzioni non confermate', async () => {
    await monta()
    await proponi()
    // Karma legge `onbeforeunload` come un ricaricamento della pagina: si sospende per il test.
    const diKarma = window.onbeforeunload
    window.onbeforeunload = null
    try {
      const avvisa = (): boolean =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
      expect(avvisa()).toBeFalse()
      await sposta('r1', 'm2', 1)
      await rispondi(valuta(), proposta())
      expect(avvisa()).toBeTrue()
    } finally {
      window.onbeforeunload = diKarma
    }
  })

  it('con la conferma in volo chiudere o ricaricare avvisa anche senza correzioni', async () => {
    await monta()
    await proponi()
    await clic('pg-conferma')
    const pagina = fixture.componentInstance
    const chiusura = new Event('beforeunload', { cancelable: true })
    pagina.primaDiChiudere(chiusura)
    expect(chiusura.defaultPrevented).toBeTrue()
    // Cambiare pagina dentro l'app no: la richiesta prosegue da sola.
    expect(pagina.puoUscire()).toBeTrue()

    http.expectOne(`${base}/conferma`).flush({ aggiornati: 3 })
    await ridisegna()
    const dopo = new Event('beforeunload', { cancelable: true })
    pagina.primaDiChiudere(dopo)
    expect(dopo.defaultPrevented).toBeFalse()
  })

  it('una colonna per giro con le tappe in ordine e una linea per giro sulla mappa', async () => {
    await monta()
    await proponi()

    expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])
    expect(tappeDi('pg-giro-m2')).toEqual(['r3'])
    expect(testo('pg-giro-m1')).toContain('AA001BB')
    expect(testo('pg-giro-m1')).toContain('1.250,5 / 3.500 kg')
    expect(testo('pg-giro-m1')).toContain('12,3 km')
    expect(finto.linee.length).toBe(2)
  })

  it('sposta manda a /valuta l’assegnazione aggiornata e intanto mostra gia’ la correzione', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 1)

    expect(tappeDi('pg-giro-m2')).toEqual(['r3', 'r1'])
    const r = valuta()
    expect(r.request.body).toEqual({
      data: DOMANI,
      giri: [
        { automezzoId: 'm1', autistaId: 'u1', ritiroIds: ['r2'] },
        { automezzoId: 'm2', autistaId: 'u2', ritiroIds: ['r3', 'r1'] },
      ],
    })
    expect(bottone('pg-conferma').disabled).toBeTrue()
    await rispondi(
      r,
      proposta({
        giri: [
          giro(1, [tappa('r2', 1)], { km: 5 }),
          giro(2, [tappa('r3', 1), tappa('r1', 2)], { km: 30 }),
        ],
      })
    )
    expect(testo('pg-giro-m2')).toContain('30 km')
    expect(bottone('pg-conferma').disabled).toBeFalse()
  })

  it('l’indice e’ la posizione finale anche nello stesso giro; uno spostamento nullo non chiama il server', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm1', 0)
    http.expectNone(`${base}/valuta`)

    await sposta('r1', 'm1', 1)
    const r = valuta()
    expect(r.request.body.giri[0].ritiroIds).toEqual(['r2', 'r1'])
    r.flush(proposta())
  })

  it('un giro svuotato non esce piu’; un mezzo libero apre un giro da completare con l’autista', async () => {
    await monta()
    await proponi()
    await sposta('r3', 'm3', 0)

    const r = valuta()
    expect(r.request.body.giri).toEqual([
      { automezzoId: 'm1', autistaId: 'u1', ritiroIds: ['r1', 'r2'] },
      { automezzoId: 'm3', autistaId: null, ritiroIds: ['r3'] },
    ])
    r.flush(proposta())
  })

  it('due correzioni rapide: la seconda parte dalla prima e vale solo l’ultima risposta', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 0)
    const prima = valuta()
    await sposta('r2', 'm2', 0)

    expect(prima.cancelled).toBeTrue()
    const seconda = valuta()
    expect(seconda.request.body.giri).toEqual([
      { automezzoId: 'm2', autistaId: 'u2', ritiroIds: ['r2', 'r1', 'r3'] },
    ])
    await rispondi(
      seconda,
      proposta({ giri: [giro(2, [tappa('r2', 1), tappa('r1', 2), tappa('r3', 3)])] })
    )
    expect(q('pg-giro-m1')).toBeNull()
    expect(tappeDi('pg-giro-m2')).toEqual(['r2', 'r1', 'r3'])
  })

  it('una risposta di /valuta in volo non sovrascrive una nuova proposta', async () => {
    await monta()
    await proponi(
      proposta({ nonAssegnati: [fuori('r4', { bloccata: true, motivoBlocco: 'MANUALE' })] })
    )
    await sposta('r1', 'm2', 0)
    const vecchia = valuta()
    await clic('pg-sblocca-r4')
    await clic('pg-scarta-conferma')
    expect(vecchia.cancelled).toBeTrue()
    http.expectOne(`${base}/proposta`).flush(proposta())
  })

  it('se /valuta fallisce torna all’ultima situazione valida e lo dice', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 0)
    valuta().flush({ message: 'Servizio non disponibile' }, { status: 503, statusText: 'KO' })
    await ridisegna()

    expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])
    expect(testo('pg-errore')).toContain('Servizio non disponibile')
    expect(bottone('pg-conferma').disabled).toBeFalse()
  })

  it('errore ADR_MEZZO: messaggio sulla tappa e conferma disabilitata', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 0)
    await rispondi(
      valuta(),
      proposta({
        giri: [giro(1, [tappa('r2', 1)]), giro(2, [tappa('r1', 1, { adr: true }), tappa('r3', 2)])],
        errori: [{ codice: 'ADR_MEZZO', ritiroId: 'r1', automezzoId: 'm2' }],
      })
    )
    expect(testo('pg-tappa-r1')).toContain('Rifiuto ADR su un mezzo non abilitato ADR')
    expect(testo('pg-tappa-r3')).not.toContain('non abilitato')
    expect(bottone('pg-conferma').disabled).toBeTrue()
    expect(testo('pg-impedimento')).toContain('Correggi')
  })

  it('mostra subito gli errori presenti gia’ nella proposta (AUTISTA_DUPLICATO)', async () => {
    await monta()
    await proponi(
      proposta({ errori: [{ codice: 'AUTISTA_DUPLICATO', automezzoId: 'm2', autistaId: 'u1' }] })
    )
    expect(testo('pg-giro-m2')).toContain('L’autista è già in un altro giro')
    expect(testo('pg-giro-m1')).not.toContain('già in un altro giro')
    expect(bottone('pg-conferma').disabled).toBeTrue()
  })

  it('un errore senza tappa ne’ giro visibili compare comunque in alto', async () => {
    await monta()
    await proponi(proposta({ errori: [{ codice: 'RITIRO_SCONOSCIUTO', ritiroId: 'sparito' }] }))
    expect(testo('pg-errori-generali')).toContain('Un ritiro non è più da pianificare')
  })

  it('un ritiro senza coordinate trascinato in un giro torna fra i non assegnati, e lo dice', async () => {
    await monta()
    const senzaPunto = fuori('r4', {
      motivo: 'COORDINATE_MANCANTI',
      latitudine: null,
      longitudine: null,
    })
    await proponi(proposta({ nonAssegnati: [senzaPunto] }))
    await sposta('r4', 'm1', 0)
    expect(tappeDi('pg-giro-m1')).toEqual(['r4', 'r1', 'r2'])
    bottone('pg-sposta-r4').focus()
    await rispondi(valuta(), proposta({ nonAssegnati: [senzaPunto] }))

    expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])
    expect(tappeDi('pg-fuori')).toEqual(['r4'])
    // La tappa e' ridisegnata nell'altra colonna: il focus la segue.
    expect(document.activeElement).toBe(bottone('pg-sposta-r4'))
    expect(testo('pg-messaggio')).toContain('Ditta r4')
    expect(testo('pg-messaggio')).toContain('Unità locale senza coordinate')
  })

  it('i non assegnati hanno il motivo in chiaro, i ritiri di terzi un riquadro a parte', async () => {
    await monta()
    await proponi(
      proposta({
        nonAssegnati: [
          fuori('a', { motivo: 'COORDINATE_MANCANTI' }),
          fuori('b', { motivo: 'PORTATA' }),
          fuori('c', { motivo: 'ADR' }),
          fuori('d', { motivo: 'NESSUN_MEZZO_O_AUTISTA' }),
          fuori('e', { motivo: 'BLOCCATO_SENZA_MEZZO' }),
          fuori('f', { motivo: 'TOLTO_A_MANO' }),
        ],
        ritiriTerzi: [
          { ritiroId: 'x', trasportatore: 'Terzi S.r.l.', produttore: 'Ditta x', comune: 'Crema' },
        ],
      })
    )
    expect(testo('pg-tappa-a')).toContain('Unità locale senza coordinate')
    expect(testo('pg-tappa-b')).toContain('Supera la portata di ogni mezzo')
    expect(testo('pg-tappa-c')).toContain('Nessun mezzo o autista ADR disponibile')
    expect(testo('pg-tappa-d')).toContain('Nessun mezzo o autista libero')
    expect(testo('pg-tappa-e')).toContain('Bloccato, ma senza un mezzo disponibile')
    expect(testo('pg-tappa-f')).toContain('Tolto a mano dal giro')
    expect(testo('pg-terzi')).toContain('Terzi S.r.l.')
  })

  it('bloccato senza mezzo: a mano dice come rimediare, con FIR no perché non si sblocca', async () => {
    await monta()
    const motivo = 'BLOCCATO_SENZA_MEZZO' as const
    const mano = fuori('a', { motivo, bloccata: true, motivoBlocco: 'MANUALE' })
    const conFir = fuori('b', { motivo, bloccata: true, motivoBlocco: 'FIR' })
    await proponi(proposta({ nonAssegnati: [mano, conFir] }))
    const consiglio =
      'Assegnato a mano senza un mezzo disponibile: sbloccalo o scegli il mezzo nel ritiro'
    expect(testo('pg-tappa-a')).toContain(consiglio)
    expect(q('pg-sblocca-a')).not.toBeNull()
    expect(link('pg-tappa-a')).toEqual([])
    expect(testo('pg-tappa-b')).toContain('Bloccato, ma senza un mezzo disponibile')
    expect(testo('pg-tappa-b')).not.toContain('sbloccalo')
    expect(q('pg-sblocca-b')).toBeNull()
    expect(link('pg-tappa-b')).toEqual(['/ritiri/mezzi'])
  })

  it('l’avviso PORTATA_SUPERATA si vede sulla colonna e non impedisce la conferma', async () => {
    await monta()
    await proponi(proposta({ giri: [giro(1, [tappa('r1', 1)], { avvisi: ['PORTATA_SUPERATA'] })] }))
    expect(testo('pg-giro-m1')).toContain('Portata superata')
    expect(bottone('pg-conferma').disabled).toBeFalse()
  })

  /** Dove portano i link dentro un elemento della pagina. */
  const link = (id: string): Array<string | null> =>
    Array.from(q(id)?.querySelectorAll('a') ?? []).map(a => a.getAttribute('href'))

  it('accanto a motivi e avvisi il link alla pagina dove si sistemano', async () => {
    await monta()
    await proponi(
      proposta({
        giri: [
          giro(1, [tappa('r1', 1, { avvisi: ['FUORI_GIORNO_ZONA', 'QUANTITA_IGNOTA'] })], {
            avvisi: ['PORTATA_SCONOSCIUTA', 'DEPOSITO_SENZA_COORDINATE', 'SENZA_AUTISTA'],
          }),
        ],
        nonAssegnati: [
          fuori('a', { motivo: 'COORDINATE_MANCANTI' }),
          fuori('b', { motivo: 'PORTATA' }),
          fuori('c', { motivo: 'ADR' }),
          fuori('d', { motivo: 'NESSUN_MEZZO_O_AUTISTA' }),
          fuori('e', { motivo: 'BLOCCATO_SENZA_MEZZO' }),
          fuori('f', { motivo: 'TOLTO_A_MANO' }),
        ],
        avvisiGenerali: ['TRASPORTATORE_PRINCIPALE_ASSENTE'],
      })
    )
    // Si apre la sede del ritiro, non l'elenco da cercare.
    expect(link('pg-tappa-a')).toEqual(['/ritiri/coordinate?sede=sede-a'])
    expect(link('pg-tappa-b')).toEqual(['/ritiri/mezzi'])
    expect(link('pg-tappa-c')).toEqual(['/ritiri/mezzi', '/autisti'])
    expect(link('pg-tappa-d')).toEqual(['/ritiri/mezzi', '/autisti'])
    expect(link('pg-tappa-e')).toEqual(['/ritiri/mezzi'])
    expect(link('pg-tappa-f')).toEqual([])
    expect(link('pg-tappa-r1')).toEqual(['/ritiri/impostazioni-giri'])
    expect(link('pg-giro-m1')).toEqual([
      '/ritiri/mezzi',
      '/ritiri/impostazioni-giri',
      '/autisti',
      '/ritiri/impostazioni-giri',
    ])
    expect(testo('pg-avvisi-generali')).toContain(
      'Fra i trasportatori manca la tua azienda, con la stessa partita IVA: aggiungila, oppure indica il trasportatore su ogni mezzo e autista.'
    )
    // «Trasportatori» si apre solo con il modulo delle anagrafiche.
    expect(link('pg-avvisi-generali')).toEqual(['/ritiri/mezzi', '/autisti'])
    TestBed.inject(FeatureFlagsService).features.set(['ritiri', 'anagrafiche'])
    await ridisegna()
    expect(link('pg-avvisi-generali')).toEqual(['/trasportatori', '/ritiri/mezzi', '/autisti'])
  })

  it('chi non può modificare i ritiri vede i motivi senza link', async () => {
    await monta('VIEWER')
    const p = proposta({ nonAssegnati: [fuori('a', { motivo: 'COORDINATE_MANCANTI' })] })
    fixture.componentInstance.proposta.set(p)
    await ridisegna()
    expect(testo('pg-tappa-a')).toContain('Unità locale senza coordinate')
    expect(link('pg-tappa-a')).toEqual([])
  })

  it('primo giorno: i trasportatori senza mezzi non passano per esterni', async () => {
    await monta()
    await proponi(
      proposta({
        giri: [],
        nonAssegnati: [],
        ritiriTerzi: [
          { ritiroId: 'x', trasportatore: 'Noi S.r.l.', produttore: 'Ditta x', comune: 'Crema' },
        ],
      })
    )
    expect(testo('pg-vuota')).toContain('Nessun ritiro da mettere nei giri')
    expect(testo('pg-terzi')).toContain(
      'Il loro trasportatore non ha mezzi registrati qui: se è la tua azienda, aggiungi i mezzi in Mezzi.'
    )
    expect(testo('pg-terzi')).not.toContain('estern')
    expect(link('pg-terzi')).toEqual(['/ritiri/mezzi'])
  })

  it('conferma senza alcun giro: avvisa prima e dice quanti ritiri restano senza mezzo', async () => {
    await monta()
    await proponi(
      proposta({
        giri: [],
        nonAssegnati: [
          fuori('a'),
          fuori('b'),
          fuori('c', { motivo: 'BLOCCATO_SENZA_MEZZO', bloccata: true, motivoBlocco: 'FIR' }),
        ],
      })
    )
    await clic('pg-conferma')
    http.expectNone(`${base}/conferma`)
    expect(document.querySelector('.p-dialog')?.textContent).toContain(
      '2 ritiri restano senza mezzo, autista e ordine'
    )
    await clic('pg-scarta-indietro')
    http.expectNone(`${base}/conferma`)
    expect(q('pg-tappa-a')).not.toBeNull()

    await clic('pg-conferma')
    await clic('pg-scarta-conferma')
    http.expectOne(`${base}/conferma`).flush({ aggiornati: 2 })
    await ridisegna()
    expect(testo('pg-messaggio')).toContain('Nessun giro')
    expect(testo('pg-messaggio')).toContain('2 ritiri lasciati senza mezzo')
    expect(testo('pg-messaggio')).not.toContain('Giri confermati')
  })

  it('conferma senza giri con soli ritiri bloccati: dice che non cambiano', async () => {
    await monta()
    const c = fuori('c', { motivo: 'BLOCCATO_SENZA_MEZZO', bloccata: true, motivoBlocco: 'FIR' })
    await proponi(proposta({ giri: [], nonAssegnati: [c] }))
    await clic('pg-conferma')
    await clic('pg-scarta-conferma')
    http.expectOne(`${base}/conferma`).flush({ aggiornati: 0 })
    await ridisegna()
    expect(testo('pg-messaggio')).toContain('i ritiri bloccati non cambiano')
  })

  it('i punti sulla mappa dicono anche la targa del giro', async () => {
    await monta()
    await proponi()
    expect([...finto.click.keys()]).toContain('Ditta r1, Lodi, mezzo AA001BB')
    expect([...finto.click.keys()]).toContain('Ditta r3, Lodi, mezzo AA002BB')
  })

  it('conferma manda le versioni di tutte le tappe e dei non assegnati, poi chiude l’anteprima', async () => {
    await monta()
    await proponi()
    await clic('pg-conferma')
    const r = http.expectOne(`${base}/conferma`)
    expect(r.request.body).toEqual({
      data: DOMANI,
      giri: [
        {
          automezzoId: 'm1',
          autistaId: 'u1',
          tappe: [
            { ritiroId: 'r1', versione: 1 },
            { ritiroId: 'r2', versione: 4 },
          ],
        },
        { automezzoId: 'm2', autistaId: 'u2', tappe: [{ ritiroId: 'r3', versione: 7 }] },
      ],
      nonAssegnati: [{ ritiroId: 'r4', versione: 2 }],
    })
    // Durante la conferma l'anteprima e' ferma.
    await sposta('r1', 'm2', 0)
    http.expectNone(`${base}/valuta`)

    r.flush({ aggiornati: 4 })
    await ridisegna()
    expect(q('pg-giro-m1')).toBeNull()
    expect(testo('pg-messaggio')).toContain('Giri confermati')
    expect(toast.success).toHaveBeenCalled()
  })

  it('409 alla conferma: lo dice e chiede una nuova proposta', async () => {
    await monta()
    await proponi()
    await clic('pg-conferma')
    http
      .expectOne(`${base}/conferma`)
      .flush({ error: 'RITIRO_MODIFICATO' }, { status: 409, statusText: 'Conflict' })
    await ridisegna()

    const atteso = 'Alcuni ritiri sono cambiati nel frattempo: ripropongo i giri.'
    expect(testo('pg-messaggio')).toContain(atteso)
    const nuova = http.expectOne(`${base}/proposta`)
    expect(nuova.request.body).toEqual({ data: DOMANI })
    await rispondi(nuova, proposta({ giri: [giro(1, [tappa('r1', 1, { versione: 9 })])] }))
    expect(testo('pg-messaggio')).toContain(atteso)
    expect(tappeDi('pg-giro-m1')).toEqual(['r1'])
  })

  it('400 alla conferma: messaggio del server e anteprima intatta', async () => {
    await monta()
    await proponi()
    await clic('pg-conferma')
    http
      .expectOne(`${base}/conferma`)
      .flush(
        { error: 'PIANIFICAZIONE_NON_VALIDA', message: ['Manca l’autista.'] },
        { status: 400, statusText: 'Bad Request' }
      )
    await ridisegna()
    expect(testo('pg-errore')).toContain('Manca l’autista.')
    expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])
  })

  it('«Sblocca» rilancia la proposta con l’id in sbloccati, che resta nelle richieste dopo', async () => {
    await monta()
    const bloccata = tappa('r1', 1, { bloccata: true, motivoBlocco: 'MANUALE' })
    await proponi(proposta({ giri: [giro(1, [bloccata, tappa('r2', 2)])] }))
    await clic('pg-sblocca-r1')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.body).toEqual({ data: DOMANI, sbloccati: ['r1'] })
    await rispondi(r, proposta())

    await sposta('r1', 'm2', 0)
    const v = valuta()
    expect(v.request.body.sbloccati).toEqual(['r1'])
    await rispondi(v, proposta())
    await clic('pg-conferma')
    const c = http.expectOne(`${base}/conferma`)
    expect(c.request.body.sbloccati).toEqual(['r1'])
    c.flush({ aggiornati: 1 })
  })

  it('con correzioni fatte, «Sblocca» e «Proponi giri» chiedono prima di scartarle', async () => {
    await monta()
    const bloccata = fuori('r4', { bloccata: true, motivoBlocco: 'MANUALE' })
    await proponi(proposta({ nonAssegnati: [bloccata] }))
    await sposta('r1', 'm2', 0)
    await rispondi(valuta(), proposta({ nonAssegnati: [bloccata] }))

    await clic('pg-sblocca-r4')
    http.expectNone(`${base}/proposta`)
    await clic('pg-scarta-indietro')
    http.expectNone(`${base}/proposta`)

    await clic('pg-proponi')
    http.expectNone(`${base}/proposta`)
    await clic('pg-scarta-conferma')
    http.expectOne(`${base}/proposta`).flush(proposta())
  })

  it('una tappa bloccata non si sposta; col FIR non si puo’ nemmeno sbloccare', async () => {
    await monta()
    await proponi(
      proposta({
        giri: [
          giro(1, [
            tappa('r1', 1, { bloccata: true, motivoBlocco: 'FIR' }),
            tappa('r2', 2, { bloccata: true, motivoBlocco: 'MANUALE' }),
          ]),
        ],
      })
    )
    await sposta('r1', null, 0)
    http.expectNone(`${base}/valuta`)
    expect(q('pg-sposta-r1')).toBeNull()
    expect(q('pg-sblocca-r1')).toBeNull()
    expect(q('pg-sblocca-r2')).not.toBeNull()
  })

  it('l’autista si sceglie fra quelli dello stesso trasportatore', async () => {
    await monta()
    await proponi()
    const select = q<HTMLSelectElement>('pg-autista-m1')!
    const voci = Array.from(select.options).map(o => o.textContent?.trim())
    expect(voci).toEqual(['Nessun autista', 'Autista 1', 'Autista 2 (senza ADR)'])

    select.selectedIndex = 2
    select.dispatchEvent(new Event('change'))
    await ridisegna()
    const r = valuta()
    expect(r.request.body.giri[0].autistaId).toBe('u2')
    r.flush(proposta())
  })

  it('«Escludi autista» lo toglie dal giro e lo manda fra gli esclusi; si puo’ riammettere', async () => {
    await monta()
    await proponi()
    await clic('pg-escludi-m1')
    const r = valuta()
    expect(r.request.body.autistiEsclusi).toEqual(['u1'])
    expect(r.request.body.giri[0].autistaId).toBeNull()
    await rispondi(r, proposta({ giri: [giro(1, [tappa('r1', 1)], { autista: null })] }))

    expect(testo('pg-esclusi')).toContain('Autista 1')
    await clic('pg-riammetti-u1')
    const dopo = valuta()
    expect(dopo.request.body.autistiEsclusi).toBeUndefined()
    dopo.flush(proposta())
  })

  it('da tastiera: frecce su e giu’, col focus che resta sulla tappa spostata', async () => {
    await monta()
    await proponi()
    expect(bottone('pg-su-r1').disabled).toBeTrue()
    expect(bottone('pg-giu-r2').disabled).toBeTrue()
    expect(bottone('pg-giu-r1').getAttribute('aria-label')).toContain('Ditta r1')

    bottone('pg-giu-r1').focus()
    await clic('pg-giu-r1')
    const r = valuta()
    expect(r.request.body.giri[0].ritiroIds).toEqual(['r2', 'r1'])
    // La freccia giu' ora e' disabilitata (ultima tappa): il focus passa a quella su.
    expect(document.activeElement).toBe(bottone('pg-su-r1'))
    expect(testo('pg-annuncio')).toContain('Ditta r1: tappa 2 del giro AA001BB')
    r.flush(proposta())
  })

  it('da tastiera: il menu «Sposta in…» elenca giri, mezzi liberi e non assegnati', async () => {
    await monta()
    await proponi()
    const apri = bottone('pg-sposta-r1')
    expect(apri.getAttribute('aria-label')).toBe('Sposta in… Ditta r1')
    expect(apri.getAttribute('aria-haspopup')).toBe('menu')
    await clic('pg-sposta-r1')

    const voci = Array.from(document.querySelectorAll<HTMLElement>('.p-menu .p-menuitem-link'))
    expect(voci.map(v => v.textContent?.trim())).toEqual([
      'Giro AA002BB',
      'Nuovo giro con AA003BB',
      'Non assegnati',
    ])
    voci[0].click()
    await ridisegna()
    const r = valuta()
    expect(r.request.body.giri[1].ritiroIds).toEqual(['r3', 'r1'])
    // PrimeNG annuncia la chiusura del menu alla fine dell'animazione, dopo il primo ridisegno.
    await ridisegna()
    expect(document.activeElement).toBe(bottone('pg-sposta-r1'))
    r.flush(proposta())
  })

  it('il trascinamento fra colonne passa da sposta con mezzo e posizione di arrivo', async () => {
    await monta()
    await proponi()
    const liste = fixture.debugElement.queryAll(By.directive(CdkDropList))
    expect(liste.length).toBe(3)
    // Un cdkDrag che non vede la sua lista si trascina ma non arriva mai in un'altra colonna.
    const tappe = fixture.debugElement.queryAll(By.directive(CdkDrag))
    const contenitori = tappe.map(t =>
      liste.findIndex(l => l.injector.get(CdkDropList) === t.injector.get(CdkDrag).dropContainer)
    )
    expect(contenitori).toEqual([0, 0, 1, 2])

    const arrivo = liste[1].injector.get(CdkDropList)
    arrivo.dropped.emit({
      item: { data: 'r1' },
      container: arrivo,
      currentIndex: 0,
    } as CdkDragDrop<unknown>)
    await ridisegna()
    const r = valuta()
    expect(r.request.body.giri[1].ritiroIds).toEqual(['r1', 'r3'])
    await rispondi(r, proposta())

    const nonAssegnati = liste[2].injector.get(CdkDropList)
    nonAssegnati.dropped.emit({
      item: { data: 'r3' },
      container: nonAssegnati,
      currentIndex: 0,
    } as CdkDragDrop<unknown>)
    await ridisegna()
    const via = valuta()
    expect(via.request.body.giri).toEqual([
      { automezzoId: 'm1', autistaId: 'u1', ritiroIds: ['r1', 'r2'] },
    ])
    via.flush(proposta())
  })

  it('clic su un punto della mappa: evidenzia la tappa e apre il dettaglio', async () => {
    await monta()
    await proponi()
    const mappa = fixture.debugElement.query(By.directive(MappaGiriComponent))
    ;(mappa.componentInstance as MappaGiriComponent).puntoSelezionato.emit('r3')
    await ridisegna()

    expect(q('pg-tappa-r3')?.getAttribute('aria-current')).toBe('true')
    expect(testo('pg-dettaglio')).toContain('Ditta r3')
    expect(testo('pg-dettaglio')).toContain('1.250,5 kg')
    await clic('pg-dettaglio-chiudi')
    expect(q('pg-dettaglio')).toBeNull()
    expect(document.activeElement).toBe(bottone('pg-dettagli-r3'))
  })

  it('cambiare data chiude l’anteprima e ignora la proposta in arrivo', async () => {
    await monta()
    await clic('pg-proponi')
    const vecchia = http.expectOne(`${base}/proposta`)
    fixture.componentInstance.cambiaData('2099-01-04')
    await ridisegna()
    expect(vecchia.cancelled).toBeTrue()
    await clic('pg-proponi')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.body).toEqual({ data: '2099-01-04' })
    r.flush(proposta({ data: '2099-01-04' }))
  })

  /** Il campo data come lo usa l'ufficio: emette solo se il giorno cambia. */
  const campoData = (): CampoDataComponent =>
    fixture.debugElement.query(By.directive(CampoDataComponent)).componentInstance
  const scegliData = async (d: Date | null): Promise<void> => {
    campoData().applica(d)
    await ridisegna()
  }
  const nelCampo = (): string => q('pg-data')?.querySelector('input')?.value ?? ''
  const attendi = async (ms: number): Promise<void> => {
    await new Promise(r => setTimeout(r, ms))
    await ridisegna()
  }

  it('cambio data con correzioni: se si annulla tornano campo, anteprima e focus', async () => {
    await monta()
    const primaDelCambio = nelCampo()
    await proponi()
    await sposta('r1', 'm2', 0)
    await rispondi(valuta(), proposta())

    for (const giorno of [new Date(2099, 0, 4), null]) {
      await scegliData(giorno)
      expect(nelCampo()).not.toBe(primaDelCambio)
      expect(document.querySelector('.p-dialog')?.textContent).toContain('cambi giorno')
      expect(bottone('pg-scarta-conferma').textContent).toContain('Scarta e cambia giorno')
      expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])

      await clic('pg-scarta-indietro')
      await attendi(60)
      expect(nelCampo()).toBe(primaDelCambio)
      expect(tappeDi('pg-giro-m1')).toEqual(['r1', 'r2'])
      expect(q('pg-data')?.contains(document.activeElement)).toBeTrue()
    }

    // Annullato, lo stesso giorno si puo' scegliere di nuovo.
    await scegliData(new Date(2099, 0, 4))
    expect(q('pg-scarta-conferma')).not.toBeNull()
  })

  it('cambio data con correzioni: se si conferma l’anteprima si chiude e vale il giorno nuovo', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 0)
    await rispondi(valuta(), proposta())
    // Scritta a mano: il campo emette all'uscita, quando il focus e' gia' perso.
    const campo = q('pg-data')!.querySelector('input')!
    campo.focus()
    campo.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }))
    campo.value = '04/01/2099'
    campo.dispatchEvent(new Event('input', { bubbles: true }))
    campo.blur()
    await ridisegna()
    await clic('pg-scarta-conferma')

    http.expectNone(`${base}/proposta`)
    expect(q('pg-giro-m1')).toBeNull()
    expect(nelCampo()).toBe('04/01/2099')
    await clic('pg-proponi')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.body).toEqual({ data: '2099-01-04' })
    r.flush(proposta())
  })

  it('cambio data dopo uno «Sblocca» non confermato: chiede come all’uscita', async () => {
    await monta()
    const bloccata = tappa('r1', 1, { bloccata: true, motivoBlocco: 'MANUALE' })
    await proponi(proposta({ giri: [giro(1, [bloccata, tappa('r2', 2)])] }))
    const primaDelCambio = nelCampo()
    await clic('pg-sblocca-r1')
    await rispondi(http.expectOne(`${base}/proposta`), proposta())

    await scegliData(new Date(2099, 0, 4))
    expect(document.querySelector('.p-dialog')?.textContent).toContain('sblocchi')
    await clic('pg-scarta-indietro')
    await attendi(60)
    expect(nelCampo()).toBe(primaDelCambio)
    expect(q('pg-giro-m1')).not.toBeNull()

    // «Proponi giri» tiene lo sblocco: non c'e' niente da chiedere.
    await clic('pg-proponi')
    const r = http.expectOne(`${base}/proposta`)
    expect(r.request.body).toEqual({ data: DOMANI, sbloccati: ['r1'] })
    await rispondi(r, proposta())

    await scegliData(new Date(2099, 0, 4))
    await clic('pg-scarta-conferma')
    expect(q('pg-giro-m1')).toBeNull()
    await clic('pg-proponi')
    const nuova = http.expectOne(`${base}/proposta`)
    expect(nuova.request.body).toEqual({ data: '2099-01-04' })
    nuova.flush(proposta())
  })

  it('cambio data senza correzioni: nessuna domanda', async () => {
    await monta()
    await proponi()
    await scegliData(null)
    expect(q('pg-scarta-conferma')).toBeNull()
    expect(q('pg-giro-m1')).toBeNull()
    expect(bottone('pg-proponi').disabled).toBeTrue()
  })

  it('«Sposta in…» e trascinamento offrono solo mezzi del trasportatore del ritiro', async () => {
    await monta()
    const { mezziDisponibili } = proposta()
    await proponi(
      proposta({
        giri: [
          giro(1, [tappa('r1', 1)]),
          giro(2, [tappa('r3', 1, { trasportatoreId: 't2' })], { trasportatoreId: 't2' }),
        ],
        nonAssegnati: [fuori('r4', { trasportatoreId: 't3' })],
        mezziDisponibili: mezziDisponibili.map(m =>
          m.id === 'm2' ? { ...m, trasportatoreId: 't2' } : m
        ),
      })
    )
    const voci = () => fixture.componentInstance.vociSposta().map(v => v.label)
    await clic('pg-sposta-r1')
    expect(voci()).toEqual(['Nuovo giro con AA003BB', 'Non assegnati'])
    await clic('pg-sposta-r4')
    expect(voci()).toEqual(['Nessun mezzo del suo trasportatore'])
    expect(fixture.componentInstance.vociSposta()[0].disabled).toBeTrue()

    const liste = fixture.debugElement
      .queryAll(By.directive(CdkDropList))
      .map(l => l.injector.get(CdkDropList))
    const r1 = fixture.debugElement.query(By.directive(CdkDrag)).injector.get(CdkDrag)
    expect(liste.map(l => l.enterPredicate(r1, l))).toEqual([true, false, true])
    await sposta('r1', 'm2', 0)
    http.expectNone(`${base}/valuta`)
  })

  it('avvisi: autista in piu’ giri sulla colonna e avvisi generali in alto, senza fermare la conferma', async () => {
    await monta()
    await proponi(
      proposta({
        giri: [giro(1, [tappa('r1', 1)], { avvisi: ['AUTISTA_IN_PIU_GIRI'] })],
        avvisiGenerali: ['TRASPORTATORE_PRINCIPALE_ASSENTE'],
      })
    )
    expect(testo('pg-giro-m1')).toContain('L’autista è anche in un altro giro bloccato')
    expect(testo('pg-avvisi-generali')).toContain('manca la tua azienda')
    expect(bottone('pg-conferma').disabled).toBeFalse()
  })

  it('dopo una correzione la conferma usa le versioni dell’ultima risposta, 0 (FIR) compreso', async () => {
    await monta()
    await proponi()
    await sposta('r1', 'm2', 1)
    await rispondi(
      valuta(),
      proposta({
        giri: [
          giro(1, [tappa('r2', 1, { versione: 0, bloccata: true, motivoBlocco: 'FIR' })]),
          giro(2, [tappa('r3', 1, { versione: 8 }), tappa('r1', 2, { versione: 5 })]),
        ],
        nonAssegnati: [fuori('r4', { versione: 3 })],
      })
    )
    await clic('pg-conferma')
    const r = http.expectOne(`${base}/conferma`)
    expect(r.request.body.giri.map((g: { tappe: unknown }) => g.tappe)).toEqual([
      [{ ritiroId: 'r2', versione: 0 }],
      [
        { ritiroId: 'r3', versione: 8 },
        { ritiroId: 'r1', versione: 5 },
      ],
    ])
    expect(r.request.body.nonAssegnati).toEqual([{ ritiroId: 'r4', versione: 3 }])
    r.flush({ aggiornati: 1 })
  })

  it('giro tutto bloccato: l’autista si sceglie solo se verra’ salvato da qualche parte', async () => {
    await monta()
    const mano = { bloccata: true, motivoBlocco: 'MANUALE' } as const
    const conFir = { bloccata: true, motivoBlocco: 'FIR' } as const
    const salvato = { ...mano, autistaSalvato: true }
    const casi: Array<[string, TappaVista[], boolean]> = [
      ['a mano senza autista', [tappa('r1', 1, mano)], true],
      ['a mano con autista', [tappa('r1', 1, salvato)], false],
      ['solo FIR senza autista', [tappa('r1', 1, conFir)], false],
      ['misto', [tappa('r1', 1, conFir), tappa('r2', 2, salvato), tappa('r3', 3, mano)], true],
    ]
    for (const [caso, tappe, attivo] of casi) {
      await proponi(proposta({ giri: [giro(1, tappe)] }))
      expect(q<HTMLSelectElement>('pg-autista-m1')?.disabled).withContext(caso).toBe(!attivo)
      expect(q('pg-escludi-m1') !== null)
        .withContext(caso)
        .toBe(attivo)
      expect(testo('pg-giro-m1')).toContain(
        attivo ? 'aggiunge ordine e autista solo se mancano' : 'l’autista non si può cambiare'
      )
    }
  })

  it('i testi dei FIR incompleti, degli ordini impossibili e degli autisti diversi', async () => {
    await monta()
    const ferma = tappa('r1', 1, {
      bloccata: true,
      motivoBlocco: 'FIR',
      avvisi: ['FIR_SENZA_ORDINE_O_AUTISTA'],
    })
    await proponi(
      proposta({
        giri: [giro(1, [ferma, tappa('r2', 2)], { avvisi: ['AUTISTI_DIVERSI_NEI_BLOCCATI'] })],
        errori: [{ codice: 'ORDINE_BLOCCATO_IMPOSSIBILE', ritiroId: 'r2', automezzoId: 'm1' }],
      })
    )
    expect(testo('pg-tappa-r1')).toContain('l’autista potrebbe non vederlo')
    expect(testo('pg-tappa-r2')).toContain('spostale prima o dopo di lui')
    expect(document.body.textContent).toContain('alcuni ritiri hanno già un altro autista')
  })

  it('escludere un autista lo toglie da tutti i suoi giri, anche tutti bloccati', async () => {
    await monta()
    const autista = { id: 'u1', etichetta: 'Autista 1' }
    const ferma = tappa('r3', 1, { bloccata: true, motivoBlocco: 'FIR' })
    await proponi(proposta({ giri: [giro(1, [tappa('r1', 1)]), giro(2, [ferma], { autista })] }))
    await clic('pg-escludi-m1')
    const r = valuta()
    // Mandare un autista escluso darebbe l'errore AUTISTA_SCONOSCIUTO.
    expect(r.request.body.autistiEsclusi).toEqual(['u1'])
    expect(r.request.body.giri.map((g: { autistaId: unknown }) => g.autistaId)).toEqual([
      null,
      null,
    ])
    await rispondi(
      r,
      proposta({
        giri: [
          giro(1, [tappa('r1', 1)], { autista: null, avvisi: ['SENZA_AUTISTA'] }),
          giro(2, [ferma], { autista: null, avvisi: ['SENZA_AUTISTA'] }),
        ],
        autistiDisponibili: proposta().autistiDisponibili.filter(a => a.id !== 'u1'),
        errori: [{ codice: 'AUTISTA_MANCANTE', automezzoId: 'm1' }],
      })
    )
    expect(testo('pg-giro-m2')).toContain('Giro senza autista')
    expect(testo('pg-giro-m2')).not.toContain('L’autista non è disponibile')
  })

  it('dopo «Proponi giri» il risultato e’ annunciato e il focus torna al pulsante', async () => {
    await monta()
    for (const esito of ['ok', 'errore']) {
      await clic('pg-proponi')
      // Il browser toglie il focus al pulsante disabilitato durante l'attesa.
      ;(document.activeElement as HTMLElement | null)?.blur()
      const r = http.expectOne(`${base}/proposta`)
      if (esito === 'ok') {
        await rispondi(r, proposta())
        expect(testo('pg-annuncio')).toContain('Proposta pronta: 2 giri, 1 ritiro non assegnato.')
      } else {
        fixture.ngZone?.run(() => r.flush({}, { status: 500, statusText: 'KO' }))
        await ridisegna()
      }
      expect(document.activeElement).toBe(bottone('pg-proponi'))
    }
  })

  const conflitto = (): void => {
    fixture.ngZone?.run(() =>
      http
        .expectOne(`${base}/conferma`)
        .flush({ error: 'RITIRO_MODIFICATO' }, { status: 409, statusText: 'Conflict' })
    )
  }

  it('409 e poi proposta fallita: l’anteprima superata sparisce, gli autisti esclusi restano', async () => {
    await monta()
    await proponi()
    await clic('pg-escludi-m1')
    await rispondi(valuta(), proposta())
    await clic('pg-conferma')
    conflitto()
    await ridisegna()
    http.expectOne(`${base}/proposta`).flush({}, { status: 503, statusText: 'KO' })
    await ridisegna()

    expect(q('pg-giro-m1')).toBeNull()
    expect(q('pg-conferma')).toBeNull()
    expect(testo('pg-errore')).toContain('Impossibile proporre i giri.')
    expect(testo('pg-messaggio')).toContain('premi «Proponi giri»')
    expect(testo('pg-esclusi')).toContain('Autista 1')
    await clic('pg-riammetti-u1')
    http.expectNone(`${base}/valuta`)
    expect(q('pg-esclusi')).toBeNull()
  })

  it('se si esce durante la conferma l’esito arriva come toast, senza nuove proposte', async () => {
    await monta()
    await proponi()
    await clic('pg-conferma')
    fixture.destroy()
    conflitto()
    http.expectNone(`${base}/proposta`)
    expect(toast.error).toHaveBeenCalledOnceWith(jasmine.stringContaining('non confermati'))
  })

  it('uscita durante la conferma: anche gli altri errori e la riuscita sono un toast', async () => {
    for (const status of [400, 201]) {
      TestBed.resetTestingModule()
      await monta()
      await proponi()
      await clic('pg-conferma')
      fixture.destroy()
      const r = http.expectOne(`${base}/conferma`)
      if (status === 201) {
        r.flush({ aggiornati: 1 })
        expect(toast.success).toHaveBeenCalledOnceWith(jasmine.stringContaining('confermati'))
      } else {
        r.flush({ message: 'Manca l’autista.' }, { status, statusText: 'KO' })
        expect(toast.error).toHaveBeenCalledOnceWith(jasmine.stringContaining('Manca l’autista.'))
      }
    }
  })

  it('il dettaglio prende il focus senza scorrere via dalla tappa quando e’ di fianco', async () => {
    const vero = window.matchMedia.bind(window)
    let unaColonna = false
    spyOn(window, 'matchMedia').and.callFake(m =>
      m.includes('1024') ? ({ matches: unaColonna } as MediaQueryList) : vero(m)
    )
    await monta()
    await proponi()
    const focus = spyOn(HTMLElement.prototype, 'focus').and.callThrough()
    for (unaColonna of [false, true]) {
      focus.calls.reset()
      await clic('pg-dettagli-r3')
      expect(focus.calls.mostRecent().args).toEqual([{ preventScroll: !unaColonna }])
      expect(document.activeElement?.id).toBe('pg-dettaglio-titolo')
    }
  })

  it('nessun ritiro nel giorno: lo dice e non offre la conferma', async () => {
    await monta()
    await proponi(proposta({ giri: [], nonAssegnati: [] }))
    expect(testo('pg-vuota')).toContain('Nessun ritiro da pianificare')
    expect(q('pg-conferma')).toBeNull()
  })

  it('chi e’ in sola lettura non vede i comandi', async () => {
    await monta('VIEWER')
    expect(q('pg-proponi')).toBeNull()
    expect(testo('pg-sola-lettura')).toContain('permess')
  })
})
