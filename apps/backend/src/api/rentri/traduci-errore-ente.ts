import { BadRequestException, ServiceUnavailableException } from '@nestjs/common'

/**
 * Traduce un errore NON di dominio arrivato dal client RENTRI (FIR in viaggio): 503 se l'ente e' in difficolta' (5xx
 * dopo i tentativi, 423, 429, timeout, errori di rete, polling esaurito), 400 col motivo dell'ente per gli altri 4xx;
 * qualunque altro errore passa invariato (e' un guasto nostro: 500).
 */
export function traduciErroreEnte(error: unknown): Error {
  const e = error as {
    status?: unknown
    code?: unknown
    message?: unknown
    problemDetail?: unknown
  } | null
  const status = typeof e?.status === 'number' ? e.status : null
  const messaggio = String(e?.message ?? '')
  const inDifficolta =
    (status !== null && (status >= 500 || status === 423 || status === 429)) ||
    (status === null &&
      (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND'].includes(
        String(e?.code)
      ) ||
        /timeout|Superato il numero massimo/i.test(messaggio)))
  if (inDifficolta) {
    return new ServiceUnavailableException(
      "L'ente non risponde in questo momento: riprova fra qualche minuto."
    )
  }
  if (status !== null && status >= 400) {
    return new BadRequestException(
      typeof e?.problemDetail === 'string' && e.problemDetail !== '' ? e.problemDetail : messaggio
    )
  }
  return error as Error
}
