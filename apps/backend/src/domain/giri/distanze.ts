import type { CalcoloDistanze } from './tipi'

/** Raggio medio della Terra (IUGG). */
const RAGGIO_KM = 6371.0088
// Riferimenti diretti: la pianificazione chiama la formula milioni di volte.
const { PI, asin, cos, min, sin, sqrt } = Math
const rad = (gradi: number): number => (gradi * PI) / 180

/** Formula dell'emisenoverso (haversine). */
export const distanzeInLineaDAria: CalcoloDistanze = {
  km(a, b) {
    const h =
      sin(rad(b.lat - a.lat) / 2) ** 2 +
      cos(rad(a.lat)) * cos(rad(b.lat)) * sin(rad(b.lon - a.lon) / 2) ** 2
    // Il tetto a 1 evita NaN agli antipodi, dove l'arrotondamento può superarlo.
    return 2 * RAGGIO_KM * asin(min(1, sqrt(h)))
  },
}
