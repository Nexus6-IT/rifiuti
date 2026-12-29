import { NgFor } from '@angular/common'
import { Component, signal } from '@angular/core'
import {
  ComponentFixture,
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
} from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { Router, provideRouter } from '@angular/router'
import { DialogModule } from 'primeng/dialog'
import { FeatureFlagsService } from '../core/services/feature-flags.service'
import { PaginaNonCaricataService } from '../core/services/pagina-non-caricata'
import { GuidaContesto, Identita } from './contesto'
import { GuidaGuscioComponent } from './guida-guscio.component'
import { GuidaInvitoComponent } from './guida-invito.component'
import { GuidaPannelloComponent } from './guida-pannello.component'
import { GuidaPulsanteComponent } from './guida-pulsante.component'
import { GUIDA_REGISTRO, GuidaService } from './guida.service'
import { GuidaPagina, VoceRegistro } from './modello'
import { navigatoreAutomatico } from './navigatore'
import { CARICA_DRIVER, TourService } from './tour.service'

@Component({ standalone: true, template: '' })
class Vuota {}

@Component({
  standalone: true,
  imports: [DialogModule],
  template: `<p-dialog [(visible)]="aperto" [modal]="true" header="Modulo">
    <input id="spec-campo" />
  </p-dialog>`,
})
class ConDialog {
  aperto = true
}

/** Come il registro: un `*ngFor` senza `trackBy` su oggetti nuovi a ogni giro ricrea i nodi. */
@Component({
  standalone: true,
  imports: [NgFor],
  template: `<span *ngFor="let e of etichette()">{{ e.nome }}</span>`,
})
class ConOggettiNuovi {
  giri = 0
  private readonly ferme = [{ nome: 'x' }]
  etichette() {
    // Oltre il limite si ferma, altrimenti un ciclo bloccherebbe il browser dei test.
    return ++this.giri > 300 ? this.ferme : [{ nome: 'x' }]
  }
}

const scheda = (rotta: string, titolo: string): GuidaPagina => ({
  rotta,
  titolo,
  vociDiMenu: [],
  aCosaServe: 'Serve.',
  cosaVedi: [{ nome: 'Tabella', testo: 'Dati.' }],
  comeSiFa: [
    { titolo: `Per usare ${titolo}`, passi: ['Premi.'] },
    { titolo: `Per chiudere ${titolo}`, passi: ['Premi.'] },
  ],
  tour: [{ titolo: 'Uno', testo: 'Primo passo.' }],
  versione: 1,
})

const SCHEDE: GuidaPagina[] = [
  { ...scheda('/alfa', 'Alfa'), collegate: ['/beta'] },
  scheda('/beta', 'Beta'),
  scheda('/vietata', 'Gamma'),
  { ...scheda('/vuota', 'Delta'), tour: [{ ancora: 'spec.manca', titolo: 'x', testo: 'x' }] },
  { ...scheda('@guscio', 'Guscio'), rotta: '@guscio' },
  { ...scheda('/modulo', 'Epsilon'), modulo: 'spec' },
]
const VOCI: VoceRegistro[] = SCHEDE.map(s => ({ rotta: s.rotta, carica: async () => s }))

const pausa = (ms = 0) => new Promise(r => setTimeout(r, ms))

const assesta = async (f: ComponentFixture<unknown>) => {
  for (let i = 0; i < 4; i++) {
    f.detectChanges()
    await f.whenStable()
    await pausa()
  }
  f.detectChanges()
}

/** Il tour compare quando la libreria e' caricata: la prima volta non c'e' un tempo fisso. */
const compareIlTour = async () => {
  for (let i = 0; i < 200 && !document.querySelector('.driver-popover'); i++) await pausa(25)
  expect(document.querySelector('.driver-popover')).withContext('tour comparso').not.toBeNull()
}

const uno = <T extends HTMLElement = HTMLElement>(testid: string): T | null =>
  document.querySelector<T>(`[data-testid="${testid}"]`)

const tasto = (dove: EventTarget, tipo: 'keydown' | 'keyup', altro: KeyboardEventInit) =>
  dove.dispatchEvent(
    new KeyboardEvent(tipo, { bubbles: true, cancelable: true, ...altro } as KeyboardEventInit)
  )

const esc = (dove: EventTarget) => {
  const init = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 }
  tasto(dove, 'keydown', init)
  tasto(dove, 'keyup', init)
}

describe('guida: motore', () => {
  let identita: Identita
  const moduli = signal<string[]>([])
  let fixtures: ComponentFixture<unknown>[]

  const crea = <T>(tipo: new (...a: never[]) => T): ComponentFixture<T> => {
    const f = TestBed.createComponent(tipo as never) as ComponentFixture<T>
    fixtures.push(f as ComponentFixture<unknown>)
    return f
  }

  beforeEach(() => {
    identita = { utente: `motore-${Math.random()}`, azienda: 'a' }
    fixtures = []
    moduli.set([])
    TestBed.configureTestingModule({
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: [
        provideRouter([
          { path: 'alfa', component: Vuota },
          { path: 'beta', component: Vuota },
          { path: 'vuota', component: Vuota },
          { path: 'vietata', canActivate: [() => false], component: Vuota },
          { path: 'modulo', component: Vuota },
        ]),
        provideNoopAnimations(),
        { provide: GUIDA_REGISTRO, useValue: VOCI },
        { provide: navigatoreAutomatico, useValue: () => false },
        { provide: FeatureFlagsService, useValue: { loaded: signal(false) } },
        {
          provide: GuidaContesto,
          useValue: {
            ruolo: () => 'ADMIN',
            haModulo: (m: string) => moduli().includes(m),
            moduli: () => moduli().join(),
            identita: () => identita,
            animazioniRidotte: () => true,
          },
        },
      ],
    })
  })

  afterEach(() => {
    TestBed.inject(TourService).chiudi()
    fixtures.forEach(f => {
      f.destroy()
      ;(f.nativeElement as HTMLElement).remove()
    })
    localStorage.removeItem(`wasteflow.guida.${identita.utente}.a`)
  })

  const guida = () => TestBed.inject(GuidaService)
  const router = () => TestBed.inject(Router)

  const apriPannello = async (url = '/alfa') => {
    await router().navigateByUrl(url)
    const f = crea(GuidaPannelloComponent)
    guida().apriSu()
    await assesta(f)
    return f
  }

  const cerca = async (f: ComponentFixture<unknown>, testo: string) => {
    const campo = uno<HTMLInputElement>('guida-cerca')!
    campo.value = testo
    campo.dispatchEvent(new Event('input'))
    await assesta(f)
  }

  /**
   * `createComponent` toglie dal documento le radici dei test precedenti: con due componenti
   * insieme quella del dialog va rimessa.
   */
  const rimetti = (f: ComponentFixture<unknown>) => document.body.append(f.nativeElement)

  const risultato = (testo: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="guida-risultato"]')
    ).find(b => b.textContent?.includes(testo))!

  it('Esc chiude la guida e lascia aperto il dialog sottostante', async () => {
    const dialog = crea(ConDialog)
    await assesta(dialog)
    const pannello = await apriPannello()
    rimetti(dialog)
    esc(document.getElementById('spec-campo')!)
    await assesta(pannello)
    await assesta(dialog)
    expect(guida().aperta()).toBeFalse()
    expect(dialog.componentInstance.aperto).toBeTrue()
    // A pannello chiuso il listener non c'e' piu': Esc torna al dialog.
    esc(document.getElementById('spec-campo')!)
    await assesta(dialog)
    expect(dialog.componentInstance.aperto).toBeFalse()
  })

  it('aperto accanto a una pagina che ricrea i nodi a ogni giro, non la manda in ciclo', async () => {
    const pagina = crea(ConOggettiNuovi)
    pagina.autoDetectChanges()
    const f = await apriPannello()
    rimetti(pagina)
    pagina.componentInstance.giri = 0
    pagina.ngZone!.run(() => undefined)
    await pausa(50)
    await assesta(f)
    expect(pagina.componentInstance.giri).toBeLessThan(100)
  })

  it('un dialog aperto dopo il pannello disabilita «Vai alla schermata»', async () => {
    const f = await apriPannello()
    await cerca(f, 'Beta')
    risultato('Per usare Beta').click()
    await assesta(f)
    const vai = () => uno<HTMLButtonElement>('guida-vai')!
    expect(vai().disabled).toBeFalse()
    const maschera = document.createElement('div')
    maschera.className = 'p-dialog-mask p-component-overlay'
    document.body.append(maschera)
    await assesta(f)
    expect(vai().disabled).toBeTrue()
    maschera.remove()
    await assesta(f)
    expect(vai().disabled).toBeFalse()
  })

  it('una scheda collegata si legge dall inizio, col cursore sul titolo', async () => {
    const f = await apriPannello()
    const collegata = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.guida-drawer .guida-link')
    ).find(b => b.textContent?.trim() === 'Beta')!
    collegata.focus()
    collegata.click()
    await assesta(f)
    expect(document.activeElement).toBe(uno('guida-titolo'))
    uno('guida-torna')!.click()
    await assesta(f)
    expect(document.activeElement).toBe(uno('guida-titolo'))
  })

  it('alla riapertura la procedura richiesta prima non resta aperta', async () => {
    const f = await apriPannello()
    guida().apriSu(1)
    await assesta(f)
    guida().aperta.set(false)
    await assesta(f)
    guida().aperta.set(true)
    await assesta(f)
    expect(guida().proceduraRichiesta()).toBeNull()
  })

  it('svuotare una ricerca fallita toglie l errore', async () => {
    const f = await apriPannello()
    const spia = spyOn(guida(), 'cerca').and.rejectWith(new Error('chunk'))
    await cerca(f, 'Beta')
    expect(uno('guida-errore')).not.toBeNull()
    spia.and.callThrough()
    await cerca(f, '')
    expect(uno('guida-errore')).toBeNull()
    expect(uno('guida-titolo')!.textContent).toContain('Alfa')
  })

  const procedura = (titolo: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('.guida-procedura summary')).find(
      e => e.textContent?.trim() === titolo
    )!

  it('se la scheda di un altra schermata non si carica, non dice che non esiste', async () => {
    const f = await apriPannello()
    const spia = spyOn(guida(), 'schedaPer').and.rejectWith(new Error('chunk'))
    await router().navigateByUrl('/beta')
    await assesta(f)
    expect(uno('guida-errore')).not.toBeNull()
    await cerca(f, 'Beta')
    await cerca(f, '')
    expect(uno('guida-errore')).not.toBeNull()
    expect(uno('guida-senza-scheda')).toBeNull()
    // Svuotando la ricerca si riprova: appena il file arriva, la scheda compare.
    spia.and.callThrough()
    await cerca(f, 'Beta')
    await cerca(f, '')
    expect(uno('guida-errore')).toBeNull()
    expect(uno('guida-titolo')!.textContent).toContain('Beta')
  })

  for (const [quale, titolo] of [
    ['di questa schermata', 'Alfa'],
    ['di un altra schermata', 'Beta'],
  ]) {
    it(`la procedura cercata ${quale} si porta in vista col cursore`, async () => {
      const f = await apriPannello()
      f.autoDetectChanges()
      await cerca(f, titolo)
      const scorri = spyOn(Element.prototype, 'scrollIntoView')
      risultato(`Per chiudere ${titolo}`).click()
      await assesta(f)
      const attesa = procedura(`Per chiudere ${titolo}`)
      expect(document.activeElement).toBe(attesa)
      expect(scorri.calls.mostRecent().object).toBe(attesa.parentElement!)
    })
  }

  it('«Vai alla schermata» porta in vista la procedura scelta', async () => {
    const f = await apriPannello()
    f.autoDetectChanges()
    await cerca(f, 'Beta')
    risultato('Per chiudere Beta').click()
    await assesta(f)
    uno('guida-vai')!.click()
    await assesta(f)
    expect(router().url).toBe('/beta')
    expect(document.activeElement).toBe(procedura('Per chiudere Beta'))
  })

  it('i moduli che arrivano dopo aggiornano il pannello aperto, il pallino e l invito', async () => {
    const f = await apriPannello('/modulo')
    const pulsante = crea(GuidaPulsanteComponent)
    rimetti(f)
    await assesta(pulsante)
    expect(uno('guida-senza-scheda')).not.toBeNull()
    moduli.set(['spec'])
    await assesta(f)
    await assesta(pulsante)
    expect(uno('guida-titolo')?.textContent).toContain('Epsilon')
    expect(uno('guida-senza-scheda')).toBeNull()

    guida().aperta.set(false)
    moduli.set([])
    localStorage.removeItem(`wasteflow.guida.${identita.utente}.a`)
    const invito = crea(GuidaInvitoComponent)
    await assesta(invito)
    expect((invito.nativeElement as HTMLElement).textContent).not.toContain('Prima volta')
    moduli.set(['spec'])
    await assesta(invito)
    await assesta(pulsante)
    expect((invito.nativeElement as HTMLElement).textContent).toContain('Prima volta')
    expect((pulsante.nativeElement as HTMLElement).innerHTML).toContain('guida-nuovo')
  })

  it('gli stessi moduli riletti non fanno perdere la scheda scelta', async () => {
    moduli.set(['spec'])
    const f = await apriPannello()
    await cerca(f, 'Beta')
    risultato('Per chiudere Beta').click()
    await assesta(f)
    moduli.set(['spec'])
    await assesta(f)
    expect(uno('guida-titolo')!.textContent).toContain('Beta')
  })

  it('una scheda scelta si legge nel pannello, senza cambiare pagina', async () => {
    const f = await apriPannello()
    await cerca(f, 'Beta')
    risultato('Per chiudere Beta').click()
    await assesta(f)
    expect(router().url).toBe('/alfa')
    expect(uno('guida-titolo')!.textContent).toContain('Beta')
    expect(uno('guida-mostrami')).toBeNull()
    expect(document.querySelectorAll<HTMLDetailsElement>('.guida-procedura')[1].open).toBeTrue()

    uno('guida-torna')!.click()
    await assesta(f)
    expect(uno('guida-titolo')!.textContent).toContain('Alfa')
    expect(uno('guida-mostrami')).not.toBeNull()

    uno('guida-collegata')!.click()
    await assesta(f)
    expect(router().url).toBe('/alfa')
    uno('guida-vai')!.click()
    await assesta(f)
    expect(router().url).toBe('/beta')
    expect(uno('guida-titolo')!.textContent).toContain('Beta')
    expect(uno('guida-vai')).toBeNull()
  })

  it('con un dialog modale aperto non si cambia schermata', async () => {
    const dialog = crea(ConDialog)
    await assesta(dialog)
    const f = await apriPannello()
    rimetti(dialog)
    uno('guida-collegata')!.click()
    await assesta(f)
    expect(uno<HTMLButtonElement>('guida-vai')!.disabled).toBeTrue()
    expect(uno('guida-dialogo-nota')).not.toBeNull()
    dialog.componentInstance.aperto = false
    await assesta(dialog)
    await assesta(f)
    expect(uno<HTMLButtonElement>('guida-vai')!.disabled).toBeFalse()
  })

  it('la procedura non resta per la pagina dopo, ne per una navigazione fallita', async () => {
    const f = await apriPannello()
    guida().apriSu(1)
    await router().navigateByUrl('/beta')
    expect(guida().proceduraRichiesta()).toBeNull()

    await cerca(f, 'Gamma')
    risultato('Per chiudere Gamma').click()
    await assesta(f)
    uno('guida-vai')!.click()
    await assesta(f)
    expect(router().url).toBe('/beta')
    expect(guida().proceduraRichiesta()).toBeNull()
  })

  it('il cursore va sulla ricerca e torna al punto di partenza', async () => {
    const partenza = document.createElement('button')
    document.body.append(partenza)
    partenza.focus()
    const f = await apriPannello()
    expect(document.activeElement).toBe(uno('guida-cerca'))
    guida().aperta.set(false)
    await assesta(f)
    expect(document.activeElement).toBe(partenza)
    partenza.remove()
  })

  it('il numero di risultati e annunciato', async () => {
    const f = await apriPannello()
    const annuncio = uno('guida-annuncio')!
    expect(annuncio.getAttribute('aria-live')).toBe('polite')
    await cerca(f, 'Beta')
    expect(annuncio.textContent).toMatch(/\d+ risultat/)
    await cerca(f, 'zzzzz')
    expect(annuncio.textContent).toContain('Nessun risultato')
  })

  it('«Mostrami dove» senza passi visibili lo dice', async () => {
    const f = await apriPannello('/vuota')
    uno('guida-mostrami')!.click()
    await assesta(f)
    expect(guida().aperta()).toBeTrue()
    expect(uno('guida-avviso')!.textContent).toContain('non')
  })

  it('«Mostrami dove» con il chunk dei tour mancante mostra un messaggio', async () => {
    TestBed.overrideProvider(CARICA_DRIVER, {
      useValue: () => Promise.reject(new Error('chunk')),
    })
    const f = await apriPannello()
    uno('guida-mostrami')!.click()
    await assesta(f)
    expect(guida().aperta()).toBeTrue()
    expect(uno('guida-avviso')!.textContent).toContain('Ricarica')
  })

  it('il pannello non caricato mostra un errore', async () => {
    const f = crea(GuidaGuscioComponent)
    guida().apriSu()
    await assesta(f)
    const [blocco] = await f.getDeferBlocks()
    await blocco.render(DeferBlockState.Error)
    const host = f.nativeElement as HTMLElement
    expect(host.textContent).toContain('non è disponibile')
    const ricarica = Array.from(host.querySelectorAll('button')).find(
      b => b.textContent?.trim() === 'Ricarica'
    )
    ricarica!.click()
    expect(TestBed.inject(PaginaNonCaricataService).richiesta()).toEqual({ puoRestare: true })
  })

  it('il tour blocca il contenuto evidenziato e si chiude se si cambia pagina', async () => {
    const vero = await import('driver.js')
    let config: Parameters<typeof vero.driver>[0]
    TestBed.overrideProvider(CARICA_DRIVER, {
      useValue: async () => ({
        ...vero,
        driver: ((c: typeof config) => vero.driver((config = c))) as typeof vero.driver,
      }),
    })
    await router().navigateByUrl('/alfa')
    const esito = TestBed.inject(TourService).avvia(SCHEDE[0].tour!)
    await compareIlTour()
    expect(config?.disableActiveInteraction).toBeTrue()
    await router().navigateByUrl('/beta')
    expect(await esito).toBe('chiuso')
    expect(document.querySelector('.driver-popover')).toBeNull()
  })

  it('Esc durante il tour non chiude il dialog sottostante', async () => {
    const dialog = crea(ConDialog)
    await assesta(dialog)
    const esito = TestBed.inject(TourService).avvia(SCHEDE[0].tour!)
    await compareIlTour()
    esc(document.querySelector('.driver-popover')!)
    expect(await esito).toBe('chiuso')
    await assesta(dialog)
    expect(dialog.componentInstance.aperto).toBeTrue()
  })

  it('F1 tenuto premuto non fa niente; F1 chiude il tour e apre il pannello', async () => {
    const f = crea(GuidaGuscioComponent)
    await assesta(f)
    tasto(document.body, 'keydown', { key: 'F1', repeat: true })
    expect(guida().aperta()).toBeFalse()
    const esito = TestBed.inject(TourService).avvia(SCHEDE[0].tour!)
    await compareIlTour()
    tasto(document.body, 'keydown', { key: 'F1' })
    expect(guida().aperta()).toBeTrue()
    expect(await esito).toBe('chiuso')
  })

  it('aprire il pannello col pulsante chiude il tour in corso', async () => {
    const f = crea(GuidaGuscioComponent)
    await assesta(f)
    const esito = TestBed.inject(TourService).avvia(SCHEDE[0].tour!)
    await compareIlTour()
    guida().aperta.set(true)
    await assesta(f)
    expect(await esito).toBe('chiuso')
  })

  it('alla distruzione del guscio il pannello si chiude', async () => {
    const f = crea(GuidaGuscioComponent)
    guida().apriSu(1)
    f.destroy()
    expect(guida().aperta()).toBeFalse()
    expect(guida().proceduraRichiesta()).toBeNull()
  })

  it('un tour annullato durante il caricamento non risulta fatto', async () => {
    let sblocca!: () => void
    const attesa = new Promise<void>(r => (sblocca = r))
    TestBed.overrideProvider(CARICA_DRIVER, {
      useValue: async () => {
        await attesa
        return await import('driver.js')
      },
    })
    const f = crea(GuidaGuscioComponent)
    const giro = f.componentInstance.avviaTourGuscio()
    await pausa()
    TestBed.inject(TourService).chiudi()
    sblocca()
    await giro
    expect(guida().stato().tourFatto('@guscio', 1)).toBeFalse()
  })

  it('il giro del guscio con il chunk mancante non fallisce e non risulta fatto', async () => {
    TestBed.overrideProvider(CARICA_DRIVER, {
      useValue: () => Promise.reject(new Error('chunk')),
    })
    const f = crea(GuidaGuscioComponent)
    await expectAsync(f.componentInstance.avviaTourGuscio()).toBeResolved()
    expect(guida().stato().tourFatto('@guscio', 1)).toBeFalse()
  })

  it('chiudere l invito spegne il pallino del pulsante', async () => {
    await router().navigateByUrl('/alfa')
    const pulsante = crea(GuidaPulsanteComponent)
    const invito = crea(GuidaInvitoComponent)
    await assesta(pulsante)
    await assesta(invito)
    const el = pulsante.nativeElement as HTMLElement
    expect(el.querySelector('[data-testid="guida-nuovo"]')).not.toBeNull()
    ;(invito.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.guida-invito-chiudi')!
      .click()
    await assesta(pulsante)
    expect(el.querySelector('[data-testid="guida-nuovo"]')).toBeNull()
  })

  it('il popover dei tour ha un anello di focus e colori del tema', async () => {
    crea(GuidaGuscioComponent).detectChanges() // carica gli stili globali della guida
    const esito = TestBed.inject(TourService).avvia(SCHEDE[0].tour!)
    await compareIlTour()
    for (const classe of ['close', 'next']) {
      const pulsante = document.querySelector<HTMLElement>(`.driver-popover-${classe}-btn`)!
      pulsante.focus()
      const stile = getComputedStyle(pulsante)
      expect(stile.outlineStyle).withContext(classe).toBe('solid')
      expect(stile.color).withContext(classe).not.toBe('rgb(45, 45, 45)')
      expect(stile.backgroundColor).withContext(classe).not.toBe('rgb(247, 247, 247)')
    }
    TestBed.inject(TourService).chiudi()
    await esito
  })
})
