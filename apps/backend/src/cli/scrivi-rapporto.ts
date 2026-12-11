import { closeSync, constants, fchmodSync, ftruncateSync, openSync, writeSync } from 'fs'

/**
 * Scrive un rapporto delle CLI riservato: il file e' sempre a modo 600 e il contenuto non
 * viene mai scritto con un modo diverso.
 *
 * Si apre il file SENZA troncarlo (`O_CREAT` con `mode` 600 per i file nuovi), si imposta 600
 * sul descrittore (`fchmod`) e solo dopo si tronca e si scrive: cosi' su un file preesistente
 * a 644 il contenuto vecchio resta leggibile solo fino al `fchmod` e quello nuovo non e' mai
 * visibile con i permessi vecchi. `O_NOFOLLOW` rifiuta un symlink preesistente (errore
 * `ELOOP`): il rapporto non puo' essere dirottato su un altro file.
 */
export function scriviRapportoRiservato(percorso: string, contenuto: string): void {
  const fd = openSync(
    percorso,
    constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600
  )
  try {
    fchmodSync(fd, 0o600)
    ftruncateSync(fd, 0)
    const dati = Buffer.from(contenuto, 'utf8')
    let scritti = 0
    while (scritti < dati.length) {
      scritti += writeSync(fd, dati, scritti, dati.length - scritti)
    }
  } finally {
    closeSync(fd)
  }
}
