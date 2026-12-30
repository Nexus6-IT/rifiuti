import type { OrigineCoordinate } from '@prisma/client'
import type { IndirizzoAzienda } from './geocodifica.porta'

export type { Punto } from '../../../domain/giri/tipi'

export const FILTRI_COORDINATE = ['da-sistemare', 'tutte'] as const
export type FiltroCoordinate = (typeof FILTRI_COORDINATE)[number]

/** Rettangolo che contiene l'Italia, lo stesso usato per i centri dei comuni. */
export const LIMITI_ITALIA = {
  lat: { min: 35.4, max: 47.1 },
  lon: { min: 6.6, max: 18.6 },
} as const

/** Sede come la mostra la pagina delle coordinate. */
export interface SedeCoordinate {
  sedeId: string
  dittaId: string
  ragioneSociale: string
  denominazione: string | null
  indirizzo: string
  comune: string
  provincia: string
  latitudine: number | null
  longitudine: number | null
  origine: OrigineCoordinate | null
  daConfermare: boolean
  personaFisica: boolean
}

/** Conteggi di un giro del job. */
export interface EsitoCalcoloCoordinate {
  elaborate: number
  geocodificate: number
  centroComune: number
  mancanti: number
  daConfermare: number
}

/**
 * Persona fisica = ditta senza partita IVA. Nel dubbio persona fisica: un valore che non puo' essere una
 * partita IVA (non 11 cifre, o tutti zeri di riempimento) vale come assente.
 */
export function personaFisica(partitaIva: string | null | undefined): boolean {
  const valore = partitaIva?.trim() ?? ''
  return !/^\d{11}$/.test(valore) || /^0+$/.test(valore)
}

/**
 * UNICO punto in cui un indirizzo diventa inviabile all'esterno: `null` per le persone fisiche e per gli
 * indirizzi incompleti (in quei casi vale il centro del comune).
 */
export function indirizzoGeocodificabile(
  sede: IndirizzoAzienda & { partitaIva: string | null | undefined }
): IndirizzoAzienda | null {
  if (personaFisica(sede.partitaIva)) return null
  const indirizzo: IndirizzoAzienda = {
    via: sede.via.trim(),
    civico: sede.civico.trim(),
    cap: sede.cap.trim(),
    comune: sede.comune.trim(),
    provincia: sede.provincia.trim().toUpperCase(),
  }
  return Object.values(indirizzo).every(v => v !== '') ? indirizzo : null
}
