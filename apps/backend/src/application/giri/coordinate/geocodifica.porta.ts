import type { Punto } from './coordinate.tipi'

/** Porta verso il servizio esterno di geocodifica. */
export const GEOCODIFICA = Symbol('GEOCODIFICA')

/**
 * Indirizzo di un'AZIENDA: l'unico dato che puo' uscire. Si costruisce solo con
 * `indirizzoGeocodificabile`, che rifiuta le persone fisiche.
 */
export interface IndirizzoAzienda {
  via: string
  civico: string
  cap: string
  comune: string
  provincia: string
}

/** I messaggi non contengono MAI l'indirizzo cercato: finiscono nei log. */
export class GeocodificaNonRiuscitaError extends Error {
  constructor(
    motivo: string,
    /** `true` = il servizio funziona, e' questo indirizzo a non andare (rifiutato, risposta non valida). */
    readonly soloIndirizzo = false
  ) {
    super(`Geocodifica: ${motivo}`)
    this.name = 'GeocodificaNonRiuscitaError'
  }
}

export interface GeocodificaPorta {
  /** `null` = indirizzo non trovato; eccezione = errore di rete o del servizio. */
  geocodifica(indirizzo: IndirizzoAzienda): Promise<Punto | null>
}

/**
 * Kill switch: la geocodifica esterna e' SPENTA di default, parte solo con
 * `GEOCODIFICA_ESTERNA_ATTIVA=true` (spazi e maiuscole ignorati). Ogni altro valore la lascia spenta.
 */
export function geocodificaEsternaAttiva(env: NodeJS.ProcessEnv): boolean {
  return env.GEOCODIFICA_ESTERNA_ATTIVA?.trim().toLowerCase() === 'true'
}
