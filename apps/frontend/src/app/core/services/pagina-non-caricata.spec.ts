import { Component, ErrorHandler, NgZone } from '@angular/core'
import { Location } from '@angular/common'
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Router, provideRouter } from '@angular/router'
import { MessageService } from 'primeng/api'
import { AppComponent } from '../../app.component'
import { AuthService } from './auth.service'
import { GlobalErrorHandler } from './error-handler.service'
import {
  FINESTRA_TENTATIVO_MS,
  PaginaNonCaricataService,
  SERVER_RAGGIUNGIBILE,
  pezzoNonCaricato,
} from './pagina-non-caricata'
import { RICARICA_PAGINA } from './ricarica-pagina'
import { ScrittureInVolo } from './scritture-in-volo'

@Component({ standalone: true, template: 'pagina' })
class Pagina {}

const mancante = (): Error =>
  Object.assign(new Error('Loading chunk 42 failed.\n(error: https://x/42.abc.js)'), {
    name: 'ChunkLoadError',
  })

describe('Pagina non caricata', () => {
  let ricarica: jasmine.Spy
  let toast: jasmine.Spy
  let puoUscire: jasmine.Spy
  let raggiungibile: boolean | Promise<boolean>
  let verificaImpossibile: boolean
  let router: Router
  let f: ComponentFixture<AppComponent>

  /** L'app vera (guscio e gestore globale); `adesso` e' l'indirizzo con cui si apre. */
  function avvia(adesso?: string): void {
    ricarica = jasmine.createSpy('ricarica')
    puoUscire = jasmine.createSpy('puoUscire').and.returnValue(true)
    spyOn(console, 'error')
    TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([
          { path: 'casa', component: Pagina },
          { path: 'modulo', component: Pagina, canDeactivate: [() => puoUscire()] },
          { path: 'pagina', loadComponent: () => Promise.reject(mancante()) },
          { path: 'gruppo', loadChildren: () => Promise.reject(mancante()) },
          { path: 'rotta', loadComponent: () => Promise.reject(new Error('altro guasto')) },
        ]),
        MessageService,
        { provide: AuthService, useValue: {} },
        { provide: RICARICA_PAGINA, useValue: ricarica },
        {
          provide: SERVER_RAGGIUNGIBILE,
          useValue: () => {
            if (verificaImpossibile) throw new TypeError('AbortSignal.timeout is not a function')
            return Promise.resolve(raggiungibile)
          },
        },
        { provide: ErrorHandler, useClass: GlobalErrorHandler },
      ],
    })
    router = TestBed.inject(Router)
    toast = spyOn(TestBed.inject(MessageService), 'add')
    f = TestBed.createComponent(AppComponent)
    if (adesso) TestBed.inject(Location).go(adesso)
  }

  /** Come un clic nel menu: nessuno raccoglie l'errore, che arriva al gestore globale. */
  function vai(url: string, state?: Record<string, unknown>): void {
    router.navigateByUrl(url, { state }).catch(e => TestBed.inject(ErrorHandler).handleError(e))
    aggiorna()
  }
  function aggiorna(): void {
    tick()
    f.detectChanges()
    tick(1000)
    f.detectChanges()
  }
  const testo = (): string => document.body.querySelector('.p-dialog')?.textContent ?? ''
  const pulsante = (id: string): HTMLButtonElement | null =>
    document.body.querySelector(`[data-testid="${id}"] button`)
  const chiudi = (): void => {
    f.destroy()
    tick(1000)
  }

  beforeEach(() => {
    sessionStorage.clear()
    raggiungibile = true
    verificaImpossibile = false
  })
  afterEach(() => sessionStorage.clear())

  for (const url of ['/pagina', '/gruppo?x=1']) {
    it(`${url}: si carica per intero la pagina di arrivo, senza messaggi`, fakeAsync(() => {
      avvia()
      vai('/casa')
      vai(url)
      expect(ricarica).toHaveBeenCalledOnceWith(url)
      expect(testo()).toBe('')
      expect(toast).not.toHaveBeenCalled()
      chiudi()
    }))
  }

  it('fallisce ancora: nessun ciclo, messaggio in italiano e «Ricarica» sulla pagina di arrivo', fakeAsync(() => {
    avvia()
    vai('/casa')
    vai('/pagina')
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledTimes(1)
    expect(testo()).toContain('Non è stato possibile caricare')
    expect(testo()).toContain('modifiche non salvate')
    expect(testo()).not.toContain('chunk')
    expect(toast).not.toHaveBeenCalled()

    pulsante('pnc-resta')!.click()
    aggiorna()
    expect(testo()).toBe('')
    vai('/pagina')
    pulsante('pnc-ricarica')!.click()
    expect(ricarica.calls.allArgs()).toEqual([['/pagina'], ['/pagina']])
    chiudi()
  }))

  it('un altro indirizzo ha il suo tentativo; lo stesso di nuovo solo a finestra passata', fakeAsync(() => {
    avvia()
    vai('/casa')
    vai('/pagina')
    vai('/gruppo')
    expect(ricarica).toHaveBeenCalledTimes(2)
    tick(FINESTRA_TENTATIVO_MS)
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledTimes(3)
    chiudi()
  }))

  it('file appeso: webpack rinuncia dopo 120 s, e il secondo errore mostra il messaggio', fakeAsync(() => {
    avvia()
    vai('/casa')
    vai('/pagina')
    tick(121_000)
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledTimes(1)
    expect(testo()).toContain('Non è stato possibile caricare')
    chiudi()
  }))

  it('dati passati alla pagina di arrivo: ricaricando si perdono, quindi si chiede', fakeAsync(() => {
    avvia()
    vai('/casa')
    vai('/pagina', { precompila: { nome: 'Ditta' } })
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toContain('Non è stato possibile caricare')
    chiudi()
  }))

  it('verifica del server impossibile (browser vecchio): messaggio in italiano', fakeAsync(() => {
    verificaImpossibile = true
    avvia()
    vai('/casa')
    vai('/pagina')
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toContain('Non è stato possibile caricare')
    chiudi()
  }))

  it('all apertura si torna sull indirizzo chiesto; se fallisce ancora non propone di restare', fakeAsync(() => {
    avvia('/pagina#token=segreto')
    vai('/pagina#token=segreto')
    expect(ricarica).toHaveBeenCalledOnceWith('/pagina#token=segreto')
    // Il router ha riportato la barra su «/»: assegnare l'indirizzo carica davvero la pagina.
    expect(TestBed.inject(Location).path(true)).toBe('')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('segreto')
    vai('/pagina#token=segreto')
    expect(ricarica).toHaveBeenCalledTimes(1)
    expect(pulsante('pnc-ricarica')).not.toBeNull()
    expect(pulsante('pnc-resta')).toBeNull()
    chiudi()
  }))

  it('server irraggiungibile: si resta nell app col messaggio', fakeAsync(() => {
    raggiungibile = false
    avvia()
    vai('/casa')
    vai('/pagina')
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toContain('Non è stato possibile caricare')
    chiudi()
  }))

  it('server irraggiungibile: nessun tentativo segnato, la volta dopo si ricarica da sola', fakeAsync(() => {
    raggiungibile = false
    avvia()
    vai('/casa')
    vai('/pagina')
    raggiungibile = true
    pulsante('pnc-resta')!.click()
    aggiorna()
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledOnceWith('/pagina')
    chiudi()
  }))

  it('andati altrove durante la verifica: nessun tentativo segnato per quell indirizzo', fakeAsync(() => {
    let rispondi!: (v: boolean) => void
    raggiungibile = new Promise<boolean>(r => (rispondi = r))
    avvia()
    vai('/casa')
    vai('/pagina')
    vai('/modulo')
    rispondi(true)
    aggiorna()
    raggiungibile = true
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledOnceWith('/pagina')
    chiudi()
  }))

  it('scrittura in volo: non si ricarica da soli, si chiede; finita quella si ricarica', fakeAsync(() => {
    avvia()
    vai('/casa')
    const scritture = TestBed.inject(ScrittureInVolo)
    scritture.quante = 1
    vai('/pagina')
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toContain('Non è stato possibile caricare')
    expect(testo()).toContain('Un salvataggio è in corso: attendi')
    expect(testo()).not.toContain('modifiche non salvate')

    scritture.quante = 0
    aggiorna()
    expect(testo()).not.toContain('salvataggio è in corso')
    expect(testo()).toContain('modifiche non salvate')
    expect(ricarica).not.toHaveBeenCalled()
    pulsante('pnc-resta')!.click()
    aggiorna()
    vai('/pagina')
    expect(ricarica).toHaveBeenCalledOnceWith('/pagina')
    chiudi()
  }))

  it('andati altrove durante la verifica: niente ricarica', fakeAsync(() => {
    let rispondi!: (v: boolean) => void
    raggiungibile = new Promise<boolean>(r => (rispondi = r))
    avvia()
    vai('/casa')
    vai('/pagina')
    vai('/modulo')
    rispondi(true)
    aggiorna()
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toBe('')
    chiudi()
  }))

  it('modifiche in corso: la pagina ha gia chiesto, il gruppo di rotte no e quindi si chiede', fakeAsync(() => {
    avvia()
    vai('/modulo')
    vai('/pagina')
    expect(puoUscire).toHaveBeenCalledTimes(1)
    expect(ricarica).toHaveBeenCalledOnceWith('/pagina')

    vai('/gruppo')
    expect(puoUscire).toHaveBeenCalledTimes(1)
    expect(ricarica).toHaveBeenCalledTimes(1)
    expect(testo()).toContain('modifiche non salvate')
    pulsante('pnc-ricarica')!.click()
    expect(ricarica).toHaveBeenCalledWith('/gruppo')
    chiudi()
  }))

  it('uscita rifiutata: nessun caricamento', fakeAsync(() => {
    avvia()
    vai('/modulo')
    puoUscire.and.returnValue(false)
    vai('/pagina')
    expect(ricarica).not.toHaveBeenCalled()
    expect(testo()).toBe('')
    chiudi()
  }))

  it('fuori dalla navigazione: solo il messaggio, e «Ricarica» vale per la pagina attuale', fakeAsync(() => {
    avvia()
    vai('/casa')
    const errore = Object.assign(new Error('Uncaught (in promise)'), { rejection: mancante() })
    // Il gestore globale gira fuori dalla zona di Angular.
    TestBed.inject(NgZone).runOutsideAngular(() => {
      TestBed.inject(ErrorHandler).handleError(errore)
    })
    aggiorna()
    expect(ricarica).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(testo()).toContain('Non è stato possibile caricare')
    pulsante('pnc-ricarica')!.click()
    expect(ricarica).toHaveBeenCalledOnceWith(undefined)
    chiudi()
  }))

  it('un altro errore resta com era', fakeAsync(() => {
    avvia()
    vai('/casa')
    vai('/rotta')
    expect(ricarica).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(TestBed.inject(PaginaNonCaricataService).richiesta()).toBeNull()
    chiudi()
  }))

  it('riconosce gli errori di webpack e dei vari browser', () => {
    for (const messaggio of [
      'Loading chunk features_fir failed.',
      'Loading CSS chunk 3 failed.',
      'Failed to fetch dynamically imported module: https://x/a.js',
      'error loading dynamically imported module: https://x/a.js',
      'Importing a module script failed.',
    ]) {
      expect(pezzoNonCaricato(new Error(messaggio)))
        .withContext(messaggio)
        .toBeTrue()
    }
    expect(pezzoNonCaricato(mancante())).toBeTrue()
    for (const altro of [new Error('altro'), null, undefined, 'testo'])
      expect(pezzoNonCaricato(altro)).toBeFalse()
  })
})
