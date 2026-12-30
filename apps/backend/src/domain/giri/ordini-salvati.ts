import { ORDINE_GIRO_MASSIMO } from '../ritiri/validazione'
import type { RitiroPianificabile } from './tipi'

/** Ritiro con FIR senza ordine: non si può scrivere, in distinta finisce in fondo. */
const restaSenzaOrdine = (r: RitiroPianificabile): boolean =>
  r.blocco?.motivo === 'FIR' && r.blocco.ordineGiro === null

/** Stesso ordine: la distinta mette prima il ritiro creato prima, poi l'id minore. */
const natoPrima = (a: RitiroPianificabile, b: RitiroPianificabile): boolean =>
  a.creatoIl === b.creatoIl ? a.id < b.id : a.creatoIl < b.creatoIl

/**
 * L'`ordine_giro` da salvare per ogni tappa, perché la distinta e l'app dell'autista (che dentro un mezzo
 * ordinano per quel valore, prima della fascia) riportino le tappe come nell'anteprima. Gli ordini dei
 * ritiri fermi non si toccano: gli altri si numerano intorno, sempre crescenti, con la posizione quando si
 * può e saltando numeri quando serve. null = non si salva.
 *
 * `impossibili`: i fermi il cui ordine non può stare dopo le tappe che li precedono, o così alto da non
 * lasciare numeri validi (`ORDINE_GIRO_MASSIMO`) alle tappe che li seguono. Un giro uscito da
 * `ordinaTappe` non ne ha: mette i fermi per ordine crescente, ognuno al posto che il suo numero indica;
 * solo i fermi con lo stesso numero scalano uno dietro l'altro, il primo creato davanti, come in distinta.
 */
export function ordiniSalvati(tappe: readonly RitiroPianificabile[]): {
  ordini: Array<number | null>
  impossibili: RitiroPianificabile[]
} {
  // Il valore più alto che lascia posto alle tappe seguenti, fino al prossimo ordine fisso.
  const massimi: number[] = []
  let massimo = Infinity
  for (let i = tappe.length - 1; i >= 0; i--) {
    massimo = tappe[i].blocco?.ordineGiro ?? (restaSenzaOrdine(tappe[i]) ? massimo : massimo - 1)
    massimi[i] = massimo
  }

  const impossibili = new Set<RitiroPianificabile>()
  let ultimo = 0
  let fermoPrecedente: RitiroPianificabile | null = null
  let ultimoFermo: RitiroPianificabile | null = null
  const ordini = tappe.map((r, i) => {
    if (restaSenzaOrdine(r)) return null
    const fisso = r.blocco?.ordineGiro ?? null
    if (fisso === null) {
      ultimo = Math.max(ultimo + 1, Math.min(i + 1, massimi[i]))
      ultimoFermo = null
      if (ultimo > ORDINE_GIRO_MASSIMO) impossibili.add(fermoPrecedente ?? r)
      return ultimo
    }
    const pariInOrdine = fisso === ultimo && ultimoFermo !== null && natoPrima(ultimoFermo, r)
    if (fisso <= ultimo && !pariInOrdine) impossibili.add(r)
    ultimo = Math.max(ultimo, fisso)
    ultimoFermo = fermoPrecedente = r
    return fisso
  })
  return { ordini, impossibili: [...impossibili] }
}
