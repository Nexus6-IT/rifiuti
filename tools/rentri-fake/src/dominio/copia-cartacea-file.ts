/**
 * Condizioni sul FILE di `POST /copia-cartacea/caricamento/{num_iscr_sito}` (formulari.yaml r. 3001): PDF, JPG o PNG e
 * al massimo 5 MB. La fake, come l'ente, guarda il contenuto (i primi byte) e non si fida del `mime` dichiarato.
 *
 * Restituisce il motivo del rifiuto, oppure `null` se il file e' accettabile.
 */
export const DIMENSIONE_MASSIMA_COPIA_CARTACEA = 5 * 1024 * 1024

const FIRME: { mime: string; byte: number[] }[] = [
  { mime: 'application/pdf', byte: [0x25, 0x50, 0x44, 0x46, 0x2d] },
  { mime: 'image/jpeg', byte: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', byte: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
]

export function validaFileCopiaCartacea(fileContent: string, mime: string): string | null {
  const contenuto = Buffer.from(fileContent, 'base64')
  if (contenuto.length === 0) return 'Il file della copia e vuoto.'
  if (contenuto.length > DIMENSIONE_MASSIMA_COPIA_CARTACEA) {
    return 'Il file supera la dimensione massima di 5 MB.'
  }
  const reale = FIRME.find(f => f.byte.every((b, i) => contenuto[i] === b))
  if (!reale) return 'Il file non e in uno dei formati ammessi: PDF, JPG, PNG.'
  if (reale.mime !== mime) return 'Il tipo MIME dichiarato non corrisponde al contenuto del file.'
  return null
}
