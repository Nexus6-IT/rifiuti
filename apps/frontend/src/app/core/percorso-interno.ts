/**
 * Ritorno alla pagina richiesta dopo il login: accetta solo percorsi interni all'app.
 */

const LUNGHEZZA_MASSIMA = 256
/** Pagine del flusso di accesso: tornarci dopo il login creerebbe un giro a vuoto. */
const PERCORSI_ACCESSO = /^\/(login|auth\/callback)(?:[/?#]|$)/

/**
 * Il percorso interno a cui tornare, o null.
 *
 * Si accetta solo un percorso relativo all'app (inizia con una sola «/»). Indirizzi esterni,
 * «//host», «/\host», schemi come `javascript:`, spazi e caratteri di controllo non si seguono mai.
 * Stessa regola del backend (`percorsoRitornoValido`).
 */
export function percorsoInterno(url: string | null | undefined): string | null {
  if (!url || url.length < 2 || url.length > LUNGHEZZA_MASSIMA) return null
  if (!url.startsWith('/') || url.startsWith('//')) return null
  // Backslash (i browser lo trattano come «/»), caratteri di controllo e spazi.
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000- \u007f]/.test(url)) return null
  if (PERCORSI_ACCESSO.test(url)) return null
  return url
}

function base64Url(testo: string): string {
  const byte = new TextEncoder().encode(testo)
  let binario = ''
  for (const b of byte) binario += String.fromCharCode(b)
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * URL che avvia il login. Il RelayState SAML porta sempre il nonce del browser: `ufficio.<nonce>`
 * oppure, con una pagina di ritorno, `ritorno.<base64url>.<nonce>`. Il backend rivalida il
 * percorso e rimette percorso e nonce nel fragment del callback, mai come query non verificata.
 */
export function urlAvvioLogin(
  apiUrl: string,
  provider: string,
  nonce: string,
  returnUrl?: string | null
): string {
  const params = new URLSearchParams({ provider })
  const percorso = percorsoInterno(returnUrl)
  params.set(
    'RelayState',
    percorso ? `ritorno.${base64Url(percorso)}.${nonce}` : `ufficio.${nonce}`
  )
  return `${apiUrl}/auth/spid/login?${params}`
}
