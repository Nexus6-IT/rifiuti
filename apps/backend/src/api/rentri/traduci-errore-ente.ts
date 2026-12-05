import { BadRequestException, HttpException, ServiceUnavailableException } from '@nestjs/common'

/** Codici di errore di rete (Node e axios) che indicano un ente irraggiungibile o lento. */
const CODICI_RETE: ReadonlySet<string> = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ERR_NETWORK',
])

const PREFISSO_POLLING_ESAURITO = 'Superato il numero massimo di tentativi'

/**
 * Traduce un errore NON di dominio arrivato dal client RENTRI (FIR in viaggio): 503 se l'ente e' in difficolta' (5xx
 * dopo i tentativi, 423, 429, timeout, errori di rete, polling esaurito), 400 col motivo dell'ente per gli altri 4xx;
 * qualunque altro errore passa invariato (e' un guasto nostro: 500).
 */
export function traduciErroreEnte(error: unknown): Error {
  // Le nostre eccezioni Nest (hanno `status` a runtime) non sono errori dell'ente: mai riclassificarle.
  if (error instanceof HttpException) return error
  const e = error as {
    status?: unknown
    code?: unknown
    message?: unknown
    problemDetail?: unknown
    response?: { status?: unknown }
  } | null
  const statusDiretto = typeof e?.status === 'number' ? e.status : null
  const statusRisposta = typeof e?.response?.status === 'number' ? e.response.status : null
  const status = statusDiretto ?? statusRisposta
  const messaggio = String(e?.message ?? '')
  // Niente ricerca di "timeout" nel testo: un nostro errore con quella parola non e' un guasto dell'ente.
  // I timeout veri arrivano con un codice di rete; il polling esaurito e' l'unico errore nostro riconosciuto, per
  // prefisso esatto del messaggio (lo lanciano i client RENTRI come Error semplice).
  const inDifficolta =
    (status !== null && (status >= 500 || status === 423 || status === 429)) ||
    (status === null &&
      ((typeof e?.code === 'string' && CODICI_RETE.has(e.code)) ||
        messaggio.startsWith(PREFISSO_POLLING_ESAURITO)))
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
