import { GuidaPagina } from '../modello'

export const MAX_PAROLE_PASSO = 20
export const MAX_PAROLE_TESTO = 25

export const VERBI_AMMESSI: readonly string[] = [
  'Premi',
  'Scrivi',
  'Scegli',
  'Controlla',
  'Apri',
  'Aspetta',
  'Trova',
  'Leggi',
  'Guarda',
  'Cambia',
  'Chiudi',
  'Conferma',
  'Togli',
  'Aggiungi',
  'Stampa',
  'Scarica',
  'Vai',
  'Usa',
  'Ripeti',
  'Trascina',
  'Carica',
  'Accendi',
  'Spegni',
  'Copia',
  'Segna',
]

export const PAROLE_VIETATE: readonly string[] = [
  'clicca',
  'cliccare',
  'click',
  'seleziona',
  'digita',
  'è possibile',
  'si consiglia',
  'eventualmente',
  'record',
  'tenant',
  'flag',
  'query',
  'rotta',
  'endpoint',
  'database',
  'backend',
  'frontend',
]

export const contaParole = (frase: string): number =>
  frase
    .replace(/\*\*/g, '')
    .split(/\s+/)
    .filter(p => /[\p{L}\p{N}]/u.test(p)).length

/** Divide su . ! ? e ':' seguiti da spazio (cosi' 'P.IVA' resta intera). */
const frasi = (testo: string): string[] =>
  testo
    .split(/(?<=[.!?:])\s+/)
    .map(f => f.trim())
    .filter(f => f.length > 0)

/** Il grassetto riporta le etichette dello schermo: li' una parola vietata puo' comparire. */
const vietata = (testo: string): string | null => {
  const pulito = testo.replace(/\*\*(.+?)\*\*/g, ' ')
  return (
    PAROLE_VIETATE.find(p =>
      new RegExp(`(?<![\\p{L}\\p{N}])${p}(?![\\p{L}\\p{N}])`, 'iu').test(pulito)
    ) ?? null
  )
}

/** Le violazioni delle regole di linguaggio di una scheda, una riga ciascuna. */
export function controllaLinguaggio(s: GuidaPagina): string[] {
  const out: string[] = []
  const errore = (campo: string, motivo: string, testo: string): void => {
    out.push(`${s.rotta} ${campo}: ${motivo}: ${testo}`)
  }
  const testo = (campo: string, valore: string | undefined, max: number | null): void => {
    if (valore === undefined) return
    if (!valore.trim()) errore(campo, 'vuoto', valore)
    const parola = vietata(valore)
    if (parola) errore(campo, `parola vietata "${parola}"`, valore)
    if (max === null) return
    for (const f of frasi(valore)) {
      if (contaParole(f) > max) errore(campo, `più di ${max} parole`, f)
    }
  }

  testo('titolo', s.titolo, null)
  testo('comeSiArriva', s.comeSiArriva, MAX_PAROLE_TESTO)
  testo('aCosaServe', s.aCosaServe, MAX_PAROLE_TESTO)
  s.cosaVedi.forEach((c, i) => {
    testo(`cosaVedi[${i}].nome`, c.nome, null)
    testo(`cosaVedi[${i}].testo`, c.testo, MAX_PAROLE_TESTO)
  })
  s.comeSiFa.forEach((p, i) => {
    testo(`comeSiFa[${i}].titolo`, p.titolo, null)
    p.passi.forEach((passo, j) => {
      testo(`comeSiFa[${i}].passi[${j}]`, passo, MAX_PAROLE_PASSO)
      const primo = passo
        .replace(/\*\*/g, '')
        .trim()
        .split(/\s+/)[0]
        .replace(/[^\p{L}]/gu, '')
      if (!VERBI_AMMESSI.includes(primo) && primo !== 'Per') {
        errore(`comeSiFa[${i}].passi[${j}]`, 'non inizia con un verbo ammesso', passo)
      }
    })
    testo(`comeSiFa[${i}].risultato`, p.risultato, MAX_PAROLE_TESTO)
  })
  s.parole?.forEach((p, i) => testo(`parole[${i}]`, p.significato, MAX_PAROLE_TESTO))
  s.attenzione?.forEach((a, i) => testo(`attenzione[${i}]`, a, MAX_PAROLE_TESTO))
  s.tour?.forEach((t, i) => {
    testo(`tour[${i}].titolo`, t.titolo, null)
    testo(`tour[${i}].testo`, t.testo, MAX_PAROLE_TESTO)
  })
  return out
}
