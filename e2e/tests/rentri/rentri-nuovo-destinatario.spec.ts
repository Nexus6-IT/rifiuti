import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import { FIR_PREPARATI, numeroFirPreparato, getConRetry } from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'
import { apriDropdown, scegliVoceDropdown } from '../../utils/attese'

/**
 * FIR RENTRI in viaggio, P8 — nuovo destinatario dal dettaglio del FIR, contro la fake RENTRI, DOPO UN
 * RESPINGIMENTO: «Nuovo destinatario» -> destinatario dal registro -> invio -> il destinatario si aggiunge
 * all'elenco «Destinatari successivi» (quello di partenza resta) e compare il banner «Firma il nuovo destinatario»
 * se l'ente propone la firma a questa azienda.
 *
 * Premessa: un FIR legato a RENTRI in `RespintoAccettatoParzialmente` per cui l'ente propone `NuovoDestinatario`
 * all'azienda dell'utente di test, e almeno un destinatario nel registro. Se l'azienda non e' il produttore o un
 * trasportatore del FIR il backend risponde 409 (nessuna scrittura) e lo scenario va in `skip`. La ricerca del FIR
 * avviene via API e lo scenario va in `skip` a runtime se non ce n'e' uno: mai un dato inventato. Va in `skip`
 * anche senza E2E_OPERATOR_USER/PASS. Scritture reali sull'ente: mai contro produzione.
 *
 * NB: questa spec non gira nel job e2e della CI (l'intera cartella `tests/rentri` e' esclusa perche' la fake
 * non e' avviata li'); la copertura del percorso in CI la da l'oracolo `rentri-p8-nuovo-destinatario.oracolo.spec.ts`.
 */

interface FirSommario {
  id: string
  rentriNumeroFir?: string | null
}

interface Azione {
  operazione: string
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function trovaFir(
  page: import('@playwright/test').Page,
  conNuovoDestinatario: boolean,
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
    const r = await getConRetry(page, `${getApiUrl()}/rentri/fir/${fir.id}/azioni`, {
      headers: bearer,
    })
    if (!r.ok()) continue
    const { azioni } = (await r.json()) as { azioni: Azione[] }
    const ha = azioni.some(a => a.operazione === 'NuovoDestinatario')
    if (ha === conNuovoDestinatario) return fir
  }
  return null
}

test.describe('RENTRI — nuovo destinatario dopo un respingimento (FIR in viaggio)', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'Il nuovo destinatario scrive sull’ente: mai contro produzione.'
  )

  test('«Nuovo destinatario»: il destinatario parte, si aggiunge all elenco e il pulsante sparisce', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, true, 'nuovoDestinatario')
    test.skip(
      !fir,
      "Nessun FIR legato a RENTRI respinto per cui l'ente proponga un nuovo destinatario."
    )

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.indicaNuovoDestinatario).toBeVisible()
    await detail.indicaNuovoDestinatario.click()
    await expect(detail.destinatarioDialog).toBeVisible()

    // Senza un destinatario scelto l'invio resta disabilitato.
    await expect(detail.destinatarioConferma).toBeDisabled()

    await apriDropdown(detail.destinatarioScelta)
    const opzioni = page.getByRole('option')
    // Il pannello si popola dopo la lettura dell'anagrafica: si attende la prima voce prima di contare.
    await opzioni
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => undefined)
    test.skip((await opzioni.count()) === 0, 'Nessun destinatario nel registro per questa azienda.')
    await scegliVoceDropdown(detail.destinatarioScelta, 'Destinatario RENTRI E2E', {
      giaAperto: true,
    })
    await expect(detail.destinatarioConferma).toBeEnabled()
    await detail.destinatarioConferma.click()

    // L'azienda dell'utente potrebbe non essere produttore o trasportatore del FIR, o il registro non avere
    // l'indirizzo completo: l'invio non parte e il dialog lo dice (nessuna scrittura sull'ente).
    await expect(detail.destinatariSuccessivi.or(detail.destinatarioErrore)).toBeVisible({
      timeout: 30_000,
    })
    if (await detail.destinatarioErrore.isVisible()) {
      const messaggio = (await detail.destinatarioErrore.textContent()) ?? ''
      test.skip(
        /non compare fra produttore e trasportatori|Dato mancante per RENTRI/i.test(messaggio),
        `Scenario non applicabile a questo FIR: ${messaggio}`
      )
      throw new Error(`Invio del nuovo destinatario rifiutato: ${messaggio}`)
    }

    // Il destinatario di partenza resta; non se ne puo indicare un secondo finche' il primo non e' firmato o annullato.
    await expect(detail.destinatariSuccessivi).toContainText('Destinatari successivi')
    await expect(detail.indicaNuovoDestinatario).toBeHidden()
  })

  test("un FIR per cui l'ente non propone un nuovo destinatario non mostra il pulsante", async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, false)
    test.skip(!fir, 'Nessun FIR legato a RENTRI senza nuovo destinatario disponibile.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.indicaNuovoDestinatario).toBeHidden()
  })
})
