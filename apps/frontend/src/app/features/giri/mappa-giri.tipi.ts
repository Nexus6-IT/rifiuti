export interface PuntoMappa {
  id: string
  lat: number
  lon: number
  etichetta: string
  numero?: number
}

export interface LineaMappa {
  id: string
  colore: string
  punti: PuntoMappa[]
  deposito: PuntoMappa | null
}
