import type { ServizioRentri, StatoEnte } from '../../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../../domain/rentri/continuita/soglie'

/**
 * Pausa e ripartenza graduale dei job RENTRI (K7, piano continuita' §3.3 e §5.4).
 *
 * Lo STATO per servizio lo scrive la sonda (K5) e lo legge qui. La regola e' conservativa:
 * - `NON_DISPONIBILE` e `IN_RIPRESA`: il servizio e' in pausa (nessuna chiamata all'ente);
 * - `SCONOSCIUTO`, `OPERATIVO`, `LENTO`: nessuna pausa (un ente lento non e' un ente fermo, e senza
 *   informazioni non si ferma nulla);
 * - `SCONOSCIUTO` con `precedente` IN_RIPRESA/NON_DISPONIBILE (scadenza del passivo o revoca di una
 *   dichiarazione, K5) da meno di `RENTRI_RIPARTENZA_MINUTI`: la stessa ripartenza graduale di OPERATIVO,
 *   per non rilanciare l'arretrato a lotto intero;
 * - `OPERATIVO` da meno di `RENTRI_RIPARTENZA_MINUTI` (15) e con `precedente` IN_RIPRESA/NON_DISPONIBILE:
 *   ripartenza graduale, un quarto del lotto (senza `precedente` il lotto e' intero).
 *
 * Con lo stato letto da Redis, `leggiStato` non rifiuta mai (Redis giu' o timeout -> `SCONOSCIUTO`);
 * il try/catch qui sotto e' una cintura in piu'.
 */

/** Frazione del lotto abituale durante la ripartenza graduale. */
export const QUOTA_RIPARTENZA = 0.25

export interface LettoreStatoEnte {
  leggiStato(
    servizio: ServizioRentri
  ): Promise<{ stato: StatoEnte; dal: Date | null; precedente?: StatoEnte }>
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
  let letto: { stato: StatoEnte; dal: Date | null; precedente?: StatoEnte }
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
      // Solo dopo un disservizio vero (precedente IN_RIPRESA o NON_DISPONIBILE): un flap LENTO->OPERATIVO
      // o il primo OPERATIVO dopo SCONOSCIUTO non riducono nulla. `precedente` assente = quota 1.
      const dopoDisservizio =
        letto.precedente === 'IN_RIPRESA' || letto.precedente === 'NON_DISPONIBILE'
      if (dopoDisservizio && dal && ora.getTime() - dal.getTime() < ripartenzaMinuti * 60_000) {
        return { inPausa: false, quota: QUOTA_RIPARTENZA, stato: 'OPERATIVO' }
      }
      return { inPausa: false, quota: 1, stato: 'OPERATIVO' }
    }
    case 'SCONOSCIUTO': {
      const { ripartenzaMinuti } = leggiSoglie(env)
      const dopoDisservizio =
        letto.precedente === 'IN_RIPRESA' || letto.precedente === 'NON_DISPONIBILE'
      if (
        dopoDisservizio &&
        letto.dal &&
        ora.getTime() - letto.dal.getTime() < ripartenzaMinuti * 60_000
      ) {
        return { inPausa: false, quota: QUOTA_RIPARTENZA, stato: 'SCONOSCIUTO' }
      }
      return { inPausa: false, quota: 1, stato: 'SCONOSCIUTO' }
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

/**
 * Sceglie la quota delle voci partendo da `offset` (circolare). Con quota 1 restituisce tutto.
 * Chi chiama avanza l'offset del numero di voci scelte, cosi' i giri ridotti coprono tutte le aziende.
 */
export function ruotaPerQuota<T>(voci: readonly T[], quota: number, offset: number): T[] {
  if (voci.length === 0 || quota >= 1) return [...voci]
  const n = limitaPerQuota(voci.length, quota)
  const inizio = ((offset % voci.length) + voci.length) % voci.length
  return Array.from({ length: n }, (_, i) => voci[(inizio + i) % voci.length])
}

/** Ritardo di rinvio di un job in pausa: base 60 s piu' un jitter fino a 30 s (evita il rientro a ondata). */
export const RINVIO_BASE_MS = 60_000
export const RINVIO_JITTER_MS = 30_000

export function ritardoRinvioMs(casuale: () => number = Math.random): number {
  return RINVIO_BASE_MS + Math.floor(casuale() * RINVIO_JITTER_MS)
}
