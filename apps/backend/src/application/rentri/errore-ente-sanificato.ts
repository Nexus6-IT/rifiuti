/**
 * Utilita' per gli errori delle chiamate all'ente che portano un documento (copia cartacea): un errore di rete di
 * axios contiene la richiesta (`config.data`), cioe' il file in base64, e il suo `toString`/serializzazione finisce
 * facilmente in un log. Qui lo si riduce a cio' che serve a chi decide cosa fare (messaggio, codice, stato).
 */

/** Messaggio dell'ente su una risposta 4xx, per l'utente. */
export function dettaglioErroreEnte(errore: unknown): string {
  const dettaglio = (errore as { problemDetail?: unknown } | null)?.problemDetail
  const titolo = (errore as { problemTitle?: unknown } | null)?.problemTitle
  return [titolo, dettaglio]
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(': ')
}

/**
 * Se l'errore e' di rete (axios: porta `config`/`request` con il file) lo riduce a messaggio, codice e stato; un errore
 * gia' nostro (`RentriApiError`, ...) non contiene il file e resta com'e'.
 */
export function sanificaErroreEnte(errore: unknown): Error {
  if (!(errore instanceof Error)) return new Error('Errore nella chiamata all’ente.')
  const origine = errore as Error & {
    status?: unknown
    code?: unknown
    config?: unknown
    request?: unknown
    isAxiosError?: unknown
  }
  if (!origine.isAxiosError && origine.config === undefined && origine.request === undefined) {
    return errore
  }
  const pulito = new Error(errore.message) as Error & { status?: unknown; code?: unknown }
  pulito.name = errore.name
  if (origine.status !== undefined) pulito.status = origine.status
  if (origine.code !== undefined) pulito.code = origine.code
  return pulito
}

/** 4xx che non dicono «non si può leggere»: 401 è il nostro token o certificato, gli altri sono temporanei. */
const ELENCO_DA_RIPROVARE: ReadonlySet<number> = new Set([401, 408, 423, 429])

/** L'ente rifiuta in modo definitivo di mostrare un elenco: riprovare non serve. */
export function eElencoNonLeggibile(errore: unknown): boolean {
  const status = (errore as { status?: unknown } | null)?.status
  return (
    typeof status === 'number' && status >= 400 && status < 500 && !ELENCO_DA_RIPROVARE.has(status)
  )
}
