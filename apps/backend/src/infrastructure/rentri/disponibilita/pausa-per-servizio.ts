import type { ServizioRentri, StatoEnte } from '../../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../../domain/rentri/continuita/soglie'

/**
 * Pausa e ripartenza graduale dei job RENTRI (K7, piano continuita' §3.3 e §5.4).
 *
 * Lo STATO per servizio lo scrive la sonda (K5) e lo legge qui. La regola e' conservativa:
 * - `NON_DISPONIBILE` e `IN_RIPRESA`: il servizio e' in pausa (nessuna chiamata all'ente);
 * - `SCONOSCIUTO`, `OPERATIVO`, `LENTO`: nessuna pausa (un ente lento non e' un ente fermo, e senza
 *   informazioni non si ferma nulla);
 * - `OPERATIVO` da meno di `RENTRI_RIPARTENZA_MINUTI` (15): ripartenza graduale, un quarto del lotto.
 *
 * Con lo stato letto da Redis, `leggiStato` non rifiuta mai (Redis giu' o timeout -> `SCONOSCIUTO`);
 * il try/catch qui sotto e' una cintura in piu'.
 */

/** Frazione del lotto abituale durante la ripartenza graduale. */
export const QUOTA_RIPARTENZA = 0.25

export interface LettoreStatoEnte {
  leggiStato(servizio: ServizioRentri): Promise<{ stato: StatoEnte; dal: Date | null }>
}

export interface PausaServizio {
  /** `true` = il giro del servizio va saltato (almeno la parte che parla con l'ente). */
  inPausa: boolean
  /** Frazione del lotto abituale da elaborare: 1 normalmente, `QUOTA_RIPARTENZA` in ripartenza, 0 in pausa. */
  quota: number
  stato: StatoEnte
}

const NESSUNA_PAUSA: PausaServizio = { inPausa: false, quota: 1, stato: 'SCONOSCIUTO' }

export async function pausaPerServizio(
  lettore: LettoreStatoEnte | undefined,
  servizio: ServizioRentri,
  ora: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env
): Promise<PausaServizio> {
  if (!lettore) return NESSUNA_PAUSA
  let letto: { stato: StatoEnte; dal: Date | null }
  try {
    letto = await lettore.leggiStato(servizio)
  } catch {
    return NESSUNA_PAUSA
  }
  switch (letto.stato) {
    case 'NON_DISPONIBILE':
    case 'IN_RIPRESA':
      return { inPausa: true, quota: 0, stato: letto.stato }
    case 'OPERATIVO': {
      const { ripartenzaMinuti } = leggiSoglie(env)
      const dal = letto.dal
      if (dal && ora.getTime() - dal.getTime() < ripartenzaMinuti * 60_000) {
        return { inPausa: false, quota: QUOTA_RIPARTENZA, stato: 'OPERATIVO' }
      }
      return { inPausa: false, quota: 1, stato: 'OPERATIVO' }
    }
    default:
      return { inPausa: false, quota: 1, stato: letto.stato }
  }
}

/** Riduce un conteggio alla quota (almeno 1 se c'e' lavoro); con quota >= 1 resta invariato. */
export function limitaPerQuota(totale: number, quota: number): number {
  if (quota >= 1 || totale <= 0) return totale
  return Math.max(1, Math.ceil(totale * quota))
}

/** Ritardo di rinvio di un job in pausa: base 60 s piu' un jitter fino a 30 s (evita il rientro a ondata). */
export const RINVIO_BASE_MS = 60_000
export const RINVIO_JITTER_MS = 30_000

export function ritardoRinvioMs(casuale: () => number = Math.random): number {
  return RINVIO_BASE_MS + Math.floor(casuale() * RINVIO_JITTER_MS)
}
