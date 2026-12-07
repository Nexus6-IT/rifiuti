/**
 * Formulari RENTRI preparati da `e2e/scripts/prepara-rentri.ts` per la passata `tests/rentri`.
 *
 * Le spec che CONSUMANO un formulario (rilascio del legame, firma della partenza, annullamento, allegati,
 * quantita', trasporto...) non cercano piu' «il primo FIR con l'azione che serve»: con un elenco ordinato
 * allo stesso modo finirebbero tutte sullo stesso FIR e la prima lo lascerebbe inservibile alle altre
 * (firma in attesa, annullato). Ognuna ha il suo, per numero FIR.
 */
import type { Page } from '@playwright/test'
import { getApiUrl } from './env'

export const FIR_PREPARATI = {
  rilascioLegame: 1,
  firmaPartenza: 2,
  credenzialePersona: 3,
  annullamento: 4,
  allegati: 5,
  quantita: 6,
  trasporto: 7,
  credenzialePersonaSecondo: 8,
  /** Formulario in firma di partenza: la spec avvia da se' la richiesta di firma (scade in pochi minuti). */
  firmaInAttesa: 9,
} as const

/**
 * Stato iniziale del formulario sulla fake, per le chiavi che non partono dalla firma di partenza.
 * `allegati`: l'ente accetta gli allegati nelle fasi di inserimento (non nella firma di partenza) e nessuna
 * altra spec cerca un FIR in quello stato (niente accettazione, annotazione o trasbordo).
 */
export const STATO_INIZIALE_FAKE: Partial<Record<keyof typeof FIR_PREPARATI, string>> = {
  allegati: 'InserimentoQuantita',
  // L'ente propone il `Reset` («Annulla la richiesta») solo da certi stati di firma, non da quello in cui la
  // firma e' di produttore e trasportatore insieme: la firma del solo trasportatore lo ammette.
  firmaInAttesa: 'FirmaTrasportatoreIniziale',
}

/** Quanti formulari prepara `prepara-rentri.ts`: un numero per ogni chiave di {@link FIR_PREPARATI}. */
export const QUANTI_FORMULARI = Object.keys(FIR_PREPARATI).length

/** Numero FIR nel formato RENTRI (consonanti + progressivo + consonanti): BCDF000001XY, BCDF000002XY... */
export const numeroFirPreparato = (indice: number): string =>
  `BCDF${String(indice).padStart(6, '0')}XY`

export interface FirPreparato {
  id: string
  rentriNumeroFir?: string | null
}

/** Il FIR locale agganciato al formulario preparato per quella chiave (o null se non c'e'). */
export async function trovaFirPreparato(
  page: Page,
  chiave: keyof typeof FIR_PREPARATI
): Promise<FirPreparato | null> {
  const accessToken = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!accessToken) throw new Error('accessToken assente in localStorage dopo il login')
  const risposta = await page.request.get(`${getApiUrl()}/fir?limit=100`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!risposta.ok()) throw new Error(`GET /fir ha risposto ${risposta.status()}`)
  const numero = numeroFirPreparato(FIR_PREPARATI[chiave])
  const firs = ((await risposta.json()).items ?? []) as FirPreparato[]
  return firs.find(f => f.rentriNumeroFir === numero) ?? null
}

/**
 * `page.request.get` che riprova dopo un 429 del limitatore globale (100 richieste al minuto per IP, condivise
 * con il browser della pagina): senza, i cercatori di FIR scambiavano un 429 per «nessun FIR» e la spec andava
 * in skip a runtime senza aver provato nulla.
 */
export async function getConRetry(
  page: Page,
  url: string,
  opzioni?: Parameters<Page['request']['get']>[1]
): Promise<Awaited<ReturnType<Page['request']['get']>>> {
  let risposta = await page.request.get(url, opzioni)
  for (let tentativo = 0; tentativo < 8 && risposta.status() === 429; tentativo++) {
    const attesa = Number(risposta.headers()['retry-after']) || 3
    await new Promise(resolve => setTimeout(resolve, Math.min(attesa, 20) * 1000))
    risposta = await page.request.get(url, opzioni)
  }
  return risposta
}
