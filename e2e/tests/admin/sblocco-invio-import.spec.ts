import { test, expect, type Page, type Route } from '@playwright/test'

/**
 * E2E - Import I9: sblocco dell'invio di un lotto importato, percorso del SUPER_ADMIN.
 *
 * L'API e' simulata con `page.route` (come `tests/ufficio/pwa-telefono.spec.ts`): si prova la SPA, non
 * il backend, e la prova gira anche in CI senza un utente SUPER_ADMIN reale (il backend e' coperto dalle
 * `*.postgres.spec.ts` di `application/migrazione/sblocco`). Il «server» finto ricorda lo stato: dopo lo
 * sblocco il rapporto riletto mostra il lotto sbloccato.
 *
 * Cosa si prova:
 *  - il pulsante «Sblocca l'invio» c'e' e porta a un secondo passaggio con i conteggi: il primo clic NON
 *    sblocca (nessuna POST di sblocco, solo l'anteprima);
 *  - solo la conferma esplicita manda `conferma: true`, con la versione del rapporto letta;
 *  - dopo lo sblocco la pagina mostra chi/quando/conteggi e non offre piu' il pulsante;
 *  - senza verbale il pulsante e' mostrato ma disabilitato, con la ragione scritta;
 *  - un ADMIN non vede la pagina e non chiama nulla.
 */
const TENANT = '33333333-3333-4333-8333-333333333333'
const RADICE = '44444444-4444-4444-8444-444444444444'
const LOTTO = '55555555-5555-4555-8555-555555555555'

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = (role: string) =>
  `${b64({ alg: 'none' })}.${b64({
    id: 'u1',
    sub: 'u1',
    email: 'super@example.test',
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.x`

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const ANTEPRIMA = {
  giaSuRentri: 2,
  daTrasmettere: 5,
  nonTrasmissibili: 1,
  firSbloccati: 0,
  obbligoDal: '2025-02-13',
}

interface Server {
  chiamate: Array<{ metodo: string; percorso: string; corpo: Record<string, unknown> | null }>
  sbloccato: boolean
}

function rapporto(s: Server, opzioni: { verbale: boolean }) {
  const { obbligoDal: _scartato, ...conteggi } = ANTEPRIMA
  return {
    id: RADICE,
    radiceId: RADICE,
    versione: 1,
    stato: 'CHIUSO',
    lottiImportIds: [LOTTO],
    esiti: {
      archivioSorgente: 'WW00012026',
      confronti: [],
      campione: { seme: 'seme-1', richiesti: 0, movimenti: 0, fir: 0 },
      accettazioni: {},
    },
    hashRapporto: 'a'.repeat(64),
    chiusoIl: '2026-12-04T09:00:00.000Z',
    campioni: [],
    verbali: opzioni.verbale
      ? [
          {
            id: 'v1',
            versioneRapporto: 1,
            nomeFile: 'verbale.pdf',
            dimensione: 1000,
            sha256: 'b'.repeat(64),
            createdAt: '2026-12-04T08:00:00.000Z',
          },
        ]
      : [],
    valutazione: {
      chiudibile: true,
      differenzeAperte: [],
      campioniSenzaEsito: 0,
      campioniNonCorrispondono: 0,
    },
    obbligoRegistroRentriDal: '2025-02-13',
    lotti: [
      {
        id: LOTTO,
        ambito: 'REGISTRO',
        archivio: 'WW00012026',
        stato: 'COMPLETATO',
        sblocco: s.sbloccato
          ? {
              sbloccatoIl: '2026-12-04T10:00:00.000Z',
              sbloccatoDa: 'u1',
              ...conteggi,
            }
          : null,
      },
    ],
  }
}

async function conSessione(page: Page, role: string, opzioni = { verbale: true }): Promise<Server> {
  const server: Server = { chiamate: [], sbloccato: false }
  const t = token(role)
  await page.addInitScript(valore => {
    localStorage.setItem('accessToken', valore)
    localStorage.setItem('refreshToken', valore)
  }, t)
  await page.route('**/api/v1/**', route => {
    const richiesta = route.request()
    const percorso = new URL(richiesta.url()).pathname.replace(/^\/api\/v1/, '')
    const metodo = richiesta.method()
    if (percorso.startsWith('/admin/import')) {
      server.chiamate.push({
        metodo,
        percorso,
        corpo: metodo === 'POST' ? (richiesta.postDataJSON() as Record<string, unknown>) : null,
      })
    }
    if (/\/auth\/profile$/.test(percorso))
      return json(route, { id: 'u1', email: 'super@example.test', role })
    if (/\/me\/features$/.test(percorso)) return json(route, { features: [] })
    // Elenchi nudi (il layout li usa come array: un oggetto qui romperebbe il rendering).
    if (/\/(me|admin)\/tenants$/.test(percorso)) return json(route, [])
    if (/\/notifications\/unread-count$/.test(percorso)) return json(route, { count: 0 })
    if (percorso === '/admin/import/rapporti' && metodo === 'GET')
      return json(route, [
        {
          radiceId: RADICE,
          versione: 1,
          stato: 'CHIUSO',
          archivio: 'WW00012026',
          lottiImportIds: [LOTTO],
          creatoIl: '2026-12-04T08:00:00.000Z',
          chiudibile: true,
          differenzeAperte: 0,
          campioniSenzaEsito: 0,
          verbali: opzioni.verbale ? 1 : 0,
        },
      ])
    if (percorso === `/admin/import/rapporti/${RADICE}` && metodo === 'GET')
      return json(route, rapporto(server, opzioni))
    if (percorso === `/admin/import/lotti/${LOTTO}/sblocca/anteprima` && metodo === 'POST')
      return json(route, ANTEPRIMA)
    if (percorso === `/admin/import/lotti/${LOTTO}/sblocca` && metodo === 'POST') {
      server.sbloccato = true
      return json(route, { sbloccoId: 's1', ...ANTEPRIMA })
    }
    return json(route, { data: [], items: [], total: 0 })
  })
  return server
}

async function apriRapporto(page: Page) {
  await page.goto('/admin/riconciliazione-import')
  await page.getByTestId('riconciliazione-tenant').fill(TENANT)
  await page.getByTestId('riconciliazione-cerca').getByRole('button').click()
  await page.getByTestId(`riconciliazione-apri-${RADICE}`).getByRole('button').click()
  await expect(page.getByTestId('sblocco-sezione')).toBeVisible()
}

const sblocchi = (s: Server) =>
  s.chiamate.filter(c => c.metodo === 'POST' && c.percorso.endsWith('/sblocca'))

test.describe('Import I9: sblocco dell invio (SUPER_ADMIN)', () => {
  test('due passaggi: il primo clic mostra l anteprima, solo la conferma sblocca', async ({
    page,
  }) => {
    const server = await conSessione(page, 'SUPER_ADMIN')
    await apriRapporto(page)

    const avvia = page.getByTestId(`sblocco-avvia-${LOTTO}`).getByRole('button')
    await expect(avvia).toBeEnabled()
    await avvia.click()

    // Secondo passaggio: i conteggi e l avviso, ma NESSUNA POST di sblocco ancora.
    const box = page.getByTestId('sblocco-conferma-box')
    await expect(box).toBeVisible()
    await expect(box).toContainText('5')
    await expect(box).toContainText('Nessun invio parte ora')
    await expect(box).toContainText('Trasmetti ora')
    await expect(box).toContainText('2025-02-13')
    expect(sblocchi(server)).toHaveLength(0)
    expect(
      server.chiamate.some(c => c.percorso.endsWith('/sblocca/anteprima') && c.metodo === 'POST')
    ).toBe(true)

    await page.getByTestId('sblocco-conferma').getByRole('button').click()

    // Dopo lo sblocco: traccia visibile e pulsante sparito.
    await expect(page.getByTestId(`sblocco-fatto-${LOTTO}`)).toContainText('Invio sbloccato')
    await expect(page.getByTestId(`sblocco-fatto-${LOTTO}`)).toContainText('2 gia su RENTRI')
    await expect(page.getByTestId(`sblocco-fatto-${LOTTO}`)).toContainText('5 in coda')
    await expect(page.getByTestId(`sblocco-avvia-${LOTTO}`)).toHaveCount(0)

    const post = sblocchi(server)
    expect(post).toHaveLength(1)
    expect(post[0].corpo).toMatchObject({
      tenantId: TENANT,
      rapportoId: RADICE,
      versione: 1,
      conferma: true,
    })
  })

  test('annullare il secondo passaggio non sblocca nulla', async ({ page }) => {
    const server = await conSessione(page, 'SUPER_ADMIN')
    await apriRapporto(page)
    await page.getByTestId(`sblocco-avvia-${LOTTO}`).getByRole('button').click()
    await expect(page.getByTestId('sblocco-conferma-box')).toBeVisible()
    await page.getByTestId('sblocco-annulla').getByRole('button').click()
    await expect(page.getByTestId('sblocco-conferma-box')).toHaveCount(0)
    await expect(page.getByTestId(`sblocco-avvia-${LOTTO}`)).toBeVisible()
    expect(sblocchi(server)).toHaveLength(0)
  })

  test('senza verbale il pulsante e disabilitato e dice perche', async ({ page }) => {
    const server = await conSessione(page, 'SUPER_ADMIN', { verbale: false })
    await apriRapporto(page)
    await expect(page.getByTestId(`sblocco-avvia-${LOTTO}`).getByRole('button')).toBeDisabled()
    await expect(page.getByTestId('sblocco-motivo-blocco')).toContainText('verbale firmato')
    expect(server.chiamate.some(c => c.percorso.includes('/sblocca'))).toBe(false)
  })
})

test.describe('Import I9: gli altri ruoli', () => {
  test('un ADMIN dell azienda non vede la pagina e non chiama l import', async ({ page }) => {
    const server = await conSessione(page, 'ADMIN')
    await page.goto('/admin/riconciliazione-import')
    await expect(page.getByTestId('sblocco-sezione')).toHaveCount(0)
    await expect(page.getByTestId('riconciliazione-tenant')).toHaveCount(0)
    expect(server.chiamate).toHaveLength(0)
  })
})
