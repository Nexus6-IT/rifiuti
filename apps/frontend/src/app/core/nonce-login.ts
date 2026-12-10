import { urlAvvioLogin } from './percorso-interno'

/**
 * Nonce del login d'ufficio (difesa dal login CSRF).
 *
 * Prima di partire per SPID/CIE il browser genera un nonce, lo tiene in `sessionStorage` e lo
 * manda nel RelayState SAML. Il backend lo rimette nel fragment del callback e la pagina
 * `/auth/callback` accetta i token solo se coincide col nonce salvato: un link con i token di un
 * altro utente (RelayState forgiato) non ha il nonce di questo browser e viene scartato.
 */
const CHIAVE_NONCE = 'loginNonce'

/** 16 byte casuali in base64url: 22 caratteri, dentro i 16-32 che il backend ammette. */
export function generaNonceLogin(): string {
  const byte = new Uint8Array(16)
  crypto.getRandomValues(byte)
  let binario = ''
  for (const b of byte) binario += String.fromCharCode(b)
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * True se `sessionStorage` accetta una scrittura (e la chiave di prova si cancella). Serve alla
 * pagina di login per avvisare PRIMA di partire, come fa l'app da campo: senza storage il nonce non
 * si puo' salvare e il ritorno verrebbe rifiutato con un messaggio generico.
 * Non lancia mai, nemmeno se l'accesso a `sessionStorage` stesso solleva un'eccezione.
 */
export function storageDisponibile(): boolean {
  try {
    const chiave = `${CHIAVE_NONCE}.prova`
    sessionStorage.setItem(chiave, '1')
    sessionStorage.removeItem(chiave)
    return true
  } catch {
    return false
  }
}

/**
 * Nota: il RelayState SAML ha un limite di 80 byte nella specifica; un ritorno molto lungo puo'
 * superarlo. Non si tronca ne' si comprime (scelta dichiarata): il backend ammette solo percorsi
 * interni e un ritorno oltre il limite ripiega sulla dashboard.
 *
 * URL che avvia il login con un nonce nuovo, salvato per il controllo al ritorno. Se
 * `sessionStorage` non e' disponibile il nonce non si puo' confrontare: il login parte comunque e
 * al ritorno l'app lo rifiuta (meglio un giro a vuoto che un accesso non verificato).
 */
export function urlAvvioLoginConNonce(
  apiUrl: string,
  provider: string,
  returnUrl?: string | null
): string {
  const nonce = generaNonceLogin()
  try {
    sessionStorage.setItem(CHIAVE_NONCE, nonce)
  } catch {
    /* storage bloccato: il ritorno sara' rifiutato */
  }
  return urlAvvioLogin(apiUrl, provider, nonce, returnUrl)
}

/** True solo se il nonce ricevuto coincide con quello salvato; in ogni caso quello salvato si cancella. */
export function consumaNonceLogin(ricevuto: string | null | undefined): boolean {
  let salvato: string | null = null
  try {
    salvato = sessionStorage.getItem(CHIAVE_NONCE)
    sessionStorage.removeItem(CHIAVE_NONCE)
  } catch {
    return false
  }
  return !!salvato && !!ricevuto && salvato === ricevuto
}
