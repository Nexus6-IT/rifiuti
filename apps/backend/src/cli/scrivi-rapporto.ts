import { chmodSync, writeFileSync } from 'fs'

/**
 * Scrive un rapporto delle CLI con modo 600 anche se il file esisteva gia' (`mode` di
 * `writeFileSync` vale solo alla creazione, quindi si fa anche `chmod`).
 */
export function scriviRapportoRiservato(percorso: string, contenuto: string): void {
  writeFileSync(percorso, contenuto, { mode: 0o600 })
  chmodSync(percorso, 0o600)
}
