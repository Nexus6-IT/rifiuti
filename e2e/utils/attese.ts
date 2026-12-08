import { expect, type Locator, type Page, type Response } from '@playwright/test'

/**
 * Attese deterministiche sulle risposte del server (non sul tempo).
 *
 * Su un runner lento un salvataggio o una lettura possono impiegare molti secondi: aspettare
 * "che il dialog si chiuda" con il timeout di default (5 s) fa fallire il test per la lentezza,
 * non per un difetto. Qui si aspetta la risposta della chiamata e solo dopo l'effetto sulla UI.
 */

/** Timeout generoso per le risposte del server e per le conseguenze visibili in UI. */
export const ATTESA_SERVER = 30_000

const MUTAZIONI = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

export interface OpzioniRisposta {
  metodo?: string
  /** Frammento del percorso API (dopo `/api/v1`), oppure una regex sul percorso completo. */
  percorso?: string | RegExp
  /** Stato atteso: `'ok'` (2xx, default), oppure l'elenco degli stati ammessi. */
  stato?: 'ok' | number[]
  timeout?: number
}

/**
 * Percorso di una chiamata API senza host, porta e prefisso (`/api/v1` o `/api`), oppure `null`
 * se l'URL non e' una chiamata API. Indipendente dall'indirizzo: in locale il frontend chiama
 * `http://localhost:3000/api/v1/...`, in CI passa dal proxy nginx su `http://localhost/api/v1/...`.
 */
export function percorsoApi(url: string): string | null {
  const { pathname, search } = new URL(url)
  const m = /^\/api(?:\/v\d+)?(\/.*)?$/.exec(pathname)
  return m ? (m[1] ?? '/') + search : null
}

function corrisponde(r: Response, o: OpzioniRisposta): boolean {
  const req = r.request()
  const percorso = percorsoApi(r.url())
  if (percorso === null) return false
  if (o.metodo ? req.method() !== o.metodo : !MUTAZIONI.has(req.method())) return false
  if (!o.percorso) return true
  return typeof o.percorso === 'string' ? percorso.includes(o.percorso) : o.percorso.test(percorso)
}

/**
 * Avvia l'attesa della risposta PRIMA di `azione` (tipicamente un click), poi la verifica.
 * Senza `metodo` accetta la prima mutazione (POST/PATCH/PUT/DELETE) verso l'API.
 */
export async function attendiRisposta(
  page: Page,
  azione: () => Promise<void>,
  opzioni: OpzioniRisposta = {}
): Promise<Response> {
  const attesa = page.waitForResponse(r => corrisponde(r, opzioni), {
    timeout: opzioni.timeout ?? ATTESA_SERVER,
  })
  // Se l'azione fallisce l'attesa pendente va assorbita, altrimenti diventa un rifiuto non gestito.
  attesa.catch(() => undefined)
  await azione()
  const risposta = await attesa
  const stato = opzioni.stato ?? 'ok'
  const ammessa = stato === 'ok' ? risposta.ok() : stato.includes(risposta.status())
  expect(
    ammessa,
    `${risposta.request().method()} ${new URL(risposta.url()).pathname} -> ${risposta.status()}: ` +
      (await risposta.text().catch(() => ''))
  ).toBe(true)
  return risposta
}

/** Clicca `bottone` e attende la risposta della mutazione che ne segue. */
export function cliccaEAttendi(
  page: Page,
  bottone: Locator,
  opzioni: OpzioniRisposta = {}
): Promise<Response> {
  return attendiRisposta(page, () => bottone.click(), opzioni)
}

/**
 * Attende che `bottone` sia davvero abilitato. Con un `p-button` PrimeNG il `data-testid` sta
 * sull'ELEMENTO OSPITE: `toBeEnabled()` di Playwright guarda solo `disabled` nativo e `aria-disabled`
 * dell'ospite, quindi passa subito anche quando il pulsante e' spento (l'ospite prende la classe
 * `p-disabled`, con `pointer-events: none`, e il `<button>` interno ha `disabled`). Il click
 * successivo aspetta allora soltanto il timeout di azione (15 s in CI) e cade con "intercepts
 * pointer events". Qui si controllano entrambi, con il timeout dei server lenti.
 */
export async function attendiAbilitato(bottone: Locator, timeout = ATTESA_SERVER): Promise<void> {
  await expect
    .poll(
      () =>
        bottone.evaluate(el => {
          const nativo = el instanceof HTMLButtonElement ? el : el.querySelector('button')
          return !el.classList.contains('p-disabled') && !(nativo?.disabled ?? false)
        }),
      { timeout, message: 'il pulsante resta disabilitato' }
    )
    .toBe(true)
}

/** Clicca `bottone`, attende la mutazione e poi la chiusura di `dlg` (con timeout generoso). */
export async function cliccaEChiudi(
  page: Page,
  bottone: Locator,
  dlg: Locator,
  opzioni: OpzioniRisposta = {}
): Promise<void> {
  // `Salva` resta spento finche' il dialog non ha caricato le sue opzioni (modalita', tabelle
  // collegate): su un runner lento puo' volerci piu' del timeout di azione. Si attende abilitato.
  await attendiAbilitato(bottone)
  await cliccaEAttendi(page, bottone, opzioni)
  await expect(dlg).toBeHidden({ timeout: ATTESA_SERVER })
}

/**
 * Avvia l'attesa del prossimo ricaricamento di un elenco (GET con il percorso dato). Va chiamata
 * PRIMA dell'azione che lo provoca; il risultato si attende dopo. Evita di affidarsi al tempo
 * perche' la riga appena salvata compaia: su un runner lento la GET dell'elenco puo' arrivare
 * dopo molti secondi.
 */
export function attendiElenco(
  page: Page,
  percorso: RegExp,
  timeout = ATTESA_SERVER
): Promise<void> {
  const attesa = page
    .waitForResponse(
      r =>
        r.request().method() === 'GET' && percorso.test(percorsoApi(r.url())?.split('?')[0] ?? ''),
      { timeout }
    )
    .then(r => {
      expect(r.ok(), `GET ${new URL(r.url()).pathname} -> ${r.status()}`).toBe(true)
    })
  attesa.catch(() => undefined)
  return attesa
}

/**
 * Aggiunge una rata (giorni) nel dialog delle condizioni di pagamento e verifica che compaia fra
 * le rate: su un runner lento il click puo' arrivare prima che il form sia pronto e andare perso
 * (visto in CI: la condizione veniva salvata con la sola seconda rata). Ritentabile senza
 * duplicare: se la rata c'e' gia' non la riaggiunge.
 */
export async function aggiungiRata(dlg: Locator, giorni: string): Promise<void> {
  const chip = dlg.getByTestId('cond-dlg-rate').getByText(new RegExp(`^\\s*${giorni} gg`))
  await expect(async () => {
    if ((await chip.count()) === 0) {
      await dlg.getByLabel('Rate (giorni dalla fattura)').fill(giorni)
      await dlg.getByRole('button', { name: 'Aggiungi rata' }).click()
    }
    await expect(chip).toHaveCount(1, { timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
}

/**
 * Apre un `p-dropdown` di PrimeNG. Il `data-testid` sta sull'host `<p-dropdown>`: un `click()` sull'host cade fuori
 * dall'elemento che ascolta il clic e il pannello non si apre (verificato 2026-12-07, pila 6). Si clicca il
 * contenitore interno `.p-dropdown`.
 */
export async function apriDropdown(host: Locator): Promise<void> {
  await host.locator('.p-dropdown').click()
}

/**
 * Sceglie una voce di un `p-dropdown` per testo e verifica che l'etichetta del campo sia cambiata. Il pannello e'
 * dentro l'host: un `toContainText` sull'host passerebbe anche con il pannello aperto e nessuna scelta, per questo si
 * guarda `.p-dropdown-label`. Con il filtro attivo (`[filter]="true"`) si restringe l'elenco scrivendo il testo.
 */
export async function scegliVoceDropdown(
  host: Locator,
  testo: RegExp | string,
  opzioni: { giaAperto?: boolean } = {}
): Promise<void> {
  const pagina = host.page()
  let primoGiro = true
  // Capita che il pannello si richiuda senza aver registrato la scelta (l'elenco delle voci viene ricaricato mentre
  // si clicca): si controlla l'etichetta del campo e, se e' ancora quella di prima, si riapre e si riprova.
  await expect(async () => {
    const pannello = pagina.locator('.p-dropdown-panel')
    if (!(primoGiro && opzioni.giaAperto) && !(await pannello.isVisible().catch(() => false))) {
      await apriDropdown(host)
    }
    primoGiro = false
    const filtro = pagina.locator('.p-dropdown-filter')
    if (await filtro.isVisible().catch(() => false)) {
      await filtro.fill(typeof testo === 'string' ? testo : testo.source)
    }
    await pagina.getByRole('option', { name: testo }).first().click()
    await expect(host.locator('.p-dropdown-label')).toContainText(testo, { timeout: 3_000 })
  }).toPass({ timeout: 30_000, intervals: [500, 1_000] })
}
