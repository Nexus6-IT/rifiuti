import { minimoPer, ordinaPer } from './chiavi'
import type { BloccoRitiro, CalcoloDistanze, Fascia, Punto } from './tipi'

interface ConPunto {
  id: string
  punto: Punto
}

export interface TappaOrdinabile extends ConPunto {
  creatoIl: string
  fascia: Fascia
  blocco: BloccoRitiro | null
}

/** Sotto questa soglia (km) un'inversione non è un miglioramento ma rumore: garantisce la fine del 2-opt. */
const MIGLIORIA_MINIMA_KM = 1e-9
/**
 * Tetto al lavoro del 2-opt, in coppie di tappe confrontate: un giro di 100 tappe finisce molto prima, uno
 * di 1000 si ferma al percorso trovato fin lì. Conta i confronti e non il tempo: l'esito resta lo stesso
 * su ogni server.
 */
const CONFRONTI_MASSIMI = 1_000_000
const SEGMENTI: readonly Fascia[] = ['MATTINA', null, 'POMERIGGIO']

/** Nearest-neighbour. Senza partenza comincia dalla tappa con (lat, lon, id) minimo. */
export function vicinoPiuVicino<T extends ConPunto>(
  partenza: Punto | null,
  tappe: readonly T[],
  distanze: CalcoloDistanze
): T[] {
  const restanti = new Set(tappe)
  const percorso: T[] = []
  let qui = partenza
  while (restanti.size > 0) {
    const da = qui
    const prossima = minimoPer([...restanti], t =>
      da ? [distanze.km(da, t.punto), t.id] : [t.punto.lat, t.punto.lon, t.id]
    ) as T
    restanti.delete(prossima)
    percorso.push(prossima)
    qui = prossima.punto
  }
  return percorso
}

/**
 * 2-opt con estremi fissi: la partenza (o, se manca, la prima tappa) e l'ultima tappa non si muovono,
 * così il segmento seguente e il ritorno non peggiorano. Applica la prima miglioria trovata e ricomincia,
 * finché ce n'è una o fino a `CONFRONTI_MASSIMI`.
 */
export function sciogliIncroci<T extends ConPunto>(
  partenza: Punto | null,
  tappe: readonly T[],
  distanze: CalcoloDistanze
): T[] {
  const percorso = [...tappe]
  const punto = (i: number): Punto => (i < 0 && partenza ? partenza : percorso[i].punto)
  const prima = partenza ? 0 : 1
  const ultima = percorso.length - 2

  // Lunghezza del tratto che arriva a ogni tappa: cambia solo dopo una miglioria.
  const tratti: number[] = []
  const misura = (): void => {
    for (let i = prima; i < percorso.length; i++) tratti[i] = distanze.km(punto(i - 1), punto(i))
  }
  misura()

  let confronti = 0
  const miglioraUnaVolta = (): boolean => {
    for (let i = prima; i < ultima; i++) {
      for (let j = i + 1; j <= ultima; j++) {
        if (++confronti > CONFRONTI_MASSIMI) return false
        const adesso = tratti[i] + tratti[j + 1]
        const invertito = distanze.km(punto(i - 1), punto(j)) + distanze.km(punto(i), punto(j + 1))
        if (adesso - invertito > MIGLIORIA_MINIMA_KM) {
          percorso.splice(i, j - i + 1, ...percorso.slice(i, j + 1).reverse())
          misura()
          return true
        }
      }
    }
    return false
  }
  while (miglioraUnaVolta());
  return percorso
}

/**
 * Ordine di passaggio: MATTINA, senza fascia, POMERIGGIO; dentro ogni fascia il percorso più corto
 * che l'euristica trova. I bloccati con `ordineGiro` si inseriscono dopo, alla loro posizione: se il
 * giro è più corto, o la posizione è già di un altro bloccato, vanno alla prima possibile.
 */
export function ordinaTappe<T extends TappaOrdinabile>(
  tappe: readonly T[],
  deposito: Punto | null,
  distanze: CalcoloDistanze
): T[] {
  const ordineFisso = (t: T): number | null => t.blocco?.ordineGiro ?? null
  const percorso: T[] = []
  for (const fascia of SEGMENTI) {
    const segmento = tappe.filter(t => t.fascia === fascia && ordineFisso(t) === null)
    const partenza = percorso.length > 0 ? percorso[percorso.length - 1].punto : deposito
    percorso.push(
      ...sciogliIncroci(partenza, vicinoPiuVicino(partenza, segmento, distanze), distanze)
    )
  }

  const fissi = ordinaPer(
    tappe.filter(t => ordineFisso(t) !== null),
    t => [ordineFisso(t) ?? 0, t.creatoIl, t.id]
  )
  let primaLibera = 0
  for (const t of fissi) {
    const voluta = Math.max((ordineFisso(t) ?? 0) - 1, primaLibera)
    const indice = Math.min(voluta, percorso.length)
    percorso.splice(indice, 0, t)
    primaLibera = indice + 1
  }
  return percorso
}

/** Deposito, tappe, deposito; senza deposito solo fra le tappe. Non arrotondato. */
export function kmPercorso(
  punti: readonly Punto[],
  deposito: Punto | null,
  distanze: CalcoloDistanze
): number {
  if (punti.length === 0) return 0
  const percorso = deposito ? [deposito, ...punti, deposito] : punti
  let km = 0
  for (let i = 1; i < percorso.length; i++) km += distanze.km(percorso[i - 1], percorso[i])
  return km
}
