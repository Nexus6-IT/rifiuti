/** Identità fiscali delle fatture ricevute (spec fatture passive): dominio puro. */

export interface IdentitaFiscaleXml {
  idPaese: string | null
  idCodice: string | null
  codiceFiscale: string | null
}

export interface IdentitaAzienda {
  partitaIva: string | null
  codiceFiscale: string | null
}

/** Maiuscolo e senza spazi; `null` anche per la stringa vuota, che non deve mai coincidere. */
function normalizza(valore: string | null): string | null {
  return valore?.replace(/\s+/g, '').toUpperCase() || null
}

/**
 * `IT01234567890` (IdPaese+IdCodice) se c'è IdFiscaleIVA, altrimenti `CF:<codice fiscale>`; null se
 * nessuno dei due. Maiuscolo, senza spazi.
 */
export function chiaveCedente(id: IdentitaFiscaleXml): string | null {
  const paese = normalizza(id.idPaese)
  const codice = normalizza(id.idCodice)
  if (paese && codice) return `${paese}${codice}`
  const codiceFiscale = normalizza(id.codiceFiscale)
  return codiceFiscale ? `CF:${codiceFiscale}` : null
}

/** P.IVA (senza IT) e codice fiscale dell'azienda, normalizzati; vuoto se mancano entrambi. */
function codiciAzienda(azienda: IdentitaAzienda): string[] {
  return [
    normalizza(azienda.partitaIva)?.replace(/^IT/, ''),
    normalizza(azienda.codiceFiscale),
  ].filter((v): v is string => !!v)
}

/** Vero se una P.IVA italiana (anche col prefisso IT) o un codice fiscale e' dell'azienda. */
export function codiceEAzienda(codice: string, azienda: IdentitaAzienda): boolean {
  const cercato = normalizza(codice)?.replace(/^IT(?=\d{11}$)/, '')
  return !!cercato && codiciAzienda(azienda).includes(cercato)
}

/** Vero se IdCodice (con IdPaese IT) o CodiceFiscale del cessionario coincide con P.IVA o CF dell'azienda. */
export function cessionarioEAzienda(
  cessionario: IdentitaFiscaleXml,
  azienda: IdentitaAzienda
): boolean {
  const propri = codiciAzienda(azienda)
  const delCessionario = [
    normalizza(cessionario.idPaese) === 'IT' ? normalizza(cessionario.idCodice) : null,
    normalizza(cessionario.codiceFiscale),
  ]
  return delCessionario.some(valore => valore !== null && propri.includes(valore))
}
