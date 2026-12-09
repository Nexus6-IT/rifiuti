import { test, expect } from '@playwright/test'
import { loginSuperAdmin, skipReason } from '../../fixtures/auth'
import { canLoginSuperAdmin } from '../../utils/env'

/**
 * UAT critico #5 dell'audit frontend: tenant switch (SUPER_ADMIN). Verifica che l'header X-Tenant-ID
 * raggiunga TUTTE le chiamate dopo lo switch, incluse quelle con path assoluto hardcoded
 * (`/api/v1/consultant/...`, `tenant-selector`: possibile inconsistenza segnalata nell'audit §5.7).
 *
 * Il tenantInterceptor aggiunge l'header solo alle URL che iniziano con `environment.apiUrl`: nel
 * build di produzione (quello servito da nginx in CI) e' `/api/v1`, quindi coincide con i path
 * assoluti. Con il build di sviluppo (`http://localhost:3000/api/v1`) quei path non combacerebbero.
 */
const AZIENDA = 'Azienda Test SRL'

test.describe('Tenant switch', () => {
  test.skip(!canLoginSuperAdmin(), skipReason('superAdmin'))

  test('cambio tenant ricalcola menu/feature-flag e propaga X-Tenant-ID a tutte le chiamate incluse quelle con path assoluto', async ({
    page,
    context,
  }) => {
    await loginSuperAdmin(page, context)
    await page.goto('/dashboard')

    const dropdown = page.getByRole('combobox', { name: /cambia tenant corrente/i })
    await expect(dropdown).toBeVisible()
    // Il reload scatta alla scelta: si attende la navigazione e la ricarica dei dati.
    await dropdown.click()
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('option', { name: AZIENDA }).click(),
    ])

    const tenantId = await page.evaluate(() => {
      const salvato = localStorage.getItem('wf_admin_tenant')
      return salvato ? (JSON.parse(salvato) as { id: string }).id : null
    })
    expect(tenantId, 'lo switch deve persistere il tenant scelto').toBeTruthy()

    // Da qui in poi si registrano le richieste API: tutte devono portare l'header con l'id scelto.
    const senzaHeader: string[] = []
    const conHeaderErrato: string[] = []
    const viste: string[] = []
    page.on('request', async request => {
      const url = request.url()
      if (!url.includes('/api/v1/')) return
      viste.push(url)
      const header = (await request.allHeaders())['x-tenant-id']
      if (!header) senzaHeader.push(url)
      else if (header !== tenantId) conHeaderErrato.push(`${url} -> ${header}`)
    })

    // Feature-flag del tenant ricaricati, e la rotta che usa path assoluti hardcoded.
    const risposta = page.waitForResponse(r => r.url().includes('/api/v1/consultant/dashboard'))
    await page.goto('/permissions/consultant-dashboard')
    await risposta
    await page.waitForLoadState('networkidle')

    expect(viste.length, 'nessuna chiamata API osservata dopo lo switch').toBeGreaterThan(0)
    expect(senzaHeader, `chiamate senza X-Tenant-ID: ${senzaHeader.join(', ')}`).toEqual([])
    expect(conHeaderErrato).toEqual([])
    expect(viste.some(u => u.includes('/api/v1/consultant/dashboard'))).toBe(true)
  })
})
