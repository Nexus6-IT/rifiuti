type Chiave = ReadonlyArray<string | number>

/**
 * Confronto di chiavi composte, elemento per elemento. Le stringhe si confrontano per code unit e
 * non con `localeCompare`: l'esito non deve dipendere dalla lingua del server.
 */
function confronta(a: Chiave, b: Chiave): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i]) return -1
    if (a[i] > b[i]) return 1
  }
  return 0
}

/** Copia ordinata per chiave crescente. */
export function ordinaPer<T>(elenco: readonly T[], chiave: (x: NoInfer<T>) => Chiave): T[] {
  return elenco
    .map(x => ({ x, k: chiave(x) }))
    .sort((a, b) => confronta(a.k, b.k))
    .map(({ x }) => x)
}

/** Elemento con la chiave minima; undefined se l'elenco è vuoto. */
export function minimoPer<T>(
  elenco: readonly T[],
  chiave: (x: NoInfer<T>) => Chiave
): T | undefined {
  let minimo: { x: T; k: Chiave } | undefined
  for (const x of elenco) {
    const k = chiave(x)
    if (!minimo || confronta(k, minimo.k) < 0) minimo = { x, k }
  }
  return minimo?.x
}
