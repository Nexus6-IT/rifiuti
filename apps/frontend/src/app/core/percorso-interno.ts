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
 * URL che avvia il login. Il ritorno viaggia nel RelayState SAML («ritorno.<base64url>»): il
 * backend lo rivalida e lo rimette nel fragment del callback, mai come query non verificata.
 */
export function urlAvvioLogin(apiUrl: string, provider: string, returnUrl?: string | null): string {
  const params = new URLSearchParams({ provider })
  const percorso = percorsoInterno(returnUrl)
  if (percorso) params.set('RelayState', `ritorno.${base64Url(percorso)}`)
  return `${apiUrl}/auth/spid/login?${params}`
}
