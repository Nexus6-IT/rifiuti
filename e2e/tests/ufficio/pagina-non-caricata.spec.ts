import { test, expect, type Page } from '@playwright/test'

/**
 * E2E - Dopo un deploy i file .js della versione precedente non ci sono piu': chi ha l'app aperta e
 * va su una pagina mai visitata deve arrivarci lo stesso, o leggere un messaggio in italiano.
 *
 * API e 404 sono simulati con `page.route`: nessun file del container viene toccato.
 */
test.use({ serviceWorkers: 'block' })

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const TOKEN = `${b64({ alg: 'none' })}.${b64({
  id: 'u1',
  sub: 'u1',
  email: 'admin@example.test',
  role: 'ADMIN',
  exp: Math.floor(Date.now() / 1000) + 3600,
})}.x`

const MOCK: Array<[RegExp, unknown]> = [
  [/\/auth\/profile$/, { id: 'u1', email: 'admin@example.test', role: 'ADMIN' }],
  [/\/me\/company$/, { id: 't1', ragioneSociale: 'Ecologia di prova S.r.l.', ruolo: 'ADMIN' }],
  [/\/me\/features$/, { features: ['fir', 'contratti'] }],
  [/\/me\/tenants$/, []],
  [/\/notifications\/unread-count$/, { count: 0 }],
  [/\/notifications$/, []],
]

/**
 * Apre l'app sui FIR. Dopo `pubblica()` ogni .js non ancora scaricato risponde 404; con
 * `alCaricamentoTornano` i file ci sono di nuovo appena il browser chiede una pagina intera.
 */
async function appAperta(page: Page, { alCaricamentoTornano }: { alCaricamentoTornano: boolean }) {
  const scaricati = new Set<string>()
  const stato = { pubblicata: false, caricamenti: 0, mancanti: 0 }

  await page.addInitScript(t => {
    localStorage.setItem('accessToken', t)
    localStorage.setItem('refreshToken', t)
  }, TOKEN)
  await page.route('**/*', route => {
    const richiesta = route.request()
    const { pathname } = new URL(richiesta.url())
    if (pathname.startsWith('/api/v1/')) {
      const trovato = MOCK.find(([re]) => re.test(pathname))
      return route.fulfill({ json: trovato ? trovato[1] : { data: [], items: [], total: 0 } })
    }
    if (richiesta.isNavigationRequest()) {
      stato.caricamenti++
      if (alCaricamentoTornano) stato.pubblicata = false
    }
    if (pathname.endsWith('.js')) {
      if (stato.pubblicata && !scaricati.has(pathname)) {
        stato.mancanti++
        return route.fulfill({ status: 404, contentType: 'text/html', body: 'Not Found' })
      }
      scaricati.add(pathname)
    }
    return route.continue()
  })

  await page.goto('/fir')
  await expect(voce(page, '/contratti')).toBeVisible()
  await page.waitForLoadState('networkidle')
  stato.caricamenti = 0
  return { stato, pubblica: () => (stato.pubblicata = true) }
}

const voce = (page: Page, rotta: string) => page.locator(`a[href="${rotta}"]:visible`).first()
const messaggio = (page: Page) => page.getByRole('dialog', { name: 'Pagina da ricaricare' })

test.describe('Pagina non caricata dopo un deploy', () => {
  test('il file vecchio non c’è più: la pagina si apre da sola con la versione nuova', async ({
    page,
  }) => {
    const { stato, pubblica } = await appAperta(page, { alCaricamentoTornano: true })
    pubblica()
    await voce(page, '/contratti').click()

    await expect(page.locator('app-contracts-list')).toBeVisible()
    await expect(page).toHaveURL(/\/contratti$/)
    expect(stato.mancanti).toBeGreaterThan(0)
    expect(stato.caricamenti).toBe(1)
    await expect(messaggio(page)).toHaveCount(0)
  })

  test('il file manca anche dopo: una sola ricarica, poi il messaggio con «Ricarica»', async ({
    page,
  }) => {
    const { stato, pubblica } = await appAperta(page, { alCaricamentoTornano: false })
    pubblica()
    await voce(page, '/contratti').click()

    await expect(messaggio(page)).toBeVisible()
    await expect(page.getByText(/Loading chunk|ChunkLoadError/)).toHaveCount(0)
    // Un ciclo ricaricherebbe ancora: si lascia il tempo di vederlo.
    await page.waitForTimeout(3000)
    expect(stato.caricamenti).toBe(1)

    await messaggio(page).getByRole('button', { name: 'Ricarica' }).click()
    await expect.poll(() => stato.caricamenti).toBe(2)
    await expect(messaggio(page)).toBeVisible()
  })
})
