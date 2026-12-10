import type { ClasseEsito } from './codici'

/**
 * Classifica un singolo tentativo HTTP verso l'ente (§3.2 del piano).
 *
 * - `esito` e' lo status HTTP (numero) oppure il codice di un errore di rete
 *   (`TIMEOUT`, `ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, socket chiuso...):
 *   nessuna risposta dell'ente = INDISPONIBILE.
 * - 401/403/423 sono problemi dell'azienda (credenziale, certificato, ban):
 *   NON contano per lo stato dell'ente (Q4).
 * - 429 e' congestione, conta solo come «lento».
 * - 408 (request timeout) e' trattato come timeout: INDISPONIBILE.
 * - Ogni altro 2xx/3xx/4xx e' una risposta dell'ente: OK (con LENTO se la
 *   durata supera la soglia).
 */
export function classificaEsito(
  esito: number | string,
  durataMs: number,
  latenzaLentaMs: number
): ClasseEsito {
  if (typeof esito === 'string') return 'INDISPONIBILE'
  if (!Number.isFinite(esito)) return 'INDISPONIBILE'
  if (esito === 401 || esito === 403 || esito === 423) return 'PROBLEMA_AZIENDA'
  if (esito === 429) return 'CONGESTIONE'
  if (esito === 408 || esito >= 500) return 'INDISPONIBILE'
  if (Number.isFinite(durataMs) && durataMs > latenzaLentaMs) return 'LENTO'
  return 'OK'
}
