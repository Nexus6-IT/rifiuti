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
  getLatLng: () => { lat: number; lng: number }
  clearLayers: jasmine.Spy
}

/** Leaflet finto: registra le chiamate, nessuna tessera chiesta a un server vero. */
function leafletFinto() {
  const strato = (args: unknown[]): StratoFinto => {
    const gestori: Record<string, (e?: unknown) => void> = {}
    const s: StratoFinto = {
      args,
      gestori,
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
    (puntoSelezionato)="selezionati.push($event)"
    (puntoSpostato)="spostati.push($event)"
  />`,
})
class OspiteComponent {
  linee: LineaMappa[] = [linea]
  sciolti: PuntoMappa[] = []
  spostabile = false
  altezza = '420px'
  selezionati: string[] = []
  spostati: { id: string; lat: number; lon: number }[] = []
}

describe('MappaGiriComponent', () => {
  let finto: ReturnType<typeof leafletFinto>

  function monta(imposta: Partial<OspiteComponent> = {}): ComponentFixture<OspiteComponent> {
    TestBed.configureTestingModule({
      imports: [OspiteComponent],
      providers: [{ provide: LEAFLET, useValue: finto.L }],
    })
    const fixture = TestBed.createComponent(OspiteComponent)
    Object.assign(fixture.componentInstance, imposta)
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
        attribution: jasmine.stringContaining('© OpenStreetMap contributors'),
        referrerPolicy: 'strict-origin-when-cross-origin',
      })
    )
  })

  it('numera le tappe col colore della linea e disegna il percorso dal deposito al deposito', () => {
    monta()

    const tappe = finto.creati.marker
      .map((_, i) => icona(i))
      .filter(x => x.className === 'giri-icona')
    expect(tappe.map(x => x.html.textContent)).toEqual(['1', '2', '3'])
    for (const t of tappe) expect(t.html.style.backgroundColor).toBe('rgb(194, 65, 12)')
    expect(finto.creati.polyline.length).toBe(1)
    expect(finto.creati.polyline[0].args[0]).toEqual([
      [45, 9],
      [45.1, 9.1],
      [45.2, 9.2],
      [45.3, 9.3],
      [45, 9],
    ])
    expect(finto.creati.polyline[0].args[1]).toEqual(jasmine.objectContaining({ color: '#c2410c' }))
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
    it('disegna le icone e tratta le etichette come testo', () => {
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
      const fixture = TestBed.createComponent(OspiteComponent)
      const cattiva = '<b class="iniettato">x</b>'
      fixture.componentInstance.sciolti = [{ ...punto('x', 45.15, 9.15), etichetta: cattiva }]
      document.body.appendChild(fixture.nativeElement)
      fixture.detectChanges()
      const radice: HTMLElement = fixture.nativeElement

      expect(radice.querySelectorAll('.giri-icona').length).toBe(3)
      radice
        .querySelector('path.leaflet-interactive.giri-sciolto')!
        .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      expect(radice.querySelector('.leaflet-tooltip')!.textContent).toBe(cattiva)
      expect(radice.querySelector('.iniettato')).toBeNull()
      expect(radice.querySelector('img')).toBeNull()

      fixture.destroy()
      fixture.nativeElement.remove()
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
