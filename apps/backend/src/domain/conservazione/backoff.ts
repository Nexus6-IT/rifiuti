/** Minuti di attesa dopo il 1°, 2°, ... 5° tentativo transitorio fallito. */
export const BACKOFF_MINUTI: readonly number[] = [1, 5, 15, 60, 240]
export const MAX_TENTATIVI = 5

export type EsitoBackoff = { esaurito: true } | { esaurito: false; ritardoMs: number }

/**
 * Ritardo prima del prossimo tentativo.
 * `tentativiFalliti` = tentativi transitori gia' falliti (>= 1). Oltre MAX_TENTATIVI
 * si e' esauriti (-> ERRORE_VERSAMENTO). Se il conservatore chiede un'attesa piu'
 * lunga (`ritentaDopoMs`) vince quella.
 */
export function prossimoTentativo(tentativiFalliti: number, ritentaDopoMs?: number): EsitoBackoff {
  if (!Number.isInteger(tentativiFalliti) || tentativiFalliti < 1) {
    throw new Error('tentativiFalliti deve essere un intero >= 1')
  }
  if (tentativiFalliti > MAX_TENTATIVI) return { esaurito: true }
  const base = BACKOFF_MINUTI[tentativiFalliti - 1] * 60_000
  const richiesto = ritentaDopoMs !== undefined && ritentaDopoMs > 0 ? ritentaDopoMs : 0
  return { esaurito: false, ritardoMs: Math.max(base, richiesto) }
}
