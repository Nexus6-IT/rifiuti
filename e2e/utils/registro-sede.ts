import { expect, type Page } from '@playwright/test'
import { apriDropdown } from './attese'

/**
 * Con piu' sedi la pagina del registro mostra il pannello RENTRI sul registro predefinito, ma la colonna di
 * selezione e la trasmissione valgono solo con una sede FILTRATA (`RegistroComponent.rentriColonna`): senza filtro
 * l'elenco mescola registri diversi. Con una sola sede il filtro non c'e' e non serve.
 */
export async function filtraPerSede(page: Page, numIscrSito: string | null): Promise<void> {
  if (!numIscrSito) return
  const filtro = page.getByTestId('registro-sede-filtro')
  // `isVisible` non attende: la pagina carica i registri dopo il rendering iniziale, si aspetta il pannello interno
  // (l'host `p-dropdown` non ha un riquadro proprio).
  const presente = await filtro
    .locator('.p-dropdown')
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  if (!presente) return
  await apriDropdown(filtro)
  await page.getByRole('option', { name: new RegExp(numIscrSito) }).click()
  await expect(filtro).toContainText(new RegExp(numIscrSito))
}

/**
 * Attende che la riga del movimento risulti «Trasmessa» nella pagina del registro. L'esito si legge dall'ente in
 * background pochi secondi dopo la conferma e la pagina non si aggiorna da sola: si ricarica a ogni tentativo
 * (e, con piu' sedi, si rifiltra), fino a 90 secondi.
 */
export async function attendiMovimentoTrasmesso(
  page: Page,
  movimentoId: string,
  numIscrSito: string | null
): Promise<void> {
  await expect(async () => {
    await page.reload()
    await filtraPerSede(page, numIscrSito)
    await expect(page.getByTestId(`rentri-stato-${movimentoId}`)).toHaveText(/Trasmessa/, {
      timeout: 5_000,
    })
  }).toPass({ timeout: 90_000, intervals: [3_000] })
}
