import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason } from '../../fixtures/auth'
import { getApiUrl, hasRoleCredentials } from '../../utils/env'
import { getConRetry } from '../../utils/rentri-dati'

/**
 * Verifica end-to-end R4 (unità locali dall'ente, autocomplete CER,
 * aggiornamento manuale) — R4 Task 8 Step 1.
 *
 * Stessa convenzione delle altre spec della suite (`fir-rentri-status.spec.ts`):
 * `test.skip()` condizionale a runtime sulle credenziali (`E2E_ADMIN_USER/PASS`,
 * `E2E_OPERATOR_USER/PASS`), MAI un test vuoto che passa silenziosamente. Le
 * credenziali E2E non sono impostate in questo ambiente locale (v.
 * `e2e/fixtures/auth.ts`): i test qui sotto sono scritti per girare per
 * intero non appena l'ambiente le fornisce (CI/staging), non solo per
 * "esistere".
 */

test.describe('Area RENTRI — unità locali, autocomplete CER, aggiornamento manuale (R4)', () => {
  test("la sezione «Unità locali» mostra i siti letti dall'ente per un tenant admin", async ({
    page,
    context,
  }) => {
    test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
    await loginAndSaveState(page, context, 'admin')

    await page.goto('/rentri/unita-locali')

    // O la tabella è già popolata dalla cache locale, o compare l'invito a
    // configurare il numero di iscrizione (tenant senza certificato RENTRI):
    // in nessuno dei due casi il test deve restare bloccato sul loading.
    await expect(page.getByTestId('rentri-siti-loading')).toBeHidden({ timeout: 15_000 })

    const nonConfigurato = page.getByTestId('rentri-siti-non-configurato')
    // Si attende che la pagina decida (invito a configurare oppure tabella/azione): `isVisible()` immediato
    // leggeva lo stato prima del rendering.
    await expect(
      nonConfigurato
        .or(page.getByTestId('rentri-siti-tabella'))
        .or(page.getByTestId('rentri-siti-aggiorna-btn'))
        .first()
    ).toBeVisible()
    test.skip(
      await nonConfigurato.isVisible(),
      'Tenant admin senza numero di iscrizione RENTRI configurato: nessuna unità locale da leggere in questo ambiente.'
    )

    await expect(page.getByTestId('rentri-siti-tabella')).toBeVisible()
    const righe = page.locator('[data-testid^="rentri-siti-row-"]')
    await expect(righe.first()).toBeVisible()
  })

  test("l'autocomplete CER del form di creazione FIR interroga il backend con il filtro presenteInRentri=true", async ({
    page,
    context,
  }) => {
    // Non richiede un tenant admin: qualunque operatore che crei un FIR
    // esercita l'autocomplete. Verifica la richiesta di rete reale invece di
    // dipendere da un codice specifico marcato non-presente nella fixture del
    // tenant (che nessun ambiente E2E garantisce di avere pronto) — v.
    // `apps/frontend/src/app/features/cer/cer-select.component.ts` (default
    // `presenteInRentri=true`) e `cer.service.ts#searchCER`.
    test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
    await loginAndSaveState(page, context, 'operator')

    await page.goto('/fir')
    // Il pulsante compare dopo il caricamento della lista: va atteso (un `isVisible()` immediato lo
    // mancava e il dialog di creazione, con l'autocomplete CER, non si apriva mai).
    await page
      .getByRole('button', { name: /nuovo fir/i })
      .first()
      .click()

    const richiestaCer = page.waitForRequest(
      req => req.url().includes('/cer/search') && req.method() === 'GET',
      { timeout: 15_000 }
    )

    const autocomplete = page.getByTestId('fir-cer-autocomplete').locator('input')
    await autocomplete.click()
    await autocomplete.fill('13')

    const richiesta = await richiestaCer
    const url = new URL(richiesta.url())
    expect(url.searchParams.get('presenteInRentri')).toBe('true')
  })

  test("«Aggiorna dall'ente» aggiorna la data di ultimo aggiornamento visibile in tabella", async ({
    page,
    context,
  }) => {
    test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
    await loginAndSaveState(page, context, 'admin')

    await page.goto('/rentri/unita-locali')
    await expect(page.getByTestId('rentri-siti-loading')).toBeHidden({ timeout: 15_000 })

    const nonConfigurato = page.getByTestId('rentri-siti-non-configurato')
    // Si attende che la pagina decida (invito a configurare oppure tabella/azione): `isVisible()` immediato
    // leggeva lo stato prima del rendering.
    await expect(
      nonConfigurato
        .or(page.getByTestId('rentri-siti-tabella'))
        .or(page.getByTestId('rentri-siti-aggiorna-btn'))
        .first()
    ).toBeVisible()
    test.skip(
      await nonConfigurato.isVisible(),
      "Tenant admin senza numero di iscrizione RENTRI configurato: azione «Aggiorna dall'ente» non disponibile."
    )

    const aggiornaBtn = page.getByTestId('rentri-siti-aggiorna-btn')
    await expect(aggiornaBtn).toBeVisible()

    // Istante PRIMA del click, letto dall'API (millisecondi): la cella della tabella ha la granularita' del
    // minuto e, subito dopo il caricamento della pagina (che puo' gia' allineare dall'ente), un confronto sul
    // testo della cella darebbe «uguale» anche se il pulsante ha aggiornato.
    const accessToken = await page.evaluate(() => localStorage.getItem('accessToken'))
    const ultimoAggiornamento = (items: Array<{ updatedAt: string }>): number =>
      Math.max(0, ...items.map(i => Date.parse(i.updatedAt)))
    const lettura = await getConRetry(page, `${getApiUrl()}/rentri/siti`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    const istantePrima = lettura.ok()
      ? ultimoAggiornamento(
          ((await lettura.json()) as { items: Array<{ updatedAt: string }> }).items
        )
      : 0

    const rispostaAggiorna = page.waitForResponse(
      resp => resp.url().includes('/rentri/siti/aggiorna') && resp.request().method() === 'POST',
      { timeout: 20_000 }
    )
    await aggiornaBtn.click()
    const risposta = await rispostaAggiorna
    expect(risposta.ok()).toBeTruthy()

    // Le unita' locali riscritte dall'ente portano un `updatedAt` successivo a quello letto prima del click.
    const dopo = ((await risposta.json()) as { items: Array<{ updatedAt: string }> }).items
    test.skip(
      dopo.length === 0,
      "L'ente non ha restituito alcuna unità locale per questo operatore in questo ambiente."
    )
    expect(ultimoAggiornamento(dopo)).toBeGreaterThan(istantePrima)

    await expect(page.getByTestId('rentri-siti-loading')).toBeHidden({ timeout: 15_000 })
    await expect(page.getByTestId('rentri-siti-tabella')).toBeVisible()
  })
})
