import { VoceRegistro } from './modello'

function segmenti(url: string): string[] {
  return url
    .split(/[?#]/)[0]
    .split('/')
    .filter(s => s.length > 0)
}

/** Numero di segmenti statici combacianti; null se il modello non combacia. */
function confronta(modello: string, effettivi: string[]): number | null {
  const attesi = segmenti(modello)
  if (attesi.length !== effettivi.length) return null
  let statici = 0
  for (let i = 0; i < attesi.length; i++) {
    if (attesi[i].startsWith(':')) continue
    if (attesi[i] !== effettivi[i]) return null
    statici++
  }
  return statici
}

/** Trova la voce di una URL: un segmento statico vince su `:parametro`. */
export function trovaVoce(url: string, voci: readonly VoceRegistro[]): VoceRegistro | null {
  const effettivi = segmenti(url)
  let migliore: { voce: VoceRegistro; statici: number } | null = null
  for (const voce of voci) {
    for (const modello of [voce.rotta, ...(voce.alias ?? [])]) {
      const statici = confronta(modello, effettivi)
      if (statici !== null && (!migliore || statici > migliore.statici)) {
        migliore = { voce, statici }
      }
    }
  }
  return migliore?.voce ?? null
}
