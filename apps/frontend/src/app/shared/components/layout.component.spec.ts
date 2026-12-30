import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing'
import { MessageService } from 'primeng/api'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { Component } from '@angular/core'
import { By } from '@angular/platform-browser'
import { provideLocationMocks } from '@angular/common/testing'
import { provideRouter, Router } from '@angular/router'
import { ButtonModule } from 'primeng/button'
import { signal } from '@angular/core'
import { Observable, Subject, of, throwError } from 'rxjs'
import { AuthService, User } from '../../core/services/auth.service'
import { FeatureFlagsService } from '../../core/services/feature-flags.service'
import { LegamiService } from '../../features/legami/legami.service'
import { AvvisoRuoloComponent } from './avviso-ruolo.component'
import { LayoutComponent, ordinaAziendePerGruppo } from './layout.component'

/** Utente con `ruolo` nell'azienda attiva e `diCasa` nel proprio account (di norma lo stesso). */
function impostaRuolo(ruolo: string, diCasa = ruolo): void {
  const utente = { id: 'u1', email: 'a@test.invalid', role: ruolo } as User
  Object.assign(TestBed.inject(AuthService), {
    currentUser: signal(utente),
    ruoloDiCasa: signal(diCasa),
  })
}

describe('ordinaAziendePerGruppo', () => {
  it('mette ogni figlia sotto la propria madre e la marca come annidata', () => {
    const risultato = ordinaAziendePerGruppo([
      { id: 'beta', name: 'Beta Srl', parentTenantId: 'madre' },
      { id: 'madre', name: 'Gruppo Madre Srl', parentTenantId: null },
      { id: 'alfa', name: 'Alfa Srl', parentTenantId: 'madre' },
    ])

    expect(risultato.map(a => a.id)).toEqual(['madre', 'alfa', 'beta'])
    expect(risultato.map(a => a.annidata)).toEqual([false, true, true])
  })

  it('lascia in elenco piatto le aziende senza gruppo', () => {
    const risultato = ordinaAziendePerGruppo([
      { id: 'due', name: 'Due Srl', parentTenantId: null },
      { id: 'uno', name: 'Uno Srl', parentTenantId: null },
    ])

    expect(risultato.map(a => a.id)).toEqual(['due', 'uno'])
    expect(risultato.every(a => !a.annidata)).toBe(true)
  })

  it("non perde le figlie la cui madre non e' accessibile all'utente", () => {
    const risultato = ordinaAziendePerGruppo([
      { id: 'orfana', name: 'Orfana Srl', parentTenantId: 'madre-non-visibile' },
      { id: 'uno', name: 'Uno Srl', parentTenantId: null },
    ])

    expect(risultato.map(a => a.id).sort()).toEqual(['orfana', 'uno'])
    expect(risultato.find(a => a.id === 'orfana')?.annidata).toBe(false)
  })
})

describe('LayoutComponent: voce di menu Pese', () => {
  it('la voce Pese punta a /pese ed è gated dalla feature pese', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const layout = TestBed.createComponent(LayoutComponent).componentInstance
    const voce = layout.navMain.find(v => v.route === '/pese')
    expect(voce).toEqual(jasmine.objectContaining({ label: 'Pese', feature: 'pese' }))
  })
})

describe('LayoutComponent: voci di menu della pianificazione dei giri', () => {
  it('compaiono con il modulo ritiri e spariscono senza', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const moduli = TestBed.inject(FeatureFlagsService).features
    const layout = TestBed.createComponent(LayoutComponent).componentInstance
    expect(layout.navMain.find(v => v.route === '/ritiri/giri')).toEqual(
      jasmine.objectContaining({ label: 'Pianifica giri', feature: 'ritiri' })
    )
    const etichette = (): string[] =>
      layout
        .visibleImpostazioni()
        .filter(v => v.route.startsWith('/ritiri/'))
        .map(v => v.label)
    moduli.set(['ritiri'])
    expect(etichette()).toEqual(['Mezzi', 'Coordinate unità locali', 'Zone e depositi'])
    moduli.set(['pese', 'campo', 'fir'])
    expect(etichette()).toEqual([])
  })
})

describe('LayoutComponent: voce di menu Comunicazioni', () => {
  it('punta a /comunicazioni ed è gated dalla feature comunicazioni', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const layout = TestBed.createComponent(LayoutComponent).componentInstance
    const voce = layout.navMain.find(v => v.route === '/comunicazioni')
    expect(voce).toEqual(
      jasmine.objectContaining({ label: 'Comunicazioni', feature: 'comunicazioni' })
    )
  })
})

describe('LayoutComponent: voce di menu Clienti', () => {
  it('la voce Clienti sostituisce quella temporanea delle tabelle di fatturazione', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const layout = TestBed.createComponent(LayoutComponent).componentInstance
    const voce = layout.navMain.find(v => v.route === '/clienti')
    expect(voce).toEqual(
      jasmine.objectContaining({ label: 'Clienti', icon: 'pi pi-users', feature: 'contratti' })
    )
    expect(layout.navMain.find(v => v.label === 'Tabelle di fatturazione')).toBeUndefined()
  })

  it('"Contratti clienti" segue "Clienti" e porta a /contratti-clienti (D20)', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const nav = TestBed.createComponent(LayoutComponent).componentInstance.navMain
    const i = nav.findIndex(v => v.route === '/clienti')
    expect(nav[i + 1]).toEqual(
      jasmine.objectContaining({
        label: 'Contratti clienti',
        route: '/contratti-clienti',
        icon: 'pi pi-file-edit',
        feature: 'contratti',
      })
    )
  })
})

describe('LayoutComponent: voce di menu «Fatture per periodo»', () => {
  it('porta a /fatturazione, accanto a «Da collegare», gated dalla feature contratti', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const nav = TestBed.createComponent(LayoutComponent).componentInstance.navMain
    const i = nav.findIndex(v => v.route === '/fatturazione')
    expect(i).toBeGreaterThan(-1)
    expect(nav[i]).toEqual(
      jasmine.objectContaining({ label: 'Fatture per periodo', feature: 'contratti' })
    )
    expect(nav[i - 1].route).toBe('/legami/da-collegare')
  })

  it('«Configurazione conservazione» e solo per gli amministratori, i «Pacchetti» no (la configurazione risponde 403 agli altri)', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const nav = TestBed.createComponent(LayoutComponent).componentInstance.navMain
    expect(nav.find(v => v.route === '/conservazione/configurazione')?.adminOnly).toBe(true)
    expect(nav.find(v => v.route === '/conservazione/pacchetti')?.adminOnly).toBeFalsy()
  })

  it('«Scostamenti» ed «Export contabile» stanno con le altre voci di fatturazione, prima di «Fatturazione da»', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const rotte = TestBed.createComponent(LayoutComponent).componentInstance.navMain.map(
      v => v.route
    )
    const i = rotte.indexOf('/fatturazione/documenti')
    expect(rotte.slice(i, i + 4)).toEqual([
      '/fatturazione/documenti',
      '/fatturazione/scostamenti',
      '/fatturazione/export-contabile',
      '/clienti/fatturazione',
    ])
  })
})

describe('LayoutComponent: voce di menu «Da collegare»', () => {
  async function crea(contatori: unknown): Promise<HTMLElement> {
    // Come il servizio vero: `aggiornaContatori` rilegge e scrive il signal (0 se fallisce).
    const daCollegare = signal(0)
    const servizio = {
      daCollegare,
      aggiornaContatori: () =>
        (contatori as Observable<{ daCollegare: number }>).subscribe({
          next: c => daCollegare.set(c.daCollegare),
          error: () => daCollegare.set(0),
        }),
    }
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [
        provideRouter([]),
        MessageService,
        { provide: LegamiService, useValue: servizio },
      ],
    })
    const ff = TestBed.inject(FeatureFlagsService)
    spyOn(ff, 'load').and.returnValue(
      of({ features: ['contratti'], tier: null, userLimitTotal: null })
    )
    spyOn(ff, 'has').and.returnValue(true)
    const fixture = TestBed.createComponent(LayoutComponent)
    // Niente `whenStable`: il layout ha timer propri che non finiscono mai. Gli observable sono sincroni.
    fixture.detectChanges()
    fixture.detectChanges()
    return fixture.nativeElement as HTMLElement
  }

  it('la voce porta a /legami/da-collegare ed è gated dalla feature contratti', () => {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const voce = TestBed.createComponent(LayoutComponent).componentInstance.navMain.find(
      v => v.route === '/legami/da-collegare'
    )
    expect(voce).toEqual(
      jasmine.objectContaining({
        label: 'Da collegare',
        feature: 'contratti',
        contatoreLegami: true,
      })
    )
  })

  it('contatore del menu: mostra il totale della lista', async () => {
    const el = await crea(of({ daCollegare: 7, proposti: 2, mancanti: 3, daRiallineare: 2 }))
    expect(el.querySelector('[data-testid="contatore-legami"]')?.textContent?.trim()).toBe('7')
  })

  it('contatore a zero o errore: nessun numero accanto alla voce', async () => {
    const el = await crea(throwError(() => new Error('rete')))
    expect(el.querySelector('[data-testid="contatore-legami"]')).toBeNull()
  })
})

@Component({
  standalone: true,
  imports: [ButtonModule],
  template: `
    <p-button label="Base" data-testid="bottone-base" />
    <p-button label="Primario" styleClass="wf-primario" data-testid="bottone-primario" />
  `,
})
class BottoniProvaComponent {}

describe('LayoutComponent: shell Libro mastro', () => {
  let fixture: ComponentFixture<LayoutComponent>

  async function crea(url = '/dashboard', ruolo?: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [
        provideRouter([{ path: '**', children: [] }]),
        provideLocationMocks(),
        MessageService,
      ],
    })
    const ff = TestBed.inject(FeatureFlagsService)
    spyOn(ff, 'load').and.returnValue(
      of({ features: ['contratti'], tier: null, userLimitTotal: null })
    )
    spyOn(ff, 'has').and.returnValue(true)
    if (ruolo) {
      impostaRuolo(ruolo)
    }
    await TestBed.inject(Router).navigateByUrl(url)
    fixture = TestBed.createComponent(LayoutComponent)
    fixture.detectChanges()
    fixture.detectChanges()
    TestBed.flushEffects()
    // La sidebar e' nascosta sotto i 992px: la si mostra per leggere gli stili calcolati.
    const sidebar = fixture.nativeElement.querySelector('.sidebar') as HTMLElement
    sidebar.style.display = 'flex'
    return fixture.nativeElement as HTMLElement
  }

  /** Il colore calcolato di un valore CSS (una variabile, per esempio), letto da un elemento di prova. */
  function coloreDi(valore: string, proprieta: 'color' | 'backgroundColor'): string {
    const prova = document.createElement('span')
    prova.style[proprieta] = valore
    document.body.appendChild(prova)
    const calcolato = getComputedStyle(prova)[proprieta]
    prova.remove()
    return calcolato
  }

  function voce(el: HTMLElement, testo: string): HTMLElement {
    const v = Array.from(el.querySelectorAll<HTMLElement>('.sidebar .nav-item')).find(a =>
      a.textContent?.includes(testo)
    )
    if (!v) throw new Error(`voce «${testo}» non trovata`)
    return v
  }

  beforeEach(() => {
    localStorage.removeItem('wf_tema')
  })
  afterEach(() => {
    localStorage.removeItem('wf_tema')
    localStorage.removeItem('wf_impersonator_token')
    document.documentElement.removeAttribute('data-theme')
  })

  it('non ha nessun h1: il titolo della pagina e quello del suo contenuto', async () => {
    const el = await crea()
    expect(el.querySelector('h1')).toBeNull()
  })

  it("«Registro C/S» ha l'icona del libro", async () => {
    const el = await crea()
    const icona = voce(el, 'Registro C/S').querySelector('.nav-item__icon')
    expect(icona?.classList).toContain('pi-book')
    expect(icona?.classList).not.toContain('pi-clipboard')
  })

  it("su /clienti/fatturazione c'e' una sola voce accesa, «Fatturazione da»", async () => {
    const el = await crea('/clienti/fatturazione')
    const accese = el.querySelectorAll('.sidebar .nav-item--active')
    expect(accese.length).toBe(1)
    expect(accese[0].textContent).toContain('Fatturazione da')
    expect(el.querySelectorAll('.sidebar [aria-current="page"]').length).toBe(1)
    expect(voce(el, 'Fatturazione da').getAttribute('aria-current')).toBe('page')
  })

  it('su /contratti-clienti/42/listino si accende «Contratti clienti», non «Contratti»', async () => {
    const el = await crea('/contratti-clienti/42/listino')
    const accese = Array.from(el.querySelectorAll('.sidebar .nav-item--active'))
    expect(accese.map(a => a.textContent?.trim())).toEqual(['Contratti clienti'])
  })

  it("sul telefono il contrassegno dell'azienda attiva sta nella barra stretta", async () => {
    const el = await crea()
    const layout = fixture.componentInstance
    expect(el.querySelector('.topbar .topbar__azienda')).toBeNull()
    layout.userTenants.set([
      { id: 'a', name: 'Alfa Srl' },
      { id: 'b', name: 'Beta Srl' },
    ])
    layout.currentUserTenantId.set('a')
    fixture.detectChanges()
    const contrassegno = el.querySelector('.topbar .topbar__azienda')
    expect(contrassegno?.textContent).toContain('Azienda attiva: Alfa Srl')
    expect(contrassegno?.querySelector('.contrassegno')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('il nome della pagina nella barra stretta viene dal percorso, anche fuori menu', async () => {
    expect((await crea('/notifications')).querySelector('.topbar__title')?.textContent).toBe(
      'Notifiche'
    )
  })

  it("la voce attiva non ha la barra a sinistra e l'icona non e' arancio", async () => {
    const el = await crea('/clienti')
    const attiva = voce(el, 'Clienti')
    expect(attiva.classList).toContain('nav-item--active')
    expect(getComputedStyle(attiva, '::before').content).toBe('none')
    const icona = attiva.querySelector('.nav-item__icon') as HTMLElement
    expect(getComputedStyle(icona).color).not.toBe(coloreDi('var(--brand-primary)', 'color'))
    expect(getComputedStyle(icona).color).toBe(coloreDi('var(--sidebar-active)', 'color'))
  })

  it('il pulsante del tema dice «Tema: Chiaro» e cicla Chiaro, Scuro, Sistema', async () => {
    const el = await crea()
    const tema = (): HTMLButtonElement => el.querySelector('.sidebar .tema') as HTMLButtonElement
    const clic = (): void => {
      tema().click()
      TestBed.flushEffects()
      fixture.detectChanges()
    }
    expect(tema().textContent?.trim()).toBe('Tema: Chiaro')
    expect(tema().getAttribute('aria-label')).toBe('Tema: Chiaro. Passa a scuro')

    clic()
    expect(tema().textContent?.trim()).toBe('Tema: Scuro')
    expect(tema().getAttribute('aria-label')).toBe('Tema: Scuro. Passa a sistema')

    clic()
    expect(tema().textContent?.trim()).toBe('Tema: Sistema')
    expect(tema().getAttribute('aria-label')).toBe('Tema: Sistema. Passa a chiaro')
    expect(localStorage.getItem('wf_tema')).toBe('sistema')
  })

  it("la navigazione desktop ha il suo nome e in fondo c'e' «Esci»", async () => {
    const el = await crea()
    expect(el.querySelector('nav.sidebar__nav')?.getAttribute('aria-label')).toBe(
      'Navigazione principale'
    )
    const esci = el.querySelector('.sidebar > .sidebar__footer button.esci')
    expect(esci?.textContent?.trim()).toBe('Esci')
  })

  it("il main ha id main-content e c'e' il banner di impersonificazione", async () => {
    localStorage.setItem('wf_impersonator_token', 'x')
    localStorage.setItem('wf_impersonating_name', 'Mario')
    try {
      const el = await crea()
      expect(el.querySelector('main#main-content')).not.toBeNull()
      expect(el.querySelector('.impersonation-banner')?.textContent).toContain('Stai impersonando')
    } finally {
      localStorage.removeItem('wf_impersonating_name')
    }
  })

  it('la shell distrutta si stacca da router.events (niente subscription orfane)', async () => {
    await crea()
    const eventi = TestBed.inject(Router).events as unknown as Subject<unknown>
    const conShell = eventi.observers.length
    fixture.destroy()
    expect(eventi.observers.length).toBeLessThan(conShell)
  })

  it('lo skip link porta il focus su main senza cambiare rotta (base href)', async () => {
    const el = await crea('/clienti')
    const router = TestBed.inject(Router)
    const link = el.querySelector<HTMLAnchorElement>('a.skip-to-main')!
    const evento = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(evento)
    expect(evento.defaultPrevented).toBeTrue()
    expect(router.url).toBe('/clienti')
    expect(document.activeElement).toBe(el.querySelector('main#main-content'))
  })

  it('alla chiusura del drawer il focus torna al bottone che lo ha aperto', async () => {
    const el = await crea()
    const apri = el.querySelector<HTMLElement>('.topbar__hamburger')!
    apri.style.display = 'inline-flex'
    ;(el.querySelector('.topbar') as HTMLElement).style.display = 'flex'
    const altro = document.createElement('button')
    document.body.appendChild(altro)
    altro.focus()
    fixture.componentInstance.alChiudersiDrawer()
    expect(document.activeElement).toBe(apri)
    altro.remove()
  })

  it('la voce di ESG si scrive «ESG / CO₂» (con il pedice), nel menu e nel modello', async () => {
    const el = await crea()
    expect(voce(el, 'ESG').textContent).toContain('ESG / CO₂')
    expect(voce(el, 'ESG').textContent).not.toContain('CO2')
  })

  it("SUPER_ADMIN: l'etichetta «Tenant attivo» sta ad almeno 16px dal bordo dello schermo", async () => {
    const el = await crea('/dashboard', 'SUPER_ADMIN')
    const etichetta = el.querySelector<HTMLElement>('.sidebar .tenant-switcher__label')!
    expect(etichetta.textContent).toMatch(/Tenant attivo/)
    const rientro = parseFloat(getComputedStyle(etichetta).paddingLeft)
    // La sidebar e' attaccata al bordo dello schermo e non ha rientro proprio: il testo dista
    // dal bordo quanto il margine del selettore piu' il rientro dell'etichetta.
    const sidebar = el.querySelector('.sidebar') as HTMLElement
    expect(parseFloat(getComputedStyle(sidebar).paddingLeft)).toBe(0)
    const selettore = etichetta.closest('.tenant-switcher') as HTMLElement
    const dalBordo = parseFloat(getComputedStyle(selettore).marginLeft) + rientro
    expect(dalBordo).toBeGreaterThanOrEqual(16)
  })

  it('il gutter laterale sta su .main__inner: 24px da 992, 20px da 576, 16px sotto', async () => {
    const el = await crea()
    const atteso = window.innerWidth >= 992 ? 24 : window.innerWidth >= 576 ? 20 : 16
    const stile = getComputedStyle(el.querySelector('.main__inner') as HTMLElement)
    expect(stile.paddingLeft).toBe(`${atteso}px`)
    expect(stile.paddingRight).toBe(`${atteso}px`)
  })

  it("il .main non ha bordo ne' raggio ne' margini del foglio", async () => {
    const el = await crea()
    const stile = getComputedStyle(el.querySelector('main.main') as HTMLElement)
    expect(stile.borderTopWidth).toBe('0px')
    expect(stile.borderRadius).toBe('0px')
    expect(stile.marginRight).toBe('0px')
  })
})

describe('Token: pannello di marca di login e iscrizione', () => {
  it('i token del gradiente risolvono su un pannello scuro piatto, non su trasparente', () => {
    const prova = document.createElement('div')
    prova.style.background =
      'linear-gradient(135deg, var(--brand-panel-from) 0%, var(--brand-panel-mid) 62%, var(--brand-panel-to) 100%)'
    document.body.appendChild(prova)
    const stile = getComputedStyle(prova)
    expect(stile.backgroundImage).toContain('linear-gradient')
    expect(stile.backgroundImage.match(/rgb\(20, 20, 20\)/g)?.length).toBe(3)
    prova.remove()
  })
})

describe('Token: bottoni pieni', () => {
  function coloreDi(valore: string): string {
    const prova = document.createElement('span')
    prova.style.backgroundColor = valore
    document.body.appendChild(prova)
    const calcolato = getComputedStyle(prova).backgroundColor
    prova.remove()
    return calcolato
  }

  it("un p-button senza classe e' in inchiostro, con wf-primario e' arancio", () => {
    TestBed.configureTestingModule({ imports: [BottoniProvaComponent] })
    const fixture = TestBed.createComponent(BottoniProvaComponent)
    fixture.detectChanges()
    const el = fixture.nativeElement as HTMLElement
    const base = el.querySelector('[data-testid="bottone-base"] button') as HTMLElement
    const primario = el.querySelector('[data-testid="bottone-primario"] button') as HTMLElement
    expect(getComputedStyle(base).backgroundColor).toBe(coloreDi('var(--ink-fill)'))
    expect(getComputedStyle(primario).backgroundColor).toBe(coloreDi('var(--accent-fill)'))
    expect(getComputedStyle(base).backgroundColor).not.toBe(
      getComputedStyle(primario).backgroundColor
    )
  })
})

describe('LayoutComponent: voci riservate con ruoli diversi a casa e dal cliente', () => {
  function crea(ruolo: string, diCasa: string): LayoutComponent {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    spyOn(TestBed.inject(FeatureFlagsService), 'has').and.returnValue(true)
    impostaRuolo(ruolo, diCasa)
    return TestBed.createComponent(LayoutComponent).componentInstance
  }
  const haCertificato = (c: LayoutComponent): boolean =>
    c.visibleImpostazioni().some(v => v.route === '/rentri/certificato')

  it('ADMIN di casa, VIEWER dal cliente: resta il proprio account, non le impostazioni del cliente', () => {
    const c = crea('VIEWER', 'ADMIN')
    expect(c.canSeeAdminSection()).toBeTrue()
    expect(haCertificato(c)).toBeFalse()
  })

  it('VIEWER di casa, ADMIN dal cliente: il contrario', () => {
    const c = crea('ADMIN', 'VIEWER')
    expect(c.canSeeAdminSection()).toBeFalse()
    expect(haCertificato(c)).toBeTrue()
  })
})

describe('LayoutComponent: azienda del token non piu accessibile', () => {
  function carica(risposta: object): jasmine.Spy {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const c = TestBed.createComponent(LayoutComponent).componentInstance
    const cambia = spyOn(c, 'onUserTenantChange')
    c.ngOnInit()
    TestBed.inject(HttpTestingController)
      .expectOne(r => r.url.endsWith('/me/tenants'))
      .flush(risposta)
    return cambia
  }
  const casa = { id: 't-casa', ragioneSociale: 'Casa' }
  const altra = { id: 't-altra', ragioneSociale: 'Altra' }

  it('ne resta una sola: ci torna da solo', () => {
    expect(carica({ tenants: [casa], currentTenantId: null })).toHaveBeenCalledOnceWith('t-casa')
  })

  it('con piu aziende sceglie l utente; con una corrente valida non cambia nulla', () => {
    expect(carica({ tenants: [casa, altra], currentTenantId: null })).not.toHaveBeenCalled()
    TestBed.resetTestingModule()
    expect(carica({ tenants: [casa], currentTenantId: 't-casa' })).not.toHaveBeenCalled()
  })
})

describe('LayoutComponent: azienda cambiata in un altra scheda', () => {
  it('rilegge nome dell azienda e moduli, senza cambiare azienda da solo', () => {
    localStorage.clear()
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const fixture = TestBed.createComponent(LayoutComponent)
    fixture.detectChanges()
    const http = TestBed.inject(HttpTestingController)
    http.expectOne(r => r.url.endsWith('/me/features')).flush({ features: [] })
    http.match(() => true)
    const cambia = spyOn(fixture.componentInstance, 'onUserTenantChange')

    fixture.debugElement
      .query(By.directive(AvvisoRuoloComponent))
      ?.componentInstance.aziendaCambiata.emit()
    const tenants = http.match(r => r.url.endsWith('/me/tenants'))
    expect(tenants.length).toBe(1)
    tenants[0]?.flush({ tenants: [{ id: 'b', ragioneSociale: 'Beta' }], currentTenantId: null })
    expect(fixture.componentInstance.singleTenantName()).toBe('Beta')
    expect(cambia).not.toHaveBeenCalled()
    expect(http.match(r => r.url.endsWith('/me/features')).length).toBe(1)
  })
})

describe('LayoutComponent: banner dello stato dell’ente RENTRI e voce di menu', () => {
  function crea(ruolo: string | null, haRentri: boolean): LayoutComponent {
    TestBed.configureTestingModule({
      imports: [LayoutComponent, HttpClientTestingModule],
      providers: [provideRouter([]), MessageService],
    })
    const ff = TestBed.inject(FeatureFlagsService)
    spyOn(ff, 'has').and.callFake(chiave => (chiave === 'rentri' ? haRentri : false))
    if (ruolo) {
      impostaRuolo(ruolo)
    }
    return TestBed.createComponent(LayoutComponent).componentInstance
  }

  it('il banner si legge solo con il modulo rentri e senza essere AUTISTA', () => {
    expect(crea('ADMIN', true).mostraBannerRentri()).toBeTrue()
    TestBed.resetTestingModule()
    expect(crea('OPERATOR', true).mostraBannerRentri()).toBeTrue()
    TestBed.resetTestingModule()
    expect(crea('ADMIN', false).mostraBannerRentri()).toBeFalse()
    TestBed.resetTestingModule()
    expect(crea('AUTISTA', true).mostraBannerRentri()).toBeFalse()
    TestBed.resetTestingModule()
    expect(crea(null, true).mostraBannerRentri()).toBeFalse()
  })

  it('la voce «Diagnostica RENTRI» c è per i ruoli operativi, non per il VIEWER', () => {
    const haVoce = (ruolo: string) => {
      TestBed.resetTestingModule()
      return crea(ruolo, true)
        .visibleImpostazioni()
        .some(v => v.route === '/rentri/diagnostica')
    }
    expect(haVoce('SUPER_ADMIN')).toBeTrue()
    expect(haVoce('ADMIN')).toBeTrue()
    expect(haVoce('OPERATOR')).toBeTrue()
    expect(haVoce('VIEWER')).toBeFalse()
  })

  it('la voce «Continuità RENTRI» porta a /rentri/continuita ed è gated dal modulo rentri, per tutti i ruoli', () => {
    const voce = crea('VIEWER', true).navImpostazioni.find(v => v.route === '/rentri/continuita')
    expect(voce).toEqual(
      jasmine.objectContaining({ label: 'Continuità RENTRI', feature: 'rentri' })
    )
    expect(voce?.adminOnly).toBeUndefined()
  })
})
