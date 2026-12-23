import { test, expect } from '@playwright/test'
import {
  accediUiComeAzienda,
  clientDbLocale,
  creaAziendaDiTest,
  type AziendaDiTest,
} from '../../utils/azienda-di-test'
import { ATTESA_SERVER } from '../../utils/attese'
import { apriGuida, forzaTourGuscio, percorriTour, verificaScheda } from '../../utils/guida'

/**
 * Guida utente in-app: pannello, F1, ricerca, «Mostrami dove» e tour del primo accesso.
 * Il test legge soltanto, in un'AZIENDA DI TEST PROPRIA.
 */
const db = clientDbLocale()
let azienda: AziendaDiTest

test.describe('Guida utente', () => {
  test.skip(!db, 'serve un database locale (DATABASE_URL) per creare l’azienda di test')

  test.beforeAll(async () => {
    if (!db) return
    azienda = await creaAziendaDiTest(db, 'guida')
  })

  test.afterAll(async () => {
    await db?.$disconnect()
  })

  test.beforeEach(async ({ page }) => {
    await accediUiComeAzienda(page, azienda, 'admin')
  })

  test('il pulsante «?» apre la scheda della pagina', async ({ page }) => {
    await verificaScheda(page, '/cer', 'Ricerca codici CER')
  })

  test('F1 apre e chiude il pannello', async ({ page }) => {
    await page.goto('/cer')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: ATTESA_SERVER })
    await page.keyboard.press('F1')
    await expect(page.getByTestId('guida-pannello')).toBeVisible({ timeout: ATTESA_SERVER })
    await page.keyboard.press('F1')
    await expect(page.getByTestId('guida-pannello')).toBeHidden()
  })

  test('la ricerca trova una procedura e la apre', async ({ page }) => {
    await page.goto('/cer')
    await apriGuida(page)
    await page.getByTestId('guida-cerca').fill('rifiuti pericolosi')
    const risultato = page
      .getByTestId('guida-risultato')
      .filter({ hasText: 'Per vedere solo i rifiuti pericolosi' })
    await risultato.first().click()
    await expect(
      page.getByTestId('guida-procedura').filter({ hasText: 'rifiuti pericolosi' })
    ).toHaveAttribute('open', '')
  })

  test('«Mostrami dove» percorre il tour del catalogo CER', async ({ page }) => {
    await page.goto('/cer')
    await apriGuida(page)
    expect(await percorriTour(page)).toBeGreaterThanOrEqual(4)
  })

  test('il tour del primo accesso parte e si chiude con Esc', async ({ page }) => {
    await forzaTourGuscio(page)
    await page.goto('/cer')
    const popover = page.locator('.driver-popover')
    await expect(popover).toBeVisible({ timeout: ATTESA_SERVER })
    await page.keyboard.press('Escape')
    await expect(popover).toHaveCount(0)
  })
})
