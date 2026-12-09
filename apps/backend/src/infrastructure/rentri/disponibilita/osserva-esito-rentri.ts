import type { ServizioRentri } from '../../../domain/rentri/continuita/codici'

/** Un tentativo HTTP verso l'ente, come lo vede il rilevatore passivo (K4). */
export interface OsservazioneEsito {
  servizio: ServizioRentri
  tenantId: string
  /** Status HTTP, oppure il codice di un errore di rete (`TIMEOUT`, `ECONNREFUSED`...). */
  esito: number | string
  durataMs: number
}

/** Chi riceve le osservazioni. Non deve mai far fallire la chiamata all'ente. */
export interface OsservatoreEsiti {
  osserva(osservazione: OsservazioneEsito): Promise<void> | void
}

/** Codici di rete che significano «l'ente non ha risposto». */
const CODICI_RETE = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_NETWORK',
])

function statusDi(valore: unknown): number | undefined {
  if (typeof valore !== 'object' || valore === null) return undefined
  const status = (valore as { status?: unknown }).status
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/** Esito di una risposta ricevuta; `undefined` se il risultato non e' una risposta HTTP. */
function esitoDiRisposta(risultato: unknown): number | undefined {
  return statusDi(risultato)
}

/**
 * Esito di un errore: lo status della risposta, oppure un errore di rete.
 * `undefined` per un errore che non viene dall'ente (credenziali, bug locali):
 * non e' un segnale sulla sua disponibilita'.
 */
function esitoDiErrore(errore: unknown): number | string | undefined {
  if (typeof errore !== 'object' || errore === null) return undefined
  const stato = statusDi((errore as { response?: unknown }).response)
  if (stato !== undefined) return stato
  const codice = (errore as { code?: unknown }).code
  if (typeof codice === 'string' && CODICI_RETE.has(codice)) {
    return codice === 'ECONNABORTED' ? 'TIMEOUT' : codice
  }
  return undefined
}

function notifica(
  osservatore: OsservatoreEsiti,
  servizio: ServizioRentri,
  tenantId: string,
  esito: number | string,
  durataMs: number
): void {
  // Fire and forget: l'osservazione non deve ne' far fallire ne' rallentare la chiamata all'ente.
  try {
    const esecuzione = osservatore.osserva({ servizio, tenantId, esito, durataMs })
    if (esecuzione) void Promise.resolve(esecuzione).catch(() => undefined)
  } catch {
    // ignorato di proposito
  }
}

/**
 * Esegue UN tentativo HTTP verso l'ente e lo osserva (durata + esito) per il
 * rilevatore passivo. Nessun cambiamento di comportamento: il risultato o
 * l'errore dell'azione passano identici. Senza osservatore esegue e basta.
 */
export async function osservaTentativo<T>(
  osservatore: OsservatoreEsiti | undefined,
  servizio: ServizioRentri,
  tenantId: string,
  azione: () => Promise<T>
): Promise<T> {
  if (!osservatore) return azione()

  const inizio = Date.now()
  try {
    const risultato = await azione()
    const esito = esitoDiRisposta(risultato)
    if (esito !== undefined) notifica(osservatore, servizio, tenantId, esito, Date.now() - inizio)
    return risultato
  } catch (errore) {
    const esito = esitoDiErrore(errore)
    if (esito !== undefined) notifica(osservatore, servizio, tenantId, esito, Date.now() - inizio)
    throw errore
  }
}
