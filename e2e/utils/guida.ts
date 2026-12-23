/**
 * Helper e2e per la guida in-app (pulsante «?», pannello Aiuto, tour). Selettori: solo i
 * `data-testid` del pannello e le classi della libreria dei tour (driver.js).
 */
import { expect, type Page } from '@playwright/test'
import { ATTESA_SERVER } from './attese'

/** Chiave del frontend che fa partire il tour del guscio anche sotto webdriver. */
const CHIAVE_FORZA_GUSCIO = 'wasteflow.guida.forza-guscio'

/** Apre il pannello Aiuto col pulsante «?» e attende il contenuto. */
export async function apriGuida(page: Page): Promise<void> {
  await page.getByTestId('guida-apri').click()
  await expect(page.getByTestId('guida-pannello')).toBeVisible({ timeout: ATTESA_SERVER })
}

/** Va alla rotta, apre la guida e verifica il titolo della scheda. */
export async function verificaScheda(page: Page, rotta: string, titolo: string): Promise<void> {
  await page.goto(rotta)
  await apriGuida(page)
  await expect(page.getByTestId('guida-titolo')).toHaveText(titolo, { timeout: ATTESA_SERVER })
}

/** Avvia «Mostrami dove» e percorre il tour fino a «Fine»; restituisce i passi visti. */
export async function percorriTour(page: Page): Promise<number> {
  await page.getByTestId('guida-mostrami').click()
  const popover = page.locator('.driver-popover')
  let passi = 0
  // Tetto di sicurezza: nessuna scheda ha tanti passi.
  for (let i = 0; i < 20; i++) {
    await expect(popover).toBeVisible({ timeout: ATTESA_SERVER })
    passi++
    const avanti = popover.locator('.driver-popover-next-btn')
    const ultimo = ((await avanti.textContent()) ?? '').trim() === 'Fine'
    await avanti.click()
    if (ultimo) break
  }
  await expect(popover).toHaveCount(0)
  return passi
}

/** Fa partire il tour del primo accesso; va chiamata prima di `page.goto`. */
export async function forzaTourGuscio(page: Page): Promise<void> {
  await page.addInitScript(chiave => localStorage.setItem(chiave, '1'), CHIAVE_FORZA_GUSCIO)
}
