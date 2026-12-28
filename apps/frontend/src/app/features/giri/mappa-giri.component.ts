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
    `,
  ],
})
export class MappaGiriComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() linee: LineaMappa[] = []
  @Input() puntiSciolti: PuntoMappa[] = []
  @Input() spostabile = false
  @Input() altezza = '420px'

  @Output() readonly puntoSelezionato = new EventEmitter<string>()
  @Output() readonly puntoSpostato = new EventEmitter<{ id: string; lat: number; lon: number }>()

  @ViewChild('contenitore', { static: true }) private contenitore!: ElementRef<HTMLDivElement>

  private readonly L = inject(LEAFLET)
  private readonly zona = inject(NgZone)
  private mappa: MappaLeaflet | null = null
  private strati: LayerGroup | null = null
  /** Id dei punti a cui e' stata adattata la vista. */
  private inquadrati = ''

  ngAfterViewInit(): void {
    // Fuori dalla zona: trascinamento e movimento del mouse non devono far girare Angular.
    this.zona.runOutsideAngular(() => {
      this.mappa = this.L.map(this.contenitore.nativeElement).setView(CENTRO_ITALIA, 5)
      this.L.tileLayer(TESSERE, {
        maxZoom: 19,
        attribution: '© OpenStreetMap contributors',
        // Il server delle tessere rifiuta le richieste senza Referer: esce solo l'origine.
        referrerPolicy: 'strict-origin-when-cross-origin',
      }).addTo(this.mappa)
      this.strati = this.L.layerGroup().addTo(this.mappa)
      this.disegna()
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
    this.mappa?.remove()
    this.mappa = null
    this.strati = null
    this.inquadrati = ''
  }

  private disegna(): void {
    const { mappa, strati } = this
    if (!mappa || !strati) return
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
      this.L.polyline(percorso, { color: linea.colore, weight: 3, opacity: 0.8 }).addTo(strati)
      linea.punti.forEach((punto, i) => {
        tutti.push([punto.lat, punto.lon])
        this.disegnaMarker(punto, linea.colore, String(punto.numero ?? i + 1)).addTo(strati)
      })
    }

    for (const punto of this.puntiSciolti) {
      tutti.push([punto.lat, punto.lon])
      if (this.spostabile) {
        // Un circleMarker non si trascina: qui serve un marker con divIcon.
        this.disegnaMarker(punto, COLORE_SCIOLTO, String(punto.numero ?? '')).addTo(strati)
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
    }

    this.inquadra(mappa, tutti)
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
    if (tutti.length) mappa.fitBounds(tutti, { padding: [24, 24], maxZoom: 15 })
  }

  private disegnaMarker(punto: PuntoMappa, colore: string, testo: string): Marker {
    const marker = this.L.marker([punto.lat, punto.lon], {
      icon: this.icona('giri-icona', testo, colore, '50%'),
      title: punto.etichetta,
      draggable: this.spostabile,
    })
    marker.on('click', () => this.seleziona(punto.id))
    if (this.spostabile) {
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng()
        this.zona.run(() => this.puntoSpostato.emit({ id: punto.id, lat, lon: lng }))
      })
    }
    return marker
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
