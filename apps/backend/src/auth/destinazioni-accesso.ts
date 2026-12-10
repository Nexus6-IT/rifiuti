/**
 * Destinazioni ammesse per il ritorno del login SPID/CIE (RelayState SAML).
 *
 * Canale di accesso: elenco CHIUSO di chiavi (qui sotto). Il valore ricevuto dal browser non e'
 * mai usato come URL: o e' la chiave di questa tabella, o (RelayState «ritorno.<base64url>») un
 * percorso interno all'app che `percorsoRitornoValido` rivalida e che il callback mette solo nel
 * fragment, sempre sull'origine `FRONTEND_URL`. Qualunque altro valore cade sul percorso
 * predefinito: nessun open redirect possibile.
 */
export interface DestinazioneAccesso {
  /** Percorso sull'origine del frontend (`FRONTEND_URL`), a cui si aggiunge il fragment coi token. */
  readonly percorso: string
  /** Durata del refresh token, in giorni, quando l'utente ha il ruolo indicato in `ruoloRefreshLungo`. */
  readonly refreshGiorni: number
  readonly ruoloRefreshLungo: string
}

export const DESTINAZIONI_ACCESSO = {
  campo: { percorso: '/campo/accesso', refreshGiorni: 30, ruoloRefreshLungo: 'AUTISTA' },
} as const satisfies Record<string, DestinazioneAccesso>

export type ChiaveDestinazioneAccesso = keyof typeof DESTINAZIONI_ACCESSO

/** Percorso predefinito (frontend d'ufficio) e durata standard del refresh. */
export const PERCORSO_ACCESSO_PREDEFINITO = '/auth/callback'
export const REFRESH_GIORNI_PREDEFINITO = 7

/**
 * RelayState = `<chiave>` oppure `<chiave>.<nonce>` (canale campo), `ufficio.<nonce>` (frontend
 * d'ufficio, nessuna destinazione di canale) o `ritorno.<base64url>.<nonce>`: il nonce (16-32
 * caratteri base64url) lo genera il browser prima del login e lo rimanda indietro nel fragment;
 * l'app accetta i token solo se coincide con quello che ha salvato (difesa dal login CSRF: link
 * con i token di un altro utente). Senza nonce l'accesso d'ufficio resta emesso dal backend, ma
 * la SPA lo rifiuta.
 */
const NONCE = '[A-Za-z0-9_-]{16,32}'
const RELAY_STATE_CON_NONCE = new RegExp(`^([a-z]+)\\.(${NONCE})$`)
const RELAY_STATE_UFFICIO = new RegExp(`^ufficio\\.(${NONCE})$`)

export interface RelayStateLetto {
  destinazione: DestinazioneAccesso | null
  nonce: string | null
  /** Percorso interno dell'app d'ufficio a cui tornare dopo il login (mai un URL esterno). */
  percorsoRitorno: string | null
}

const LUNGHEZZA_MASSIMA_RITORNO = 256
/** Pagine del flusso di accesso: tornarci dopo il login creerebbe un giro a vuoto. */
const PERCORSI_ACCESSO = /^\/(login|auth\/callback)(?:[/?#]|$)/
const RELAY_STATE_RITORNO = new RegExp(`^ritorno\\.([A-Za-z0-9_-]{1,400})(?:\\.(${NONCE}))?$`)

/**
 * Accetta solo un percorso interno all'app: inizia con una sola «/», niente «//», backslash
 * (i browser lo trattano come «/»), schemi, spazi o caratteri di controllo. Altrimenti null.
 * Stessa regola del frontend (`percorso-interno.ts`).
 */
export function percorsoRitornoValido(valore: unknown): string | null {
  if (typeof valore !== 'string') return null
  if (valore.length < 2 || valore.length > LUNGHEZZA_MASSIMA_RITORNO) return null
  if (!valore.startsWith('/') || valore.startsWith('//')) return null
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u0020\u007f]/.test(valore)) return null
  if (PERCORSI_ACCESSO.test(valore)) return null
  return valore
}

function perChiave(chiave: string): DestinazioneAccesso | null {
  if (!Object.prototype.hasOwnProperty.call(DESTINAZIONI_ACCESSO, chiave)) return null
  return DESTINAZIONI_ACCESSO[chiave as ChiaveDestinazioneAccesso]
}

/** Legge il RelayState ricevuto dall'IdP: solo chiavi dell'elenco chiuso, nonce solo se ben formato. */
export function leggiRelayState(valore: unknown): RelayStateLetto {
  const nessuna: RelayStateLetto = { destinazione: null, nonce: null, percorsoRitorno: null }
  if (typeof valore !== 'string') return nessuna
  // Ritorno alla pagina richiesta: il percorso viaggia codificato, ma conta solo se e' valido.
  const ritorno = RELAY_STATE_RITORNO.exec(valore)
  if (ritorno) {
    const percorso = percorsoRitornoValido(Buffer.from(ritorno[1], 'base64url').toString('utf8'))
    return { ...nessuna, nonce: ritorno[2] ?? null, percorsoRitorno: percorso }
  }
  // Frontend d'ufficio senza pagina di ritorno: solo il nonce, nessuna destinazione di canale.
  const ufficio = RELAY_STATE_UFFICIO.exec(valore)
  if (ufficio) return { ...nessuna, nonce: ufficio[1] }
  const conNonce = RELAY_STATE_CON_NONCE.exec(valore)
  if (conNonce) {
    const destinazione = perChiave(conNonce[1])
    return destinazione ? { destinazione, nonce: conNonce[2], percorsoRitorno: null } : nessuna
  }
  const destinazione = perChiave(valore)
  return destinazione ? { destinazione, nonce: null, percorsoRitorno: null } : nessuna
}

/** Restituisce la destinazione per il RelayState ricevuto, oppure null se non e' nell'elenco. */
export function risolviDestinazioneAccesso(valore: unknown): DestinazioneAccesso | null {
  return leggiRelayState(valore).destinazione
}
