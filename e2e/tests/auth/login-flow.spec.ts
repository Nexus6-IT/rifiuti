import { test, expect } from '@playwright/test'
import { LoginPage } from '../../pages/login.page'
import { KeycloakLoginPage } from '../../pages/keycloak-login.page'
import { DashboardPage } from '../../pages/dashboard.page'
import { loginAndSaveState, skipReason } from '../../fixtures/auth'
import { hasRoleCredentials, getRoleCredentials, getDevLoginSeedEmail } from '../../utils/env'
import { devLoginTokens } from '../../utils/api-client'

/**
 * Ciclo di login SPID/Keycloak completo (UAT critico #1 dell'audit
 * frontend). Skip condizionale se mancano le credenziali E2E_ADMIN_USER/PASS
 * — non deve MAI fallire rumorosamente in loro assenza.
 *
 * TODO(credenziali): rimuovere/rivedere lo skip quando E2E_ADMIN_USER/PASS
 * saranno disponibili. Vedi e2e/fixtures/auth.ts per i dettagli del TODO sul
 * flusso Keycloak.
 */
test.describe('Login SPID/Keycloak', () => {
  test.skip(!hasRoleCredentials('admin'), skipReason('admin'))

  test('login completo porta alla dashboard con sessione valida', async ({ page, context }) => {
    await loginAndSaveState(page, context, 'admin')
    const dashboard = new DashboardPage(page)
    await dashboard.expectLoaded()
  })

  test('logout invalida la sessione e torna a /login', async ({ page, context }) => {
    await loginAndSaveState(page, context, 'admin')
    const dashboard = new DashboardPage(page)
    await dashboard.expectLoaded()
    await dashboard.logoutButton.click()
    await page.waitForURL(/\/login/)
  })

  // Meta' guardata del percorso returnUrl (quella che funziona): l'authGuard rimanda a /login
  // conservando la rotta richiesta. Non richiede credenziali.
  test('deep-link su rotta protetta senza sessione: redirect a /login con returnUrl', async ({
    page,
  }) => {
    await page.goto('/fir')
    await page.waitForURL(/\/login/)
    expect(new URL(page.url()).searchParams.get('returnUrl')).toBe('/fir')
  })

  // Il ritorno alla pagina richiesta (fix G11): «Accedi» manda il percorso nel RelayState SAML
  // («ritorno.<base64url>»), il backend lo rivalida e lo rimette nel fragment del callback.
  // Meta' 1: il click su «Accedi» porta il returnUrl. L'avvio del login si ferma qui
  // (la richiesta e' intercettata), cosi' non servono credenziali ne' Keycloak.
  test('«Accedi» da /login?returnUrl=/fir manda il ritorno nel RelayState', async ({ page }) => {
    let richiesta: URL | null = null
    await page.route('**/auth/spid/login**', async route => {
      richiesta = new URL(route.request().url())
      await route.fulfill({ status: 200, contentType: 'text/html', body: 'idp' })
    })

    await page.goto('/fir')
    await page.waitForURL(/\/login/)
    await new LoginPage(page).clickAccedi()
    await expect.poll(() => richiesta).not.toBeNull()

    const relayState = richiesta!.searchParams.get('RelayState') ?? ''
    expect(relayState.startsWith('ritorno.')).toBe(true)
    expect(Buffer.from(relayState.slice('ritorno.'.length), 'base64url').toString('utf8')).toBe(
      '/fir'
    )
  })

  // Meta' 2: il callback porta alla pagina richiesta, ma solo se e' un percorso interno.
  test('callback con returnUrl interno atterra sulla rotta richiesta', async ({ page }) => {
    const { accessToken, refreshToken } = await devLoginTokens(getDevLoginSeedEmail('admin')!)
    const fragment = new URLSearchParams({ accessToken, refreshToken, returnUrl: '/fir' })
    await page.goto(`/auth/callback#${fragment}`)
    // Per pathname: l'URL del callback contiene «/fir» anche nel fragment (returnUrl).
    await page.waitForURL(url => url.pathname === '/fir', { timeout: 30_000 })
  })

  test('callback con returnUrl esterno atterra sulla dashboard (niente open redirect)', async ({
    page,
  }) => {
    const { accessToken, refreshToken } = await devLoginTokens(getDevLoginSeedEmail('admin')!)
    const fragment = new URLSearchParams({
      accessToken,
      refreshToken,
      returnUrl: '//evil.example/x',
    })
    await page.goto(`/auth/callback#${fragment}`)
    await page.waitForURL(url => url.pathname === '/dashboard', { timeout: 30_000 })
    expect(page.url()).not.toContain('evil.example')
  })

  // Giro completo con Keycloak reale (solo con E2E_ADMIN_USER/PASS): dopo il login si torna a /fir.
  test('deep-link su rotta protetta prima del login: dopo il login SPID si torna alla rotta originale (returnUrl)', async ({
    page,
  }) => {
    const creds = getRoleCredentials('admin')
    test.skip(!creds, skipReason('admin'))

    await page.goto('/fir')
    await page.waitForURL(/\/login/)
    await new LoginPage(page).clickAccedi()
    const kcLogin = new KeycloakLoginPage(page)
    expect(await kcLogin.isShowing()).toBe(true)
    await kcLogin.login(creds!.email, creds!.password)

    await page.waitForURL(url => url.pathname === '/fir', { timeout: 30_000 })
  })
})
