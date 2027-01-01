import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  writeSync,
} from 'fs'

/**
 * Scrive un rapporto delle CLI riservato: il file e' sempre a modo 600 e il contenuto non
 * viene mai scritto con un modo diverso.
 *
 * Si apre il file SENZA troncarlo (`O_CREAT` con `mode` 600 per i file nuovi), si verifica con
 * `fstat` che sia un file regolare senza altri hard link, si imposta 600 sul descrittore
 * (`fchmod`) e solo dopo si tronca e si scrive: cosi' su un file preesistente a 644 il
 * contenuto nuovo non e' mai visibile con i permessi vecchi. `O_NOFOLLOW` rifiuta un symlink
 * (`ELOOP`); il controllo su `nlink` rifiuta un hard link verso un altro file; `O_NONBLOCK`
 * evita che l'apertura di una FIFO resti in attesa (ENXIO). Ogni errore porta il percorso nel
 * messaggio e conserva il `code` originale.
 */
export function scriviRapportoRiservato(percorso: string, contenuto: string): void {
  let fd: number | undefined
  try {
    fd = openSync(
      percorso,
      constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600
    )
    const info = fstatSync(fd)
    if (!info.isFile()) {
      throw Object.assign(new Error('non e un file regolare'), { code: 'ENOTREG' })
    }
    if (info.nlink > 1) {
      throw Object.assign(new Error('il file ha piu di un hard link (nlink > 1)'), {
        code: 'EMLINK',
      })
    }
    fchmodSync(fd, 0o600)
    ftruncateSync(fd, 0)
    const dati = Buffer.from(contenuto, 'utf8')
    let scritti = 0
    while (scritti < dati.length) {
      scritti += writeSync(fd, dati, scritti, dati.length - scritti)
    }
    // Su disco subito: l'elenco di cio' che sta per cambiare regge anche a uno spegnimento dell'host.
    fsyncSync(fd)
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    throw Object.assign(new Error(`rapporto ${percorso}: ${err.message}`), {
      code: err.code,
      cause: err,
    })
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
