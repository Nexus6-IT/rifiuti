import { Injectable } from '@nestjs/common'
import type { Punto } from '../../application/giri/coordinate/coordinate.tipi'
import {
  GeocodificaNonRiuscitaError,
  type GeocodificaPorta,
  type IndirizzoAzienda,
} from '../../application/giri/coordinate/geocodifica.porta'
import { LimitatoreUnSecondo } from './limitatore-un-secondo'

const URL_PREDEFINITO = 'https://nominatim.openstreetmap.org/search'
const USER_AGENT = 'WasteFlow-geocodifica/1.0'
const TIMEOUT_MS = 10_000

const rispostaNonValida = () => new GeocodificaNonRiuscitaError('risposta non valida', true)

/**
 * Geocodifica con Nominatim (OpenStreetMap), nel rispetto della sua policy: una richiesta al secondo e
 * User-Agent dell'applicazione. Riceve solo indirizzi di aziende (v. `indirizzoGeocodificabile`).
 */
@Injectable()
export class NominatimAdapter implements GeocodificaPorta {
  constructor(private readonly limitatore: LimitatoreUnSecondo) {}

  geocodifica(indirizzo: IndirizzoAzienda): Promise<Punto | null> {
    return this.limitatore.esegui(async () => {
      try {
        return await this.cerca(indirizzo)
      } catch (err) {
        if (err instanceof GeocodificaNonRiuscitaError) throw err
        throw new GeocodificaNonRiuscitaError(
          `richiesta non riuscita (${err instanceof Error ? err.name : 'errore'})`
        )
      }
    })
  }

  private async cerca(indirizzo: IndirizzoAzienda): Promise<Punto | null> {
    const risposta = await fetch(this.url(indirizzo), {
      headers: { 'User-Agent': USER_AGENT },
      // Un redirect porterebbe l'indirizzo a un host non previsto.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!risposta.ok)
      throw new GeocodificaNonRiuscitaError(`HTTP ${risposta.status}`, risposta.status === 400)
    const righe: unknown = await risposta.json().catch((err: { name?: string } | undefined) => {
      // Corpo non JSON; un'interruzione durante la lettura resta invece un errore di rete.
      throw err?.name === 'SyntaxError' ? rispostaNonValida() : err
    })
    if (!Array.isArray(righe)) throw rispostaNonValida()
    if (righe.length === 0) return null
    return this.punto(righe[0])
  }

  private url(i: IndirizzoAzienda): string {
    const url = new URL(process.env.NOMINATIM_URL?.trim() || URL_PREDEFINITO)
    url.search = new URLSearchParams({
      format: 'jsonv2',
      limit: '1',
      countrycodes: 'it',
      // «SNC» e simili non sono un numero: nella ricerca farebbero solo mancare la via.
      street: /\d/.test(i.civico) ? `${i.civico} ${i.via}` : i.via,
      postalcode: i.cap,
      city: i.comune,
      county: i.provincia,
    }).toString()
    return url.toString()
  }

  private punto(riga: unknown): Punto {
    const { lat, lon } = (riga ?? {}) as { lat?: unknown; lon?: unknown }
    // `parseFloat` e non `Number`: una stringa vuota non deve diventare 0.
    const punto = { lat: parseFloat(String(lat)), lon: parseFloat(String(lon)) }
    if (!(Math.abs(punto.lat) <= 90 && Math.abs(punto.lon) <= 180)) {
      throw rispostaNonValida()
    }
    return punto
  }
}
