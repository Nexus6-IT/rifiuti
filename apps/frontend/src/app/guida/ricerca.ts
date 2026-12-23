import { GuidaPagina } from './modello'

export interface RisultatoRicerca {
  rotta: string
  titolo: string
  procedura?: { indice: number; titolo: string }
}

/** Parole che non aiutano a trovare una scheda. */
const VUOTE = new Set([
  'per',
  'un',
  'uno',
  'una',
  'il',
  'lo',
  'la',
  'i',
  'gli',
  'le',
  'di',
  'del',
  'della',
  'dei',
  'al',
  'alla',
  'da',
  'in',
  'con',
  'su',
  'e',
  'o',
  'a',
  'come',
  'si',
])

const normalizza = (testo: string): string =>
  testo.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/** Le parole cercate; dalle parole lunghe si toglie la vocale finale («cliente» trova «clienti»). */
function radici(testo: string): string[] {
  return normalizza(testo)
    .split(/[^a-z0-9]+/)
    .filter(p => p.length > 0 && !VUOTE.has(p))
    .map(p => (p.length > 4 ? p.replace(/[aeio]$/, '') : p))
}

/** Tutte le parole devono comparire; una scheda o procedura col titolo giusto va per prima. */
export function cercaNelleSchede(schede: GuidaPagina[], testo: string): RisultatoRicerca[] {
  const cercate = radici(testo)
  if (!cercate.length) return []
  const trovati: { punti: number; risultato: RisultatoRicerca }[] = []
  for (const s of schede) {
    const contorno = normalizza(
      [s.titolo, ...s.vociDiMenu, ...(s.parole ?? []).map(p => p.termine)].join(' ')
    )
    const titolo = normalizza(s.titolo)
    if (cercate.every(p => contorno.includes(p))) {
      trovati.push({
        punti: cercate.filter(p => titolo.includes(p)).length * 2 + 1,
        risultato: { rotta: s.rotta, titolo: s.titolo },
      })
    }
    s.comeSiFa.forEach((procedura, indice) => {
      const nome = normalizza(procedura.titolo)
      const dentro = cercate.filter(p => nome.includes(p)).length
      if (dentro === 0 || !cercate.every(p => `${nome} ${contorno}`.includes(p))) return
      trovati.push({
        punti: dentro * 2,
        risultato: {
          rotta: s.rotta,
          titolo: s.titolo,
          procedura: { indice, titolo: procedura.titolo },
        },
      })
    })
  }
  return trovati.sort((a, b) => b.punti - a.punti).map(t => t.risultato)
}
