/**
 * Censimento dei riferimenti sporchi in SOLA LETTURA garantita dal database (H7, pila 9).
 *
 * La verifica gira col ruolo `wasteflow_sistema`, che puo' scrivere: finora la sola lettura dipendeva
 * dal fatto che il codice non contenesse UPDATE. Qui la connessione di verifica nasce con
 * `default_transaction_read_only=on` passato come opzione di avvio di OGNI connessione del pool
 * (non un `SET` su una sola connessione, che il pool non conserva), e prima di partire si controlla
 * con `SHOW transaction_read_only`. Una scrittura sul percorso di verifica fallisce con 25006.
 *
 * Limite dichiarato: e' un default di sessione. Un `SET TRANSACTION READ WRITE` esplicito lo
 * scavalcherebbe; nessun codice di questo percorso lo contiene.
 */
import { PrismaClient } from '@prisma/client'
import type { Rapporto } from './correggi-riferimenti-parti'

const OPZIONE_SOLA_LETTURA = '-c default_transaction_read_only=on'

/** URL con la sola lettura imposta a ogni connessione, mantenendo gli altri parametri. */
export function urlSolaLettura(url: string): string {
  const u = new URL(url)
  const esistente = u.searchParams.get('options')
  u.searchParams.set(
    'options',
    esistente ? `${esistente} ${OPZIONE_SOLA_LETTURA}` : OPZIONE_SOLA_LETTURA
  )
  return u.toString()
}

/** Si ferma se la sessione puo' scrivere. */
export async function verificaSolaLettura(
  db: Pick<PrismaClient, '$queryRawUnsafe'>
): Promise<void> {
  const [r] = await db.$queryRawUnsafe<Array<{ transaction_read_only: string }>>(
    'SHOW transaction_read_only'
  )
  if (r?.transaction_read_only !== 'on') {
    throw new Error(
      "La connessione di verifica non e' in sola lettura (transaction_read_only non e' on): la verifica non parte."
    )
  }
}

/** Client Prisma di sola lettura (`url` di default: `DATABASE_URL`), gia' verificato. */
export async function apriLetturaSolaLettura(
  url: string = process.env.DATABASE_URL as string
): Promise<PrismaClient> {
  const client = new PrismaClient({ datasourceUrl: urlSolaLettura(url) })
  try {
    await verificaSolaLettura(client)
  } catch (e) {
    await client.$disconnect()
    throw e
  }
  return client
}

export interface RiepilogoCensimento {
  applicato: boolean
  firsTotali: number
  aziende: number
  aziendeConSporche: number
  sporche: number
  errori: number
  perRuolo: Record<string, number>
  perEsito: Record<string, number>
  perRuoloEsito: Record<string, number>
}

/** Conteggi del rapporto, senza id di aziende, FIR, anagrafiche o riferimenti. */
export function riepilogoSenzaId(r: Rapporto): RiepilogoCensimento {
  const perRuolo: Record<string, number> = {}
  const perEsito: Record<string, number> = {}
  const perRuoloEsito: Record<string, number> = {}
  const aziende = new Set<string>()
  for (const x of r.righe) {
    aziende.add(x.tenantId)
    perRuolo[x.ruolo] = (perRuolo[x.ruolo] ?? 0) + 1
    perEsito[x.esito] = (perEsito[x.esito] ?? 0) + 1
    const k = `${x.ruolo}:${x.esito}`
    perRuoloEsito[k] = (perRuoloEsito[k] ?? 0) + 1
  }
  return {
    applicato: r.applicato,
    firsTotali: r.firsTotali,
    aziende: r.aziende,
    aziendeConSporche: aziende.size,
    sporche: r.sporche,
    errori: r.errori,
    perRuolo,
    perEsito,
    perRuoloEsito,
  }
}
