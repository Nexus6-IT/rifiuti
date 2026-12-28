import { InjectionToken } from '@angular/core'
import * as L from 'leaflet'

/** Leaflet dietro un token: nei test si passa un finto, senza tessere chieste in rete. */
export const LEAFLET = new InjectionToken<typeof import('leaflet')>('LEAFLET', {
  providedIn: 'root',
  factory: () => L,
})
