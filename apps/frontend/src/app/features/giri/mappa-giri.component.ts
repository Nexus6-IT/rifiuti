import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core'
import type { LayerGroup, Map as MappaLeaflet, Marker } from 'leaflet'
import { LEAFLET } from './leaflet.token'
import { LineaMappa, PuntoMappa } from './mappa-giri.tipi'

/**
 * Un colore per giro. Tutti con contrasto >= 3:1 sui fondi chiari e scuri dell'app e >= 4,5:1
 * col numero bianco scritto sopra (verificato nello spec).
 */
export const COLORI_GIRI: readonly string[] = [
  '#1f6fd0',
  '#c2410c',
  '#15803d',
  '#9333ea',
  '#db2777',
  '#0e7c86',
  '#a16207',
  '#64748b',
]

const TESSERE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const COLORE_SCIOLTO = '#57534e'
const COLORE_DEPOSITO = '#1c1917'
const CENTRO_ITALIA: [number, number] = [41.9, 12.5]
const ZOOM_MASSIMO = 15
const ATTRIBUZIONE =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">' +
  'OpenStreetMap</a> contributors'

/**
 * Mappa dei giri. Nessuna immagine di marker: solo circleMarker e divIcon. Le uniche richieste
 * esterne sono le tessere OpenStreetMap. Le etichette (testo libero) non passano mai come HTML.
 */
@Component({
  selector: 'app-mappa-giri',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #contenitore class="giri-mappa" [style.height]="altezza"></div>`,
  // isolation: gli z-index di Leaflet (fino a 1000) non devono coprire menu e dialog.
  styles: [
    `
      :host {
        display: block;
        isolation: isolate;
      }
      .giri-mappa {
        width: 100%;
        border-radius: var(--radius-lg);
      }
      /* Elementi creati da Leaflet: senza ng-deep gli stili del componente non li raggiungono. */
      :host ::ng-deep .giri-icona:focus-visible {
        outline: 3px solid #1c1917;
        outline-offset: 2px;
        box-shadow: 0 0 0 2px #ffffff;
      }
      :host ::ng-deep path.giri-sciolto:focus-visible {
        outline: none;
        stroke: #1c1917;
        stroke-width: 5px;
      }
    `,
  ],
})
export class MappaGiriComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() linee: LineaMappa[] = []
  @Input() puntiSciolti: PuntoMappa[] = []
  @Input() spostabile = false
  @Input() altezza = '420px'
  /**
   * Zoom massimo a cui arriva l'adattamento della vista (default 15). Si abbassa quando c'e' un
   * solo punto o un punto di ripiego (centro dell'Italia per una sede senza coordinate). Vale
   * dal successivo adattamento: cambiarlo da solo non muove la vista.
   */
  @Input() zoomMassimo?: number

  @Output() readonly puntoSelezionato = new EventEmitter<string>()
  @Output() readonly puntoSpostato = new EventEmitter<{ id: string; lat: number; lon: number }>()

  @ViewChild('contenitore', { static: true }) private contenitore!: ElementRef<HTMLDivElement>

  private readonly L = inject(LEAFLET)
  private readonly zona = inject(NgZone)
  private mappa: MappaLeaflet | null = null
  private strati: LayerGroup | null = null
  /** Id dei punti a cui e' stata adattata la vista. */
  private inquadrati = ''
  /** Punti da riadattare quando il contenitore, nato a dimensione zero, ne prende una. */
  private daRiadattare: [number, number][] | null = null
  private osservatore: ResizeObserver | null = null
  /** Elementi raggiungibili da tastiera, per id del punto: serve a rendere il focus. */
  private readonly elementi = new Map<string, HTMLElement | SVGElement>()

  ngAfterViewInit(): void {
    // Fuori dalla zona: trascinamento e movimento del mouse non devono far girare Angular.
    this.zona.runOutsideAngular(() => {
      this.mappa = this.L.map(this.contenitore.nativeElement).setView(CENTRO_ITALIA, 5)
      this.L.tileLayer(TESSERE, {
        maxZoom: 19,
        attribution: ATTRIBUZIONE,
        // Il server delle tessere rifiuta le richieste senza Referer: esce solo l'origine.
        referrerPolicy: 'strict-origin-when-cross-origin',
      }).addTo(this.mappa)
      this.strati = this.L.layerGroup().addTo(this.mappa)
      this.disegna()
      this.osservatore = new ResizeObserver(() => this.ridimensiona())
      this.osservatore.observe(this.contenitore.nativeElement)
    })
  }

  ngOnChanges(modifiche: SimpleChanges): void {
    if (!this.mappa) return
    this.zona.runOutsideAngular(() => {
      if (modifiche['altezza']) {
        // L'altezza del binding non e' ancora nel DOM: la si scrive prima di rimisurare.
        this.contenitore.nativeElement.style.height = this.altezza
        this.mappa?.invalidateSize()
      }
      this.disegna()
    })
  }

  ngOnDestroy(): void {
    this.osservatore?.disconnect()
    this.osservatore = null
    this.elementi.clear()
    this.daRiadattare = null
    this.mappa?.remove()
    this.mappa = null
    this.strati = null
    this.inquadrati = ''
  }

  private disegna(): void {
    const { mappa, strati } = this
    if (!mappa || !strati) return
    // Il ridisegno butta via gli elementi: si ricorda chi aveva il focus.
    const conFocus = [...this.elementi].find(([, el]) => el === document.activeElement)?.[0]
    this.elementi.clear()
    strati.clearLayers()
    const tutti: [number, number][] = []
    const depositi = new Set<string>()

    for (const linea of this.linee) {
      const percorso = linea.punti.map((p): [number, number] => [p.lat, p.lon])
      const deposito = linea.deposito
      if (deposito) {
        const qui: [number, number] = [deposito.lat, deposito.lon]
        percorso.unshift(qui)
        percorso.push(qui)
        if (!depositi.has(deposito.id)) {
          depositi.add(deposito.id)
          tutti.push(qui)
          this.disegnaDeposito(deposito).addTo(strati)
        }
      }
      // Bordo bianco sotto la linea: il colore del giro si stacca anche sulle tessere.
      this.L.polyline(percorso, { color: '#ffffff', weight: 7, interactive: false }).addTo(strati)
      this.L.polyline(percorso, { color: linea.colore, weight: 3 }).addTo(strati)
      linea.punti.forEach((punto, i) => {
        tutti.push([punto.lat, punto.lon])
        this.disegnaMarker(punto, linea.colore, String(punto.numero ?? i + 1), strati)
      })
    }

    for (const punto of this.puntiSciolti) {
      tutti.push([punto.lat, punto.lon])
      if (this.spostabile) {
        // Un circleMarker non si trascina: qui serve un marker con divIcon.
        this.disegnaMarker(punto, COLORE_SCIOLTO, String(punto.numero ?? ''), strati)
        continue
      }
      const cerchio = this.L.circleMarker([punto.lat, punto.lon], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: COLORE_SCIOLTO,
        fillOpacity: 1,
        className: 'giri-sciolto',
      })
      // Un nodo di testo: una stringa verrebbe interpretata come HTML.
      cerchio.bindTooltip(this.elemento(punto.etichetta))
      cerchio.on('click', () => this.seleziona(punto.id))
      cerchio.addTo(strati)
      // Il tooltip su focus e blur lo aggancia Leaflet insieme al layer.
      this.accessibile(cerchio.getElement() as SVGElement, punto, String(punto.numero ?? ''))
    }

    this.inquadra(mappa, tutti)
    if (conFocus !== undefined) this.elementi.get(conFocus)?.focus({ preventScroll: true })
  }

  /**
   * La vista si adatta al primo disegno e quando si aggiungono o tolgono punti. Se un punto
   * cambia solo posizione (trascinamento) resta dov'e': zoom e centro sono dell'utente.
   */
  private inquadra(mappa: MappaLeaflet, tutti: [number, number][]): void {
    const depositi = this.linee.flatMap(l => (l.deposito ? [`d:${l.deposito.id}`] : []))
    const punti = [...this.linee.flatMap(l => l.punti), ...this.puntiSciolti].map(p => `p:${p.id}`)
    const insieme = JSON.stringify([...new Set([...depositi, ...punti])].sort())
    if (insieme === this.inquadrati) return
    this.inquadrati = insieme
    if (!tutti.length) {
      this.daRiadattare = null
      return
    }
    // A dimensione zero lo zoom calcolato e' sbagliato: si rifa' quando il contenitore si vede.
    this.daRiadattare = this.haDimensione() ? null : tutti
    this.adatta(mappa, tutti)
  }

  private adatta(mappa: MappaLeaflet, tutti: [number, number][]): void {
    mappa.fitBounds(tutti, { padding: [24, 24], maxZoom: this.zoomMassimo ?? ZOOM_MASSIMO })
  }

  private haDimensione(): boolean {
    const el = this.contenitore.nativeElement
    return el.clientWidth > 0 && el.clientHeight > 0
  }

  private ridimensiona(): void {
    const mappa = this.mappa
    if (!mappa) return
    mappa.invalidateSize()
    if (this.daRiadattare && this.haDimensione()) {
      this.adatta(mappa, this.daRiadattare)
      this.daRiadattare = null
    }
  }

  private disegnaMarker(punto: PuntoMappa, colore: string, testo: string, su: LayerGroup): void {
    const marker = this.L.marker([punto.lat, punto.lon], {
      icon: this.icona('giri-icona', testo, colore, '50%'),
      title: punto.etichetta,
      draggable: this.spostabile,
      // Con `keyboard` Leaflet mette da se' tabindex e role=button.
      keyboard: this.puntoSelezionato.observed,
    })
    marker.on('click', () => this.seleziona(punto.id))
    if (this.spostabile) {
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng()
        this.zona.run(() => this.puntoSpostato.emit({ id: punto.id, lat, lon: lng }))
      })
    }
    marker.addTo(su)
    this.accessibile(marker.getElement() as HTMLElement, punto, testo)
  }

  /**
   * Selezione da tastiera, dopo addTo (prima l'elemento non esiste). Su un divIcon Invio non
   * genera un click e i circleMarker non sono nemmeno raggiungibili con Tab.
   */
  private accessibile(el: HTMLElement | SVGElement, punto: PuntoMappa, numero: string): void {
    el.setAttribute('aria-label', numero ? `${numero}. ${punto.etichetta}` : punto.etichetta)
    // Un pulsante che non fa nulla confonde: senza chi ascolta il punto e' solo un'immagine.
    if (!this.puntoSelezionato.observed) {
      el.setAttribute('role', 'img')
      return
    }
    el.setAttribute('tabindex', '0')
    el.setAttribute('role', 'button')
    el.addEventListener('keydown', evento => {
      const { key, repeat } = evento as KeyboardEvent
      if (key !== 'Enter' && key !== ' ') return
      evento.preventDefault() // Spazio scorrerebbe la pagina.
      if (!repeat) this.seleziona(punto.id)
    })
    this.elementi.set(punto.id, el)
  }

  private disegnaDeposito(deposito: PuntoMappa): Marker {
    return this.L.marker([deposito.lat, deposito.lon], {
      icon: this.icona('giri-icona-deposito', 'D', COLORE_DEPOSITO, '4px'),
      title: deposito.etichetta,
      keyboard: false,
      draggable: false,
    })
  }

  private icona(classe: string, testo: string, colore: string, raggio: string) {
    const html = this.elemento(testo)
    Object.assign(html.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '26px',
      height: '26px',
      boxSizing: 'border-box',
      border: '2px solid #ffffff',
      borderRadius: raggio,
      backgroundColor: colore,
      color: '#ffffff',
      fontWeight: '700',
    })
    // className sostituisce quello di default, che disegna un riquadro bianco.
    return this.L.divIcon({ className: classe, html, iconSize: [26, 26], iconAnchor: [13, 13] })
  }

  private elemento(testo: string): HTMLElement {
    const el = document.createElement('span')
    el.textContent = testo
    return el
  }

  private seleziona(id: string): void {
    this.zona.run(() => this.puntoSelezionato.emit(id))
  }
}
