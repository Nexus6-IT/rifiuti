import { test, expect, type Page } from '@playwright/test'
import { loginSuperAdmin, skipReason } from '../../fixtures/auth'
import { canLoginSuperAdmin } from '../../utils/env'
import { AdminUsersPage } from '../../pages/admin-users.page'
import { DashboardPage } from '../../pages/dashboard.page'

/**
 * UAT critico #4 dell'audit frontend: impersonificazione SUPER_ADMIN -> utente.
 * Avvio da /admin/utenti -> banner globale visibile su ogni pagina ->
 * "Torna al tuo account" ripristina il token originale senza re-login.
 *
 * Login: SUPER_ADMIN del seed (`superadmin@test.com`) via dev-login, oppure Keycloak se ci sono
 * E2E_SUPERADMIN_USER/PASS. L'utente impersonato e' `operator@test.com` del seed: l'impersonificazione
 * emette solo token (non tocca l'epoca di sessione, che scrive solo il login SPID), quindi non
 * invalida le sessioni delle altre spec che usano lo stesso utente.
 */
const UTENTE_IMPERSONATO = 'operator@test.com'

/** Avvia l'impersonificazione dalla lista utenti e attende l'arrivo sulla dashboard impersonata. */
async function impersonaOperatore(page: Page): Promise<void> {
  const adminUsers = new AdminUsersPage(page)
  await adminUsers.goto()
  await adminUsers.expectLoaded()

  const row = adminUsers.rowByEmail(UTENTE_IMPERSONATO)
  await expect(row).toHaveCount(1)
  await adminUsers.impersona(row)
  // Conferma del dialogo «Impersona utente».
  await page.getByRole('alertdialog').getByRole('button', { name: 'Impersona' }).click()
  await page.waitForURL(/\/dashboard/)
}

test.describe('Impersonificazione utente (SUPER_ADMIN)', () => {
  test.skip(!canLoginSuperAdmin(), skipReason('superAdmin'))

  test('avvio impersonificazione mostra il banner globale persistente', async ({
    page,
    context,
  }) => {
    await loginSuperAdmin(page, context)
    await impersonaOperatore(page)

    const dashboard = new DashboardPage(page)
    await expect(dashboard.impersonationBanner).toBeVisible()
    await expect(dashboard.impersonationBanner).toContainText(/operator/i)

    // Il banner deve restare visibile navigando su un'altra pagina.
    await page.goto('/fir')
    await expect(page).toHaveURL(/\/fir/)
    await expect(dashboard.impersonationBanner).toBeVisible()
  })

  test('"Torna al tuo account" ripristina il token originale senza richiedere nuovo login', async ({
    page,
    context,
  }) => {
    await loginSuperAdmin(page, context)
    await impersonaOperatore(page)

    const dashboard = new DashboardPage(page)
    await expect(dashboard.impersonationBanner).toBeVisible()
    await dashboard.exitImpersonationButton.click()
    await page.waitForURL(/\/dashboard/)
    await expect(dashboard.impersonationBanner).toBeHidden()

    // Le chiavi dell'impersonificazione sono state ripulite, nessun passaggio da /login.
    const chiavi = await page.evaluate(() => ({
      token: localStorage.getItem('wf_impersonator_token'),
      refresh: localStorage.getItem('wf_impersonator_refresh'),
      nome: localStorage.getItem('wf_impersonating_name'),
    }))
    expect(chiavi).toEqual({ token: null, refresh: null, nome: null })

    // Si e' di nuovo il SUPER_ADMIN: /admin/utenti (riservato al ruolo originale) mostra la lista.
    const adminUsers = new AdminUsersPage(page)
    await adminUsers.goto()
    await adminUsers.expectLoaded()
    await expect(adminUsers.rowByEmail(UTENTE_IMPERSONATO)).toHaveCount(1)
  })
})
