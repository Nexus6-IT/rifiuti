import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideNoopAnimations } from '@angular/platform-browser/animations'
import { provideRouter } from '@angular/router'
import { FeatureFlagsService } from '../core/services/feature-flags.service'
import { GuidaContesto, Identita } from './contesto'
import { filtraScheda } from './filtro'
import { GuidaGuscioComponent } from './guida-guscio.component'
import { GuidaInvitoComponent } from './guida-invito.component'
import { GuidaPannelloComponent } from './guida-pannello.component'
import { GuidaPulsanteComponent } from './guida-pulsante.component'
import { GUIDA_REGISTRO, GuidaService } from './guida.service'
import { GuidaPagina, RuoloGuida, VoceRegistro } from './modello'
import { navigatoreAutomatico } from './navigatore'
import { trovaVoce } from './registro-rotte'
import { cercaNelleSchede } from './ricerca'
import { StatoGuida } from './stato-guida'
import { inHtmlSicuro, spezzaGrassetto } from './testo'
import { CARICA_DRIVER, TourService, inPassiDriver } from './tour.service'

const scheda = (altro: Partial<GuidaPagina> = {}): GuidaPagina => ({
  rotta: '/produttori',
  titolo: 'Produttori',
  vociDiMenu: ['Produttori'],
  aCosaServe: "L'elenco dei **produttori**.",
  cosaVedi: [{ nome: 'Tabella', testo: 'I produttori.' }],
  comeSiFa: [
    { titolo: 'Per cercare un produttore', passi: ['Scrivi il nome.'] },
    { titolo: 'Per creare un produttore', ruoli: ['ADMIN'], passi: ['Premi **Nuovo**.'] },
  ],
  versione: 1,
  ...altro,
})

const contesto = (ruolo: RuoloGuida | null, moduli: string[] = []) => ({
  ruolo: () => ruolo,
  haModulo: (m: string) => moduli.includes(m),
})

describe('guida: logica', () => {
  it('filtra per ruolo e modulo senza modificare l originale', () => {
    const originale = scheda({ modulo: 'anagrafiche' })
    expect(filtraScheda(originale, contesto('ADMIN'))).toBeNull()
    expect(filtraScheda(originale, contesto('VIEWER', ['anagrafiche']))!.comeSiFa.length).toBe(1)
    expect(filtraScheda(originale, contesto('ADMIN', ['anagrafiche']))!.comeSiFa.length).toBe(2)
    expect(originale.comeSiFa.length).toBe(2)
    expect(filtraScheda(scheda({ ruoli: ['SUPER_ADMIN'] }), contesto(null))).toBeNull()
  })

  it('il modulo in elenco basta uno', () => {
    expect(
      filtraScheda(scheda({ modulo: ['fir', 'ritiri'] }), contesto('ADMIN', ['ritiri']))
    ).not.toBeNull()
  })

  it('un segmento statico vince sul parametro; query e frammento non contano', () => {
    const voce = (rotta: string): VoceRegistro => ({ rotta, carica: async () => scheda({ rotta }) })
    const voci = [voce('/fir/:id'), voce('/fir/nuovo'), voce('/fir')]
    expect(trovaVoce('/fir/nuovo', voci)?.rotta).toBe('/fir/nuovo')
    expect(trovaVoce('/fir/123?x=1#y', voci)?.rotta).toBe('/fir/:id')
    expect(trovaVoce('/niente', voci)).toBeNull()
  })

  it('la ricerca trova le procedure anche con singolare e plurale', () => {
    const trovati = cercaNelleSchede([scheda()], 'creare un produttori')
    expect(trovati[0].procedura).toEqual({ indice: 1, titolo: 'Per creare un produttore' })
    expect(cercaNelleSchede([scheda()], 'fatture')).toEqual([])
  })

  it('il testo diventa grassetto senza markup grezzo', () => {
    expect(spezzaGrassetto('Premi **Salva**.').map(f => f.forte)).toEqual([false, true, false])
    expect(inHtmlSicuro('<b>**x**</b>')).toBe('&lt;b&gt;<strong>x</strong>&lt;/b&gt;')
  })

  it('lo stato e per utente e azienda e resiste a un archivio rotto', () => {
    const dati = new Map<string, string>()
    const archivio = {
      getItem: (k: string) => dati.get(k) ?? null,
      setItem: (k: string, v: string) => void dati.set(k, v),
    }
    const a: Identita = { utente: 'u', azienda: 'a' }
    new StatoGuida(archivio, a).segnaVista('/cer', 2)
    expect(new StatoGuida(archivio, a).vista('/cer', 2)).toBeTrue()
    expect(new StatoGuida(archivio, a).vista('/cer', 3)).toBeFalse()
    expect(new StatoGuida(archivio, { utente: 'u', azienda: 'b' }).vista('/cer', 1)).toBeFalse()
    dati.set('wasteflow.guida.u.a', '{rotto')
    expect(new StatoGuida(archivio, a).vista('/cer', 1)).toBeFalse()
  })
})

describe('guida: schermo', () => {
  let identita: Identita

  const voci: VoceRegistro[] = [{ rotta: '/', carica: async () => scheda({ rotta: '/' }) }]

  beforeEach(() => {
    identita = { utente: `spec-${Math.random()}`, azienda: 'a' }
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideNoopAnimations(),
        { provide: GUIDA_REGISTRO, useValue: voci },
        { provide: navigatoreAutomatico, useValue: () => false },
        {
          provide: GuidaContesto,
          useValue: {
            ...contesto('VIEWER'),
            moduli: () => '',
            identita: () => identita,
            animazioniRidotte: () => true,
          },
        },
      ],
    })
  })

  afterEach(() => localStorage.removeItem(`wasteflow.guida.${identita.utente}.a`))

  const assesta = async (f: { detectChanges(): void; whenStable(): Promise<unknown> }) => {
    for (let i = 0; i < 3; i++) {
      f.detectChanges()
      await f.whenStable()
      await new Promise(r => setTimeout(r))
    }
    f.detectChanges()
  }

  it('il pulsante apre il pannello e il pallino sparisce dopo la lettura', async () => {
    const pulsante = TestBed.createComponent(GuidaPulsanteComponent)
    await assesta(pulsante)
    const el = pulsante.nativeElement as HTMLElement
    expect(el.querySelector('[data-testid="guida-nuovo"]')).not.toBeNull()

    el.querySelector<HTMLButtonElement>('[data-testid="guida-apri"]')!.click()
    expect(TestBed.inject(GuidaService).aperta()).toBeTrue()
    TestBed.inject(GuidaService).stato().segnaVista('/', 1)
    TestBed.inject(GuidaService).aperta.set(false)
    await assesta(pulsante)
    expect(el.querySelector('[data-testid="guida-nuovo"]')).toBeNull()
  })

  it('l invito alla prima visita si chiude e non torna', async () => {
    const invito = TestBed.createComponent(GuidaInvitoComponent)
    await assesta(invito)
    const el = invito.nativeElement as HTMLElement
    el.querySelector<HTMLButtonElement>('.guida-invito-chiudi')!.click()
    await assesta(invito)
    expect(el.querySelector('[data-testid="guida-invito"]')).toBeNull()
    expect(TestBed.inject(GuidaService).stato().vista('/', 1)).toBeTrue()
  })

  describe('l invito in un angolo', () => {
    let fissi: HTMLElement[] = []

    afterEach(() => {
      fissi.forEach(e => e.remove())
      fissi = []
    })

    /** L'invito dentro `main`, com'e' nel guscio; lo stile arriva da `GuidaGuscioComponent`. */
    const monta = async () => {
      TestBed.overrideProvider(FeatureFlagsService, { useValue: { loaded: signal(false) } })
      TestBed.createComponent(GuidaGuscioComponent).detectChanges()
      const main = document.createElement('main')
      main.id = 'main-content'
      main.tabIndex = -1
      const interno = document.createElement('div')
      interno.className = 'main__inner'
      main.appendChild(interno)
      document.body.appendChild(main)
      fissi.push(main)
      const invito = TestBed.createComponent(GuidaInvitoComponent)
      const el = invito.nativeElement as HTMLElement
      interno.appendChild(el)
      return { invito, el, main, interno }
    }

    const riquadro = (el: HTMLElement) =>
      el.querySelector<HTMLElement>('[data-testid="guida-invito"]')!

    it('sta fisso in basso, sotto menu a tendina, dialog e toast', async () => {
      const { invito, el } = await monta()
      await assesta(invito)
      const stile = getComputedStyle(riquadro(el))
      expect(stile.position).toBe('fixed')
      expect(parseFloat(stile.bottom)).toBeGreaterThan(0)
      expect(Number(stile.zIndex)).toBeGreaterThan(0)
      expect(Number(stile.zIndex)).toBeLessThan(1000)
    })

    it('lascia in fondo alla pagina lo spazio per non coprire pulsanti e paginazione', async () => {
      const { invito, el, interno } = await monta()
      await assesta(invito)
      const spazio = parseFloat(getComputedStyle(interno, '::after').height)
      expect(spazio).toBeGreaterThan(riquadro(el).getBoundingClientRect().height)
      riquadro(el).querySelector<HTMLButtonElement>('.guida-invito-chiudi')!.click()
      await assesta(invito)
      expect(getComputedStyle(interno, '::after').content).toBe('none')
    })

    it('annuncio discreto e nessun focus rubato', async () => {
      const prima = document.activeElement
      const { invito, el } = await monta()
      // La regione esiste prima del testo, altrimenti lo screen reader non lo annuncia.
      expect(el.querySelector('[role="status"]')).not.toBeNull()
      await assesta(invito)
      expect(el.querySelector('[role="status"]')!.textContent).toContain('Prima volta')
      expect(document.activeElement).toBe(prima)
    })

    it('si chiude con Esc e il focus torna al contenuto', async () => {
      const { invito, el, main } = await monta()
      await assesta(invito)
      const apri = riquadro(el).querySelector<HTMLButtonElement>('.guida-invito-apri')!
      apri.focus()
      apri.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await assesta(invito)
      expect(el.querySelector('[data-testid="guida-invito"]')).toBeNull()
      expect(document.activeElement).toBe(main)
      expect(TestBed.inject(GuidaService).stato().vista('/', 1)).toBeTrue()
    })
  })

  it('il pannello mostra la scheda filtrata per ruolo e apre la procedura richiesta', async () => {
    const pannello = TestBed.createComponent(GuidaPannelloComponent)
    TestBed.inject(GuidaService).apriSu(0)
    await assesta(pannello)
    const testo = document.body.textContent ?? ''
    expect(testo).toContain('Per cercare un produttore')
    expect(testo).not.toContain('Per creare un produttore')
    expect(
      document.querySelector<HTMLDetailsElement>('[data-testid="guida-procedura"]')!.open
    ).toBeTrue()
    pannello.destroy()
  })

  it('il tour salta i passi la cui ancora non si vede', () => {
    const visibile = document.createElement('div')
    visibile.setAttribute('data-guida', 'spec.visibile')
    visibile.textContent = 'x'
    const nascosto = document.createElement('div')
    nascosto.setAttribute('data-guida', 'spec.nascosto')
    nascosto.style.display = 'none'
    document.body.append(visibile, nascosto)
    const passi = inPassiDriver([
      { titolo: 'a', testo: 'a' },
      { ancora: 'spec.visibile', titolo: 'b', testo: 'b' },
      { ancora: 'spec.nascosto', titolo: 'c', testo: 'c' },
      { ancora: 'spec.assente', titolo: 'd', testo: 'd' },
    ])
    expect(passi.length).toBe(2)
    visibile.remove()
    nascosto.remove()
  })

  it('senza passi mostrabili il tour risponde vuoto', async () => {
    TestBed.overrideProvider(CARICA_DRIVER, {
      useValue: () => Promise.resolve({ driver: fail } as never),
    })
    const esito = await TestBed.inject(TourService).avvia([
      { ancora: 'spec.assente', titolo: 'a', testo: 'a' },
    ])
    expect(esito).toBe('vuoto')
  })
})
