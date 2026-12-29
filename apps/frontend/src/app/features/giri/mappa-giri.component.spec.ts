import { Component } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import * as Leaflet from 'leaflet'
import { LEAFLET } from './leaflet.token'
import { COLORI_GIRI, MappaGiriComponent } from './mappa-giri.component'
import { LineaMappa, PuntoMappa } from './mappa-giri.tipi'

interface StratoFinto {
  args: unknown[]
  gestori: Record<string, (e?: unknown) => void>
  posizione: { lat: number; lng: number }
  on: jasmine.Spy
  addTo: jasmine.Spy
  bindTooltip: jasmine.Spy
  getElement: () => HTMLElement
  getLatLng: () => { lat: number; lng: number }
  clearLayers: jasmine.Spy
}

/** Leaflet finto: registra le chiamate, nessuna tessera chiesta a un server vero. */
function leafletFinto() {
  const strato = (args: unknown[]): StratoFinto => {
    const gestori: Record<string, (e?: unknown) => void> = {}
    const elemento = document.createElement('div')
    const s: StratoFinto = {
      args,
      gestori,
      getElement: () => elemento,
      posizione: { lat: 0, lng: 0 },
      on: jasmine.createSpy('on').and.callFake((evento: string, f: (e?: unknown) => void) => {
        gestori[evento] = f
        return s
      }),
      addTo: jasmine.createSpy('addTo').and.callFake(() => s),
      bindTooltip: jasmine.createSpy('bindTooltip').and.callFake(() => s),
      getLatLng: () => s.posizione,
      clearLayers: jasmine.createSpy('clearLayers'),
    }
    return s
  }
  const creati = {
    tileLayer: [] as StratoFinto[],
    circleMarker: [] as StratoFinto[],
    marker: [] as StratoFinto[],
    polyline: [] as StratoFinto[],
    gruppo: [] as StratoFinto[],
  }
  const fabbrica = (nome: keyof typeof creati) =>
    jasmine.createSpy(nome).and.callFake((...args: unknown[]) => {
      const s = strato(args)
      creati[nome].push(s)
      return s
    })
  const mappa: Record<'setView' | 'fitBounds' | 'invalidateSize' | 'remove', jasmine.Spy> = {
    setView: jasmine.createSpy('setView').and.callFake(() => mappa),
    fitBounds: jasmine.createSpy('fitBounds'),
    invalidateSize: jasmine.createSpy('invalidateSize'),
    remove: jasmine.createSpy('remove'),
  }
  const L = {
    map: jasmine.createSpy('map').and.returnValue(mappa),
    tileLayer: fabbrica('tileLayer'),
    circleMarker: fabbrica('circleMarker'),
    marker: fabbrica('marker'),
    polyline: fabbrica('polyline'),
    layerGroup: fabbrica('gruppo'),
    divIcon: jasmine.createSpy('divIcon').and.callFake((opzioni: unknown) => opzioni),
  }
  return { L, mappa, creati }
}

const punto = (id: string, lat: number, lon: number): PuntoMappa => ({
  id,
  lat,
  lon,
  etichetta: `Sede ${id}`,
})
const deposito = punto('dep', 45, 9)
const linea: LineaMappa = {
  id: 'g1',
  colore: '#c2410c',
  deposito,
  punti: [punto('a', 45.1, 9.1), punto('b', 45.2, 9.2), punto('c', 45.3, 9.3)],
}

@Component({
  standalone: true,
  imports: [MappaGiriComponent],
  template: `<app-mappa-giri
    [linee]="linee"
    [puntiSciolti]="sciolti"
    [spostabile]="spostabile"
    [altezza]="altezza"
    [zoomMassimo]="zoomMassimo"
    (puntoSelezionato)="selezionati.push($event)"
    (puntoSpostato)="spostati.push($event)"
  />`,
})
class OspiteComponent {
  linee: LineaMappa[] = [linea]
  sciolti: PuntoMappa[] = []
  spostabile = false
  altezza = '420px'
  zoomMassimo: number | undefined = undefined
  selezionati: string[] = []
  spostati: { id: string; lat: number; lon: number }[] = []
}

describe('MappaGiriComponent', () => {
  let finto: ReturnType<typeof leafletFinto>

  function monta(
    imposta: Partial<OspiteComponent> = {},
    stileOspite = ''
  ): ComponentFixture<OspiteComponent> {
    TestBed.configureTestingModule({
      imports: [OspiteComponent],
      providers: [{ provide: LEAFLET, useValue: finto.L }],
    })
    const fixture = TestBed.createComponent(OspiteComponent)
    Object.assign(fixture.componentInstance, imposta)
    fixture.nativeElement.style.cssText = stileOspite
    fixture.detectChanges()
    return fixture
  }

  const icona = (i: number) =>
    (finto.creati.marker[i].args[1] as { icon: { html: HTMLElement; className: string } }).icon

  beforeEach(() => (finto = leafletFinto()))

  it('usa le tessere OpenStreetMap con attribuzione e solo il Referer di origine', () => {
    monta()

    expect(finto.L.tileLayer).toHaveBeenCalledOnceWith(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      jasmine.objectContaining({
        referrerPolicy: 'strict-origin-when-cross-origin',
      })
    )
    const attribuzione = document.createElement('div')
    attribuzione.innerHTML = (
      finto.creati.tileLayer[0].args[1] as { attribution: string }
    ).attribution
    expect(attribuzione.textContent).toBe('© OpenStreetMap contributors')
    expect(attribuzione.querySelector('a')!.getAttribute('href')).toBe(
      'https://www.openstreetmap.org/copyright'
    )
  })

  it('numera le tappe col colore della linea e disegna il percorso dal deposito al deposito', () => {
    monta()

    const tappe = finto.creati.marker
      .map((_, i) => icona(i))
      .filter(x => x.className === 'giri-icona')
    expect(tappe.map(x => x.html.textContent)).toEqual(['1', '2', '3'])
    for (const t of tappe) expect(t.html.style.backgroundColor).toBe('rgb(194, 65, 12)')
    // Prima il bordo bianco piu' largo, sopra la linea colorata: contrasto sulle tessere.
    const [bordo, colorata] = finto.creati.polyline.map(
      p => p.args[1] as { color: string; weight: number }
    )
    expect(finto.creati.polyline.length).toBe(2)
    expect(bordo.color).toBe('#ffffff')
    expect(bordo.weight).toBeGreaterThan(colorata.weight)
    expect(finto.creati.polyline[0].args[0]).toEqual(finto.creati.polyline[1].args[0])
    expect(finto.creati.polyline[1].args[0]).toEqual([
      [45, 9],
      [45.1, 9.1],
      [45.2, 9.2],
      [45.3, 9.3],
      [45, 9],
    ])
    expect(colorata.color).toBe('#c2410c')
  })

  it('rispetta il numero indicato sul punto', () => {
    monta({ linee: [{ ...linea, deposito: null, punti: [{ ...punto('a', 45, 9), numero: 7 }] }] })

    expect(icona(0).html.textContent).toBe('7')
  })

  it('disegna il deposito in modo distinto, una volta sola anche se comune a più linee', () => {
    monta({ linee: [linea, { ...linea, id: 'g2' }] })

    const depositi = finto.creati.marker
      .map((_, i) => icona(i))
      .filter(x => x.className === 'giri-icona-deposito')
    expect(depositi.length).toBe(1)
    expect(depositi[0].html.textContent).toBe('D')
  })

  it('adatta la vista a tutti i punti; senza punti mostra l’Italia', () => {
    const fixture = monta({ sciolti: [punto('x', 40, 15)] })

    const limiti = finto.mappa.fitBounds.calls.mostRecent().args[0] as [number, number][]
    expect(limiti.length).toBe(5)
    expect(limiti).toContain([40, 15])
    expect(finto.mappa.setView).toHaveBeenCalledWith([41.9, 12.5], 5)

    finto.mappa.fitBounds.calls.reset()
    fixture.componentInstance.linee = []
    fixture.componentInstance.sciolti = []
    fixture.detectChanges()
    expect(finto.mappa.fitBounds).not.toHaveBeenCalled()
  })

  it('ridisegna quando cambiano i dati', () => {
    const fixture = monta()
    fixture.componentInstance.linee = []
    fixture.componentInstance.sciolti = [punto('x', 40, 15)]
    fixture.detectChanges()

    expect(finto.creati.gruppo[0].clearLayers).toHaveBeenCalledTimes(2)
    expect(finto.creati.circleMarker.length).toBe(1)
    expect(finto.L.map).toHaveBeenCalledTimes(1)
  })

  it('riadatta la vista solo se cambia l’insieme dei punti, non se un punto si sposta', () => {
    const fixture = monta({ linee: [], sciolti: [punto('x', 40, 15), punto('y', 41, 16)] })
    const aggiorna = (sciolti: PuntoMappa[]) => {
      finto.mappa.fitBounds.calls.reset()
      fixture.componentInstance.sciolti = sciolti
      fixture.detectChanges()
    }
    expect(finto.mappa.fitBounds).toHaveBeenCalledTimes(1)

    aggiorna([punto('y', 41, 16), punto('x', 42, 12)])
    expect(finto.mappa.fitBounds).not.toHaveBeenCalled()

    aggiorna([punto('x', 42, 12), punto('y', 41, 16), punto('z', 43, 11)])
    expect(finto.mappa.fitBounds).toHaveBeenCalledTimes(1)

    aggiorna([punto('x', 42, 12), punto('z', 43, 11)])
    expect(finto.mappa.fitBounds).toHaveBeenCalledTimes(1)
  })

  it('emette puntoSelezionato al clic su una tappa o su un punto sciolto', () => {
    const fixture = monta({ sciolti: [punto('x', 40, 15)] })

    finto.creati.marker[2].gestori['click']()
    finto.creati.circleMarker[0].gestori['click']()

    expect(fixture.componentInstance.selezionati).toEqual(['b', 'x'])
  })

  it('senza spostabile non rende trascinabile nulla', () => {
    monta({ sciolti: [punto('x', 40, 15)] })

    for (const m of finto.creati.marker) {
      expect((m.args[1] as { draggable: boolean }).draggable).toBeFalse()
      expect(m.gestori['dragend']).toBeUndefined()
    }
  })

  it('con spostabile emette puntoSpostato alla fine del trascinamento', () => {
    const fixture = monta({ linee: [], sciolti: [punto('x', 40, 15)], spostabile: true })

    const m = finto.creati.marker[0]
    expect((m.args[1] as { draggable: boolean }).draggable).toBeTrue()
    m.posizione = { lat: 40.5, lng: 15.5 }
    m.gestori['dragend']()

    expect(fixture.componentInstance.spostati).toEqual([{ id: 'x', lat: 40.5, lon: 15.5 }])
  })

  it('applica l’altezza e ricalcola le dimensioni quando cambia', () => {
    const fixture = monta()
    const contenitore: HTMLElement = fixture.nativeElement.querySelector('.giri-mappa')
    expect(contenitore.style.height).toBe('420px')

    fixture.componentInstance.altezza = '300px'
    fixture.detectChanges()

    expect(contenitore.style.height).toBe('300px')
    expect(finto.mappa.invalidateSize).toHaveBeenCalled()
  })

  it('limita lo zoom a 15, o a zoomMassimo se indicato', () => {
    const fixture = monta({ linee: [], sciolti: [punto('x', 40, 15)] })
    const zoom = () =>
      (finto.mappa.fitBounds.calls.mostRecent().args[1] as { maxZoom: number }).maxZoom
    expect(zoom()).toBe(15)

    fixture.componentInstance.zoomMassimo = 6
    fixture.componentInstance.sciolti = [punto('y', 41.9, 12.5)]
    fixture.detectChanges()

    expect(zoom()).toBe(6)
  })

  it('segue le dimensioni del contenitore e riadatta se la mappa è nata a dimensione zero', async () => {
    const disconnetti = spyOn(ResizeObserver.prototype, 'disconnect').and.callThrough()
    // Nascosta: la mappa nasce a dimensione zero.
    const fixture = monta({}, 'display: none')
    finto.mappa.fitBounds.calls.reset()
    const attendi = async (condizione: () => boolean) => {
      for (let i = 0; i < 100 && !condizione(); i++) await new Promise(r => setTimeout(r, 20))
    }
    const ospite: HTMLElement = fixture.nativeElement

    ospite.style.cssText = 'display: block; width: 500px'
    await attendi(() => finto.mappa.fitBounds.calls.any())

    expect(finto.mappa.invalidateSize).toHaveBeenCalled()
    expect(finto.mappa.fitBounds).toHaveBeenCalledTimes(1)

    // Un ridimensionamento successivo non ricentra.
    finto.mappa.invalidateSize.calls.reset()
    ospite.style.width = '300px'
    await attendi(() => finto.mappa.invalidateSize.calls.any())
    expect(finto.mappa.invalidateSize).toHaveBeenCalled()
    expect(finto.mappa.fitBounds).toHaveBeenCalledTimes(1)

    fixture.destroy()
    expect(disconnetti).toHaveBeenCalled()
  })

  it('rimuove la mappa alla distruzione', () => {
    monta().destroy()

    expect(finto.mappa.remove).toHaveBeenCalledTimes(1)
  })

  it('non passa a Leaflet immagini esterne: solo circleMarker e divIcon', () => {
    monta({ sciolti: [punto('x', 40, 15)] })

    const opzioni = [...finto.creati.marker, ...finto.creati.circleMarker].map(s => s.args[1])
    const testo = JSON.stringify(opzioni, (_, v) => (v instanceof HTMLElement ? v.outerHTML : v))
    expect(testo).not.toMatch(/https?:|<img|iconUrl|url\(/)
    for (const m of finto.creati.marker)
      expect((m.args[1] as { icon?: unknown }).icon).toBeDefined()
  })

  describe('col Leaflet vero (tessere escluse)', () => {
    let fixture: ComponentFixture<OspiteComponent>
    let radice: HTMLElement

    function montaVero(imposta: Partial<OspiteComponent> = {}, template?: string): void {
      const vero = TestBed.inject(LEAFLET)
      const senzaRete = {
        ...vero,
        tileLayer: () => ({ addTo: () => undefined }),
      } as unknown as typeof Leaflet
      TestBed.resetTestingModule()
      TestBed.configureTestingModule({
        imports: [OspiteComponent],
        providers: [{ provide: LEAFLET, useValue: senzaRete }],
      })
      if (template) TestBed.overrideTemplate(OspiteComponent, template)
      fixture = TestBed.createComponent(OspiteComponent)
      Object.assign(fixture.componentInstance, imposta)
      radice = fixture.nativeElement
      radice.style.cssText = 'display: block; width: 600px'
      document.body.appendChild(radice)
      fixture.detectChanges()
    }

    afterEach(() => {
      fixture.destroy()
      radice.remove()
    })

    const cerchio = () => radice.querySelector<SVGPathElement>('path.giri-sciolto')!
    const tappa = (nome: string) =>
      radice.querySelector<HTMLElement>(`.giri-icona[aria-label="${nome}"]`)!
    const premi = (el: Element, key: string) => {
      const evento = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      el.dispatchEvent(evento)
      return evento
    }

    it('disegna le icone e tratta le etichette come testo', () => {
      const cattiva = '<b class="iniettato">x</b>'
      montaVero({ sciolti: [{ ...punto('x', 45.15, 9.15), etichetta: cattiva }] })

      expect(radice.querySelectorAll('.giri-icona').length).toBe(3)
      cerchio().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      expect(radice.querySelector('.leaflet-tooltip')!.textContent).toBe(cattiva)
      expect(radice.querySelector('.iniettato')).toBeNull()
      expect(radice.querySelector('img')).toBeNull()
    })

    it('seleziona una tappa da tastiera con Invio e Spazio', () => {
      montaVero()
      const el = tappa('2. Sede b')
      expect(el.getAttribute('tabindex')).toBe('0')
      expect(el.getAttribute('role')).toBe('button')

      expect(premi(el, 'Enter').defaultPrevented).toBeTrue()
      expect(premi(el, ' ').defaultPrevented).toBeTrue()
      expect(premi(el, 'a').defaultPrevented).toBeFalse()

      expect(fixture.componentInstance.selezionati).toEqual(['b', 'b'])
    })

    it('rende raggiungibile un punto sciolto: selezione, tooltip e focus visibile', () => {
      montaVero({ sciolti: [punto('x', 45.15, 9.15)] })
      const el = cerchio()
      expect(el.getAttribute('tabindex')).toBe('0')
      expect(el.getAttribute('role')).toBe('button')
      expect(el.getAttribute('aria-label')).toBe('Sede x')
      const spessore = getComputedStyle(el).strokeWidth

      el.focus()
      expect(document.activeElement).toBe(el)
      expect(radice.querySelector('.leaflet-tooltip')!.textContent).toBe('Sede x')
      expect(getComputedStyle(el).strokeWidth).not.toBe(spessore)
      premi(el, 'Enter')
      premi(el, ' ')
      el.blur()

      // Chiuso: Leaflet lo toglie dal DOM solo a dissolvenza finita.
      const chiuso = radice.querySelector<HTMLElement>('.leaflet-tooltip')
      expect(chiuso === null || chiuso.style.opacity === '0').toBeTrue()
      expect(fixture.componentInstance.selezionati).toEqual(['x', 'x'])
    })

    it('se nessuno ascolta la selezione i punti non si presentano come pulsanti', () => {
      montaVero(
        { sciolti: [punto('x', 45.15, 9.15)] },
        '<app-mappa-giri [linee]="linee" [puntiSciolti]="sciolti" />'
      )

      for (const el of [tappa('2. Sede b'), cerchio()]) {
        expect(el.getAttribute('role')).toBe('img')
        expect(el.getAttribute('aria-label')).toContain('Sede')
        expect(el.hasAttribute('tabindex')).toBeFalse()
        expect(premi(el, ' ').defaultPrevented).toBeFalse()
      }
    })

    it('dopo un ridisegno rimette il focus sul punto che lo aveva', () => {
      montaVero({ sciolti: [punto('x', 45.15, 9.15)] })

      for (const trova of [() => tappa('2. Sede b') as Element, () => cerchio() as Element]) {
        const prima = trova() as HTMLElement
        prima.focus()
        fixture.componentInstance.linee = [{ ...linea }]
        fixture.detectChanges()

        expect(trova()).not.toBe(prima)
        expect(document.activeElement).toBe(trova())
      }
    })
  })
})

describe('COLORI_GIRI', () => {
  const luminanza = (colore: string) => {
    const [r, g, b] = [1, 3, 5].map(i => {
      const c = parseInt(colore.slice(i, i + 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrasto = (a: string, b: string) => {
    const [alto, basso] = [luminanza(a), luminanza(b)].sort((x, y) => y - x)
    return (alto + 0.05) / (basso + 0.05)
  }

  it('ha 8 colori diversi, leggibili sui fondi chiari e scuri e col numero bianco', () => {
    expect(new Set(COLORI_GIRI).size).toBe(8)
    // Fondi di styles/_tokens.scss: ground e card, chiaro e scuro.
    for (const colore of COLORI_GIRI) {
      for (const fondo of ['#f3f2ef', '#ffffff', '#131311', '#1d1d1a']) {
        expect(contrasto(colore, fondo))
          .withContext(`${colore} su ${fondo}`)
          .toBeGreaterThanOrEqual(3)
      }
      expect(contrasto(colore, '#ffffff')).withContext(colore).toBeGreaterThanOrEqual(4.5)
    }
  })
})
