import type { CalcoloDistanze } from './tipi'

/** Raggio medio della Terra (IUGG). */
const RAGGIO_KM = 6371.0088
const rad = (gradi: number): number => (gradi * Math.PI) / 180

/** Formula dell'emisenoverso (haversine). */
export const distanzeInLineaDAria: CalcoloDistanze = {
  km(a, b) {
    const h =
      Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2
    // Il tetto a 1 evita NaN agli antipodi, dove l'arrotondamento può superarlo.
    return 2 * RAGGIO_KM * Math.asin(Math.min(1, Math.sqrt(h)))
  },
}
