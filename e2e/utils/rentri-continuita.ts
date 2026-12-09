/**
 * Supporto API per l'e2e della continuita' RENTRI (`tests/rentri/rentri-continuita.spec.ts`): stato dell'ente per
 * servizio, attese sugli stati, pulizia. Tutto con il token dell'ADMIN dell'azienda di prova.
 *
 * Gli intervalli del rilevamento e del riallineamento sono accorciati SOLO nel backend di collaudo (variabili
 * `RENTRI_SONDA_CRON`, `RENTRI_VALUTAZIONE_CRON`, `RENTRI_RIALLINEAMENTO_CRON` e le soglie `RENTRI_CONTINUITA_*`,
 * v. `docs/rentri/continuita-runbook.md` e il passo «Avvia il backend» della CI): le attese qui sotto contano su di
 * essi e vanno in timeout, con un messaggio che lo dice, se il backend gira con i default di produzione.
 */
import { expect } from '@playwright/test'
import { chiama } from './legami-api'

export type ServizioEnte =
  | 'FORMULARI'
  | 'CA_RENTRI'
  | 'VIDIMAZIONE_FORMULARI'
  | 'DATI_REGISTRI'
  | 'ANAGRAFICHE'
  | 'CODIFICHE'

export type StatoEnte = 'SCONOSCIUTO' | 'OPERATIVO' | 'LENTO' | 'NON_DISPONIBILE' | 'IN_RIPRESA'

export interface StatoEnteApi {
  servizi: Array<{
    servizio: ServizioEnte
    stato: StatoEnte
    fonte: string | null
    continuitaConsigliata: boolean
  }>
  continuitaConsigliata: boolean
}

export interface VoceApi {
  id: string
  tipo: string
  stato: string
  esecuzione: 'GESTO' | 'AUTOMATICA'
  oggettoTipo: string
  oggettoId: string
  scadenza: string | null
  scadenzaIndicativa: boolean
  tentativi?: number
}

export interface ElencoApi {
  periodo: { id: string } | null
  voci: VoceApi[]
  terminiIndicativi: boolean
  tipiNonGenerati: string[]
}

/** Intervalli dei cron del backend di collaudo (sonda ogni 5 s, riallineamento ogni 10 s, v. ci.yml): le attese negative li usano. */
export const SONDA_CRON_COLLAUDO_MS = 5_000
export const RIALLINEAMENTO_CRON_COLLAUDO_MS = 10_000

/** Attesa massima di un passaggio di stato dell'ente: sonda e valutazione girano ogni 5 secondi nel collaudo. */
export const ATTESA_STATO_ENTE_MS = 60_000

export async function leggiStatoEnte(token: string): Promise<StatoEnteApi> {
  const r = await chiama<StatoEnteApi>('GET', '/rentri/stato-ente', token)
  expect(r.stato, `GET /rentri/stato-ente: ${JSON.stringify(r.corpo)}`).toBe(200)
  return r.corpo
}

export async function statoServizio(token: string, servizio: ServizioEnte): Promise<StatoEnte> {
  const stato = await leggiStatoEnte(token)
  const s = stato.servizi.find(x => x.servizio === servizio)
  if (!s) throw new Error(`servizio ${servizio} assente da /rentri/stato-ente`)
  return s.stato
}

/** Attende che il servizio arrivi nello stato indicato (poll sull'API: dato gia' raccolto, nessuna chiamata all'ente). */
export async function attendiStatoServizio(
  token: string,
  servizio: ServizioEnte,
  atteso: StatoEnte,
  timeout = ATTESA_STATO_ENTE_MS
): Promise<void> {
  await expect
    .poll(() => statoServizio(token, servizio), {
      timeout,
      intervals: [1_000],
      message:
        `${servizio} non e' arrivato a ${atteso}: il backend di collaudo ha i cron accorciati ` +
        `(RENTRI_SONDA_CRON, RENTRI_VALUTAZIONE_CRON) e RENTRI_SONDA_ENTE_ATTIVA=true?`,
    })
    .toBe(atteso)
}

/**
 * Attende che TUTTI i servizi siano operativi. Con `traffico` fa ogni giro una ricerca dei formulari (`GET
 * /rentri/formulari`, passa dal client vero e quindi dal rilevatore passivo): da LENTO l'ente si considera tornato
 * operativo solo con esiti reali nella finestra (v. `valutaStatoEnte`), la sola sonda non basta.
 */
export async function attendiTuttiOperativi(
  token: string,
  opzioni: { traffico?: boolean; timeout?: number } = {}
): Promise<void> {
  await expect
    .poll(
      async () => {
        if (opzioni.traffico) await chiama('GET', '/rentri/formulari', token)
        const stato = await leggiStatoEnte(token)
        return stato.servizi
          .filter(s => s.stato !== 'OPERATIVO')
          .map(s => `${s.servizio}:${s.stato}`)
      },
      { timeout: opzioni.timeout ?? ATTESA_STATO_ENTE_MS * 2, intervals: [2_000] }
    )
    .toEqual([])
}

/** Chiude il periodo di continuita' aperto, se c'e' (pulizia a fine test: i test successivi non lo trovano acceso). */
export async function chiudiContinuitaSeAperta(token: string): Promise<void> {
  const r = await chiama<{ periodoAperto: { id: string } | null }>(
    'GET',
    '/rentri/continuita',
    token
  )
  if (r.stato !== 200 || !r.corpo.periodoAperto) return
  const c = await chiama('POST', '/rentri/continuita/disattiva', token, {
    motivo: 'Chiusura di pulizia dell’e2e',
  })
  expect(c.stato, `POST /rentri/continuita/disattiva: ${JSON.stringify(c.corpo)}`).toBeLessThan(300)
}

export async function leggiElenco(token: string): Promise<ElencoApi> {
  const r = await chiama<ElencoApi>('GET', '/rentri/riallineamento', token)
  expect(r.stato, `GET /rentri/riallineamento: ${JSON.stringify(r.corpo)}`).toBe(200)
  return r.corpo
}
