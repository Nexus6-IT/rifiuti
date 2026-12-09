/**
 * Canale di controllo della fake RENTRI per le spec e2e (`tools/rentri-fake`, `/__controllo/...`).
 *
 * «Autorizzazione automatica»: in CI la fake risponde alle richieste di firma remota come se l'utente
 * confermasse subito sul telefono (`RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA=1`, acceso da
 * `scripts/ci/rentri-fake-job.sh`). Senza, ogni operazione con firma restava ad aspettare la conferma per i
 * 20 s di `ATTESA_MASSIMA_INVOCAZIONE_MS` (il backend aspetta, voluto) e la UI sembrava bloccata. Le spec che
 * provano proprio l'ATTESA (banner «in attesa», ripresa, conferma a mano) la spengono per la loro durata con
 * {@link senzaAutorizzazioneAutomatica}.
 */
import { test, type APIRequestContext } from '@playwright/test'
import { getRentriFakeUrl } from './env'

export async function impostaAutorizzazioneAutomatica(
  request: APIRequestContext,
  attiva: boolean
): Promise<void> {
  const r = await request.post(`${getRentriFakeUrl()}/__controllo/autorizzazione-automatica`, {
    data: { attivo: attiva },
  })
  if (!r.ok()) {
    throw new Error(`fake RENTRI: autorizzazione-automatica ha risposto ${r.status()}`)
  }
}

/**
 * Da chiamare dentro un `test.describe`: per ogni test del blocco la conferma sul telefono torna manuale, e a
 * fine test si riaccende quella automatica (le spec che seguono ne dipendono). Con un solo worker, come la
 * passata `tests/rentri`, nessun'altra spec gira nel frattempo.
 */
export function senzaAutorizzazioneAutomatica(): void {
  test.beforeEach(async ({ request }) => {
    await impostaAutorizzazioneAutomatica(request, false)
  })
  test.afterEach(async ({ request }) => {
    await impostaAutorizzazioneAutomatica(request, true)
  })
}

/**
 * Identificativo dell'ultima transazione «Movimenti» che la fake ha ricevuto per un registro, o null se non ne ha.
 * Le spec dei registri condividono lo stesso registro e le sue transazioni restano sulla fake: prima di un invio si
 * legge questo valore e si attende che cambi, altrimenti si concluderebbe la transazione di una spec precedente.
 */
export async function ultimaTransazioneRegistro(
  request: APIRequestContext,
  identificativo: string
): Promise<string | null> {
  const r = await request.get(
    `${getRentriFakeUrl()}/__controllo/dati-registri/ultima-transazione/${identificativo}`,
    { failOnStatusCode: false }
  )
  return r.ok() ? (((await r.json()) as { transazione_id: string }).transazione_id ?? null) : null
}

/**
 * Conclude con esito positivo l'ultima validazione di un'esportazione del registro (`POST .../valida`): la fake la
 * tiene in elaborazione finche' non la conclude il test. Restituisce false se non ce n'e' nessuna.
 */
export async function concludiUltimaValidazioneRegistro(
  request: APIRequestContext,
  identificativo: string
): Promise<boolean> {
  const base = `${getRentriFakeUrl()}/__controllo/dati-registri`
  const r = await request.get(`${base}/ultima-validazione/${identificativo}`, {
    failOnStatusCode: false,
  })
  if (!r.ok()) return false
  const { transazione_id: transazioneId } = (await r.json()) as { transazione_id: string }
  const c = await request.post(`${base}/completa-transazione`, {
    data: { transazione_id: transazioneId, errore: false, validazione: [] },
    failOnStatusCode: false,
  })
  return c.ok()
}

/**
 * Da chiamare dentro un `test.describe`: per ogni test del blocco l'ente conclude da solo anche le CREAZIONI di
 * formulari (di default restano manuali: il loro esito porta il numero). Serve a chi crea un formulario e ne aspetta
 * l'esito, come il trasbordo parziale (il figlio). A fine test si torna al default.
 */
export function conCreazioniAutomatiche(): void {
  const imposta = async (request: APIRequestContext, creazioni: boolean): Promise<void> => {
    const r = await request.post(`${getRentriFakeUrl()}/__controllo/completamento-automatico`, {
      data: { attivo: true, creazioni },
    })
    if (!r.ok()) throw new Error(`fake RENTRI: completamento-automatico ha risposto ${r.status()}`)
  }
  test.beforeEach(async ({ request }) => imposta(request, true))
  test.afterEach(async ({ request }) => imposta(request, false))
}
