import { TestBed } from '@angular/core/testing'
import {
  HttpClient,
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Router } from '@angular/router'
import { MessageService } from 'primeng/api'
import { finalize } from 'rxjs'
import { environment } from '../../../environments/environment'
import { CedenteSchedaComponent } from '../../features/fatturazione/impostazioni/cedente-scheda.component'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'
import { AuthService } from '../services/auth.service'
import { ScritturaBloccataService } from '../services/scrittura-bloccata.service'
import { authInterceptor } from './auth.interceptor'
import { scritturaBloccataInterceptor } from './scrittura-bloccata.interceptor'
import { RICARICA_PAGINA } from '../services/ricarica-pagina'
import { tenantInterceptor } from './tenant.interceptor'

const token = (sub: string, tenantId: string | null | undefined, giro = 1): string =>
  `x.${btoa(JSON.stringify({ sub, tenantId, role: 'ADMIN', giro }))}.y`

const BLOCCATA = '403 AZIENDA_CAMBIATA'

/** Scheda caricata con un utente e un'azienda, token (comune a tutte le schede) di un altro. */
describe('scritture con azienda o utente cambiati da un altra scheda', () => {
  const api = environment.apiUrl
  const urlRefresh = `${api}/auth/refresh`
  let http: HttpClient
  let backend: HttpTestingController
  let avviso: ScritturaBloccataService
  let mostra: jasmine.Spy
  let router: { url: string; navigate: jasmine.Spy }
  let finite: number

  const apriScheda = (accessToken: string | null): void => {
    if (accessToken) {
      localStorage.setItem('accessToken', accessToken)
      localStorage.setItem('refreshToken', 'refresh-1')
    }
    TestBed.inject(AuthService)
  }
  /** Quello che fa un'altra scheda: cambia solo il localStorage. */
  const altraScheda = (accessToken: string): void =>
    localStorage.setItem('accessToken', accessToken)

  /** Invia e raccoglie quello che arriva al chiamante. */
  const invia = (metodo: string, percorso: string, body: unknown = {}): string[] => {
    const eventi: string[] = []
    http.request(metodo, `${api}${percorso}`, { body }).subscribe({
      next: () => eventi.push('next'),
      error: (e: HttpErrorResponse) => eventi.push(`${e.status} ${e.error?.error ?? ''}`.trim()),
      complete: () => eventi.push('complete'),
    })
    return eventi
  }
  const bearer = (percorso: string): string | null => {
    const r = backend.expectOne(`${api}${percorso}`)
    r.flush({})
    return r.request.headers.get('Authorization')
  }

  beforeEach(() => {
    localStorage.clear()
    finite = 0
    router = { url: '/fir', navigate: jasmine.createSpy('navigate') }
    TestBed.configureTestingModule({
      providers: [
        // stesso ordine di app.config.ts; al posto del loading, un interceptor che conta le fini
        provideHttpClient(
          withInterceptors([
            scritturaBloccataInterceptor,
            (req, next) => next(req).pipe(finalize(() => finite++)),
            authInterceptor,
            tenantInterceptor,
          ])
        ),
        provideHttpClientTesting(),
        { provide: RICARICA_PAGINA, useValue: jasmine.createSpy('ricarica') },
        { provide: Router, useValue: router },
      ],
    })
    http = TestBed.inject(HttpClient)
    backend = TestBed.inject(HttpTestingController)
    avviso = TestBed.inject(ScritturaBloccataService)
    mostra = spyOn(avviso, 'mostra').and.callThrough()
  })

  afterEach(() => {
    backend.verify()
    localStorage.clear()
  })

  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    it(`${metodo}: con un'altra azienda non parte, e il chiamante lo sa`, () => {
      apriScheda(token('u', 'a'))
      altraScheda(token('u', 'b'))
      const eventi = invia(metodo, '/clienti/1')
      backend.expectNone(`${api}/clienti/1`)
      expect(eventi).toEqual([BLOCCATA])
      expect(avviso.visibile()).toBeTrue()
      // la rotella di caricamento si ferma
      expect(finite).toBe(1)
    })
  }

  it('con un altro utente della stessa azienda non parte', () => {
    apriScheda(token('u', 'a'))
    altraScheda(token('v', 'a'))
    invia('PUT', '/clienti/1')
    expect(avviso.visibile()).toBeTrue()
  })

  it('più richieste insieme: nessuna parte, ognuna riceve l errore', () => {
    apriScheda(token('u', 'a'))
    altraScheda(token('u', 'b'))
    const eventi = [invia('POST', '/fir'), invia('PUT', '/fir/1'), invia('DELETE', '/fir/2')]
    expect(eventi).toEqual([[BLOCCATA], [BLOCCATA], [BLOCCATA]])
    expect(avviso.visibile()).toBeTrue()
  })

  it('caricamento di file: non parte', () => {
    apriScheda(token('u', 'a'))
    altraScheda(token('u', 'b'))
    const corpo = new FormData()
    corpo.append('file', new Blob(['x']), 'x.pdf')
    expect(invia('POST', '/fir/1/copia', corpo)).toEqual([BLOCCATA])
    expect(avviso.visibile()).toBeTrue()
  })

  it('le letture partono con il token attuale', () => {
    apriScheda(token('u', 'a'))
    const b = token('u', 'b')
    altraScheda(b)
    invia('GET', '/clienti')
    expect(bearer('/clienti')).toBe(`Bearer ${b}`)
    expect(mostra).not.toHaveBeenCalled()
  })

  it('tornata l azienda di prima, si salva di nuovo', () => {
    const a = token('u', 'a')
    apriScheda(a)
    altraScheda(token('u', 'b'))
    invia('PUT', '/clienti/1')
    altraScheda(a)
    expect(invia('PUT', '/clienti/1')).toEqual([])
    expect(bearer('/clienti/1')).toBe(`Bearer ${a}`)
  })

  it('token rinnovato per la stessa azienda: non blocca', () => {
    apriScheda(token('u', 'a'))
    const rinnovato = token('u', 'a', 2)
    altraScheda(rinnovato)
    invia('PUT', '/clienti/1')
    expect(bearer('/clienti/1')).toBe(`Bearer ${rinnovato}`)
    expect(mostra).not.toHaveBeenCalled()
  })

  it('SUPER_ADMIN senza azienda: il rinnovo che scrive azienda vuota non blocca', () => {
    apriScheda(token('sa', null))
    altraScheda(token('sa', ''))
    invia('PUT', '/clienti/1')
    bearer('/clienti/1')
    expect(mostra).not.toHaveBeenCalled()
  })

  it('SUPER_ADMIN con il selettore: conta il token, non l azienda scelta', () => {
    apriScheda(token('sa', 'casa'))
    TestBed.inject(AdminTenantContextService).set('cliente', 'Cliente Srl')
    invia('PUT', '/clienti/1')
    bearer('/clienti/1')
    expect(mostra).not.toHaveBeenCalled()
  })

  it('impersonificazione avviata e finita in un altra scheda: bloccata, poi di nuovo libera', () => {
    const sa = token('sa', 'casa')
    apriScheda(sa)
    localStorage.setItem('wf_impersonator_token', sa)
    altraScheda(token('u', 'a'))
    invia('PUT', '/clienti/1')
    expect(avviso.visibile()).toBeTrue()
    avviso.chiudi()

    TestBed.inject(AuthService).ripristinaSessioneImpersonatore()
    invia('PUT', '/clienti/1')
    bearer('/clienti/1')
    expect(avviso.visibile()).toBeFalse()
  })

  it('cambio di azienda in questa scheda: la chiamata parte, le scritture della pagina vecchia no', () => {
    apriScheda(token('u', 'a'))
    invia('POST', '/me/switch-tenant', { tenantId: 'b' })
    bearer('/me/switch-tenant')
    // Da qui il layout ricarica la pagina, che riparte con la nuova azienda.
    TestBed.inject(AuthService).salvaTokenCambioAzienda({ accessToken: token('u', 'b') })
    invia('PUT', '/clienti/1')
    expect(avviso.visibile()).toBeTrue()
  })

  it('sessione scaduta e login con un altro utente nella stessa scheda: non blocca', () => {
    apriScheda(token('u', 'a'))
    const auth = TestBed.inject(AuthService)
    auth.clearSession()
    const b = token('v', 'b')
    auth.completeSpidLogin(b, 'refresh-2').subscribe()
    backend.expectOne(`${api}/auth/profile`).flush({ id: 'v' })
    invia('PUT', '/clienti/1')
    expect(bearer('/clienti/1')).toBe(`Bearer ${b}`)
    expect(mostra).not.toHaveBeenCalled()
  })

  it('login di sviluppo con un altro utente: non blocca', () => {
    apriScheda(token('u', 'a'))
    TestBed.inject(AuthService).login('v@example.com').subscribe()
    backend
      .expectOne(`${api}/auth/dev/login`)
      .flush({ accessToken: token('v', 'b'), refreshToken: 'r', user: { id: 'v' } })
    invia('PUT', '/clienti/1')
    bearer('/clienti/1')
    expect(mostra).not.toHaveBeenCalled()
  })

  it('sessione chiusa e riaperta da un altra scheda con un altro utente: il form rimasto non salva', () => {
    apriScheda(token('u', 'a'))
    localStorage.clear()
    altraScheda(token('v', 'b'))
    invia('PUT', '/clienti/1')
    expect(avviso.visibile()).toBeTrue()
  })

  it('scheda aperta senza sessione: vale il primo token che trova', () => {
    apriScheda(null)
    altraScheda(token('u', 'a'))
    invia('PUT', '/clienti/1')
    bearer('/clienti/1')
    altraScheda(token('u', 'b'))
    invia('PUT', '/clienti/2')
    expect(avviso.visibile()).toBeTrue()
  })

  it('401 e token nuovo di un altra azienda: la scrittura non si ripete e la sessione resta', () => {
    apriScheda(token('u', 'a'))
    const eventi = invia('PUT', '/clienti/1')
    backend.expectOne(`${api}/clienti/1`).flush(null, { status: 401, statusText: 'Unauthorized' })
    const b = token('u', 'b')
    backend.expectOne(urlRefresh).flush({ accessToken: b })
    backend.expectNone(`${api}/clienti/1`)
    expect(eventi).toEqual([BLOCCATA])
    expect(avviso.visibile()).toBeTrue()
    expect(localStorage.getItem('accessToken')).toBe(b)
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('401 e token nuovo della stessa azienda: la scrittura si ripete', () => {
    apriScheda(token('u', 'a'))
    const eventi = invia('PUT', '/clienti/1')
    backend.expectOne(`${api}/clienti/1`).flush(null, { status: 401, statusText: 'Unauthorized' })
    const a2 = token('u', 'a', 2)
    backend.expectOne(urlRefresh).flush({ accessToken: a2 })
    expect(bearer('/clienti/1')).toBe(`Bearer ${a2}`)
    expect(eventi).toEqual(['next', 'complete'])
    expect(mostra).not.toHaveBeenCalled()
  })

  for (const percorso of [
    '/auth/logout',
    '/me/switch-tenant',
    '/consultant/switch-tenant',
    '/push/sottoscrizione/annulla',
    '/ditte/cerca',
    '/legami-movimento/proposta',
    '/ritiri/stampa-fir',
    '/giri/proposta',
    '/giri/valuta',
    '/x/variazioni-prezzi/anteprima',
    '/x/variazioni-prezzi/istat/anteprima',
    '/export-contabile/teamsystem/mancanti',
    '/audit/reconstruct',
    '/audit/validate-chain',
  ]) {
    it(`esclusa: POST ${percorso}`, () => {
      apriScheda(token('u', 'a'))
      altraScheda(token('u', 'b'))
      invia('POST', percorso)
      bearer(percorso)
      expect(mostra).not.toHaveBeenCalled()
    })
  }

  for (const [metodo, percorso] of [
    ['POST', '/x/variazioni-prezzi'],
    ['POST', '/x/variazioni-prezzi/istat'],
    ['PUT', '/ditte/cerca'],
    ['POST', '/giri/conferma'],
    ['POST', '/giri/zone'],
    ['PUT', '/giri/coordinate/1'],
    ['POST', '/giri/coordinate/1/ricalcola'],
    ['POST', '/ditte/cerca/altro'],
    ['POST', '/altro/mancanti'],
    ['POST', '/admin/import/lotti/1/annulla/anteprima'],
    ['POST', '/admin/utenti/auth/reset'],
  ]) {
    it(`non esclusa: ${metodo} ${percorso}`, () => {
      apriScheda(token('u', 'a'))
      altraScheda(token('u', 'b'))
      invia(metodo, percorso)
      expect(avviso.visibile()).toBeTrue()
    })
  }
})

/** Il percorso intero in una pagina vera: blocco, ritorno all'azienda di prima, salvataggio. */
describe('scrittura bloccata in un form', () => {
  const api = environment.apiUrl
  afterEach(() => localStorage.clear())

  it('il pulsante torna libero e, tornata l azienda di prima, si salva', async () => {
    localStorage.clear()
    const a = token('u', 'a')
    localStorage.setItem('accessToken', a)
    TestBed.configureTestingModule({
      imports: [CedenteSchedaComponent],
      providers: [
        provideHttpClient(
          withInterceptors([scritturaBloccataInterceptor, authInterceptor, tenantInterceptor])
        ),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        MessageService,
        { provide: Router, useValue: { url: '/', navigate: jasmine.createSpy('navigate') } },
      ],
    })
    const backend = TestBed.inject(HttpTestingController)
    TestBed.inject(AuthService).caricaRuolo().subscribe()
    backend.expectOne(`${api}/me/company`).flush({ id: 'a', ruolo: 'ADMIN' })
    const fixture = TestBed.createComponent(CedenteSchedaComponent)
    fixture.detectChanges()
    const vista = {
      regimeFiscale: 'RF01',
      reaUfficio: null,
      capitaleSociale: null,
      socioUnico: null,
      statoLiquidazione: 'LN',
      registroIvaPredefinitoId: null,
      idTrasmittenteCodice: null,
      versione: 1,
      daTenant: {},
      completo: true,
      mancanti: [],
    }
    const urlCedente = (r: { url: string }): boolean => r.url.endsWith('/cedente-fatturazione')
    backend.expectOne(urlCedente).flush(vista)
    fixture.detectChanges()

    localStorage.setItem('accessToken', token('u', 'b'))
    fixture.componentInstance.salva()
    backend.expectNone(urlCedente)
    expect(fixture.componentInstance.inCorso()).toBeFalse()
    expect(fixture.componentInstance.errore()).toBe(
      "Non salvato: azienda o utente cambiati in un'altra scheda."
    )

    localStorage.setItem('accessToken', a)
    fixture.componentInstance.salva()
    const r = backend.expectOne(urlCedente)
    expect(r.request.method).toBe('PUT')
    expect(r.request.headers.get('Authorization')).toBe(`Bearer ${a}`)
    r.flush({ ...vista, versione: 2 })
    expect(fixture.componentInstance.cedente()?.versione).toBe(2)
    expect(fixture.componentInstance.errore()).toBeNull()
    fixture.destroy()
  })
})
