export interface Frammento {
  testo: string
  forte: boolean
}

const GRASSETTO = /\*\*(.+?)\*\*/g

/** Divide un testo sui marcatori `**grassetto**`. Un `**` non chiuso resta testo normale. */
export function spezzaGrassetto(testo: string): Frammento[] {
  const out: Frammento[] = []
  let ultimo = 0
  for (const m of testo.matchAll(GRASSETTO)) {
    const inizio = m.index ?? 0
    if (inizio > ultimo) out.push({ testo: testo.slice(ultimo, inizio), forte: false })
    out.push({ testo: m[1], forte: true })
    ultimo = inizio + m[0].length
  }
  if (ultimo < testo.length) out.push({ testo: testo.slice(ultimo), forte: false })
  return out.length ? out : [{ testo, forte: false }]
}

const ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape di & < > " ' e poi `**x**` diventa `<strong>x</strong>`. */
export function inHtmlSicuro(testo: string): string {
  return testo.replace(/[&<>"']/g, c => ESCAPE[c]).replace(GRASSETTO, '<strong>$1</strong>')
}
