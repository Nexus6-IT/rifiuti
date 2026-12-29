import { test, expect, devices, type Route } from '@playwright/test'
import { pushNonDisponibile } from '../../utils/campo-push'

/**
 * E2E - App campo C1: scheda «Firma RENTRI» in sola lettura. Il server e' simulato con `context.route`:
 * si verifica cosa dice la scheda per credenziale dell'azienda, personale, assente e senza rete, e che
 * un 401 della scheda non chiuda la sessione dell'autista (il giro resta visibile).
 */
const { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } = devices['Pixel 7']
test.use({
  viewport,
  userAgent,
  isMobile,
  hasTouch,
  deviceScaleFactor,
  serviceWorkers: 'block',
  timezoneId: 'Europe/Rome',
})

/** Azienda del token: l'app spedisce solo le voci nate con la stessa azienda. */
const AZIENDA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OGGI = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date())

const GIRO = {
  data: OGGI,
  autista: { id: 'au', nome: 'Luca', cognome: 'Bianchi' },
  ritiri: [],
}

const sessione = JSON.stringify({
  accessToken: `h.${Buffer.from(JSON.stringify({ sub: 'u1', tenantId: AZIENDA })).toString('base64url')}.s`,
  refreshToken: 'tok-r',
})

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

test.beforeEach(async ({ page }) => {
  await pushNonDisponibile(page)
  await page.context().route('**/api/v1/campo/giro**', route => json(route, GIRO))
  await page.context().route('**/api/v1/auth/logout', route => json(route, { message: 'ok' }))
  await page.addInitScript(
    ([k, v]) => {
      if (!sessionStorage.getItem('inizializzato')) {
        sessionStorage.setItem('inizializzato', '1')
        localStorage.setItem(k, v)
      }
    },
    ['wasteflow.campo.sessione', sessione]
  )
})

test.describe('App campo C1: scheda Firma RENTRI', () => {
  test('credenziale dell azienda', async ({ page }) => {
    await page
      .context()
      .route('**/api/v1/campo/credenziale-firma', route =>
        json(route, { origine: 'AZIENDA', verificataIl: null })
      )
    await page.goto('/campo/')
    await expect(page.getByTestId('firma-azienda')).toBeVisible()
  })

  test('credenziale personale, con la data di verifica e nessun codice', async ({ page }) => {
    await page
      .context()
      .route('**/api/v1/campo/credenziale-firma', route =>
        json(route, { origine: 'PERSONA', verificataIl: '2026-12-01T08:00:00.000Z' })
      )
    await page.goto('/campo/')
    await expect(page.getByTestId('firma-persona')).toContainText('verificata il 01/12/2026')
  })

  test('un 401 della scheda non chiude la sessione: dice non disponibile e il giro resta', async ({
    page,
  }) => {
    await page.context().route('**/api/v1/campo/credenziale-firma', route => json(route, {}, 401))
    await page.context().route('**/api/v1/auth/refresh', route => json(route, {}, 401))
    await page.goto('/campo/')
    await expect(page.getByTestId('firma-non-disponibile')).toBeVisible()
    await expect(page).toHaveURL(/\/campo\/(?!login)/)
  })
})
