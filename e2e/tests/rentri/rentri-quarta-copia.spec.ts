import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import {
  FIR_PREPARATI,
  numeroFirPreparato,
  getConRetry,
  trovaFirPreparato,
} from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'

/**
 * FIR RENTRI in viaggio, P10 — quarta copia digitale dal dettaglio del FIR, contro la fake RENTRI.
 * «Restituisci la copia» (destinatario) e «Conferma la copia ricevuta» (produttore/trasportatore/intermediario, un
 * pulsante per ruolo). La conferma non e' mai automatica: la riconciliazione segnala, l'utente conferma.
 *
 * Premessa: un FIR legato a RENTRI chiuso presso l'ente (`Accettato` o `RespintoAccettatoParzialmente`) per cui
 * l'azienda dell'utente di test e' destinataria (per restituire) o ha una copia da confermare. Il formulario della
 * copia ricevuta lo prepara `prepara-rentri.ts` (copia digitale seminata sulla fake, caricata da un altro soggetto);
 * «Conferma» non va mai in `skip`: se il dato manca la spec fallisce. Va in `skip` senza E2E_OPERATOR_USER/PASS. Scritture reali sull'ente: mai contro produzione.
 *
 * NB: questa spec non gira nel job e2e della CI (l'intera cartella `tests/rentri` e' esclusa perche' la fake non e'
 * avviata li'); la copertura del percorso in CI la da l'oracolo `rentri-p10-copie.oracolo.spec.ts`.
 */

interface FirSommario {
  id: string
  rentriNumeroFir?: string | null
}

interface Copie {
  puoRestituire: boolean
  ruoliDaConfermare: string[]
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function trovaFir(
  page: import('@playwright/test').Page,
  filtro: (c: Copie) => boolean,
  soloPreparato?: keyof typeof FIR_PREPARATI
): Promise<FirSommario | null> {
  const bearer = { Authorization: `Bearer ${await token(page)}` }
  const lista = await getConRetry(page, `${getApiUrl()}/fir?limit=100`, { headers: bearer })
  expect(lista.ok(), `GET /fir ha risposto ${lista.status()}`).toBeTruthy()
  const firs = ((await lista.json()).items ?? []) as FirSommario[]
  for (const fir of firs.filter(
    f =>
      !!f.rentriNumeroFir &&
      (!soloPreparato || f.rentriNumeroFir === numeroFirPreparato(FIR_PREPARATI[soloPreparato]))
  )) {
    const r = await getConRetry(page, `${getApiUrl()}/rentri/fir/${fir.id}/copie`, {
      headers: bearer,
    })
    if (!r.ok()) continue
    if (filtro((await r.json()) as Copie)) return fir
  }
  return null
}

test.describe('RENTRI — quarta copia digitale (FIR in viaggio)', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'La restituzione e la conferma della copia scrivono sull’ente: mai contro produzione.'
  )

  test('«Restituisci la copia»: il destinatario la restituisce e il pulsante sparisce', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, c => c.puoRestituire, 'restituzioneCopia')
    test.skip(
      !fir,
      'Nessun FIR chiuso di cui questa azienda sia destinataria senza copia restituita.'
    )

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.restituisciCopia).toBeVisible()
    await detail.restituisciCopia.click()

    // O la copia si registra (il pulsante sparisce e compare la sezione), o l'ente la rifiuta con un messaggio.
    await expect(
      detail.copieDigitali.or(page.getByText(/Impossibile restituire|rifiutato/i))
    ).toBeVisible({
      timeout: 30_000,
    })
    if (await detail.copieDigitali.isVisible()) {
      await expect(detail.restituisciCopia).toBeHidden()
      await expect(detail.copieDigitali).toContainText('copia restituita')
    }
  })

  test('«Conferma la copia ricevuta»: la conferma e un gesto dell utente e chiude il ruolo', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    // La copia l'ha caricata il destinatario (un altro soggetto, seminato sulla fake da `prepara-rentri.ts`): per
    // l'azienda esiste solo presso l'ente, finche' non si rilegge. E' lo stesso gesto di «Controlla le copie».
    const preparato = await trovaFirPreparato(page, 'copiaRicevuta')
    expect(preparato, 'Il formulario della copia ricevuta non e preparato').not.toBeNull()
    const aggiorna = await page.request.post(
      `${getApiUrl()}/rentri/fir/${preparato!.id}/copie/aggiorna`,
      { headers: { Authorization: `Bearer ${await token(page)}` } }
    )
    expect(aggiorna.ok(), `POST copie/aggiorna ha risposto ${aggiorna.status()}`).toBeTruthy()
    const fir = await trovaFir(page, c => c.ruoliDaConfermare.length > 0, 'copiaRicevuta')
    expect(fir, 'Nessuna copia in attesa della conferma dopo la rilettura dall’ente').not.toBeNull()

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    // Nessuna conferma automatica: la copia e ancora da confermare finche' l'utente non clicca.
    await expect(detail.copieDigitali).toContainText('da confermare')
    const pulsante = detail.confermaCopiaProduttore.or(detail.confermaCopiaTrasportatore).first()
    await expect(pulsante).toBeVisible()
    await pulsante.click()
    await expect(detail.copieDigitali).toContainText('presa visione confermata', {
      timeout: 30_000,
    })
  })

  test('senza copie da confermare ne da restituire compare solo «Controlla le copie»', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, c => !c.puoRestituire && c.ruoliDaConfermare.length === 0)
    test.skip(!fir, 'Nessun FIR legato a RENTRI senza azioni sulle copie disponibile.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.restituisciCopia).toBeHidden()
    await expect(detail.confermaCopiaProduttore).toBeHidden()
    await expect(detail.confermaCopiaTrasportatore).toBeHidden()
    await expect(detail.controllaCopie).toBeVisible()
  })
})
