/**
 * CSV dell'archivio (I11 T4). Separatore `;` (l'Excel italiano lo apre senza importazione guidata),
 * UTF-8, decimali con la virgola, righe con CRLF. Pura.
 *
 * Una cella di testo che comincia per `=`, `@`, `\t`, `\r` o per `+`/`-` seguito da altro che un numero
 * si disinnesca con un apice davanti: aprendo il file in un foglio di calcolo non si esegue nulla. I
 * numeri scritti come testo (`-30,000`, `+12`) restano com'e'.
 */
export const SEPARATORE_CSV = ';'

const NUMERO_COME_TESTO = /^[+-]?[\d.,]+$/

export function cellaCsv(valore: string | number | null | undefined): string {
  if (valore === null || valore === undefined) return ''
  let t = typeof valore === 'number' ? String(valore).replace('.', ',') : valore
  if (typeof valore === 'string') {
    const pericolosa = /^[=@\t\r]/.test(t) || (/^[+-]/.test(t) && !NUMERO_COME_TESTO.test(t))
    if (pericolosa) t = `'${t}`
  }
  return /[;"\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}

export function rigaCsv(valori: ReadonlyArray<string | number | null | undefined>): string {
  return `${valori.map(cellaCsv).join(SEPARATORE_CSV)}\r\n`
}

export function righeCsv(
  intestazioni: readonly string[],
  righe: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>
): string {
  return rigaCsv(intestazioni) + righe.map(rigaCsv).join('')
}
