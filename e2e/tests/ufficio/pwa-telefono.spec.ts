import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, devices, type Page, type Route } from '@playwright/test'

/**
 * E2E - Campo P8: il frontend d'ufficio usabile dall'amministratore sul telefono.
 *
 * L'API e' simulata con `page.route` (come `app-campo-telefono.spec.ts`): si prova la SPA, non il
 * backend. Viewport 390 px (iPhone 14 / Pixel 7 portrait): cruscotto e pagine principali senza
 * scroll orizzontale, voci critiche leggibili, manifest e service worker serviti dal container.
 * Il worker d'ufficio ha una prova a parte, eseguita con un `self` finto (nessun browser).
 */
const { userAgent, isMobile, hasTouch, deviceScaleFactor } = devices['Pixel 7']
test.use({
  viewport: { width: 390, height: 844 },
  userAgent,
  isMobile,
  hasTouch,
  deviceScaleFactor,
  serviceWorkers: 'block',
})

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const TOKEN = `${b64({ alg: 'none' })}.${b64({
  id: 'u1',
  sub: 'u1',
  email: 'admin@example.test',
  role: 'ADMIN',
  exp: Math.floor(Date.now() / 1000) + 3600,
})}.x`

const DASHBOARD = {
  overview: {
    totalFIRs: 20,
    totalWasteKg: 31000,
    completedFIRs: 15,
    pendingFIRs: 5,
    overdueFIRs: 1,
  },
  status: {
    breakdown: {
      DRAFT: 3,
      AWAITING_PRODUCER: 1,
      AWAITING_CARRIER: 6,
      AWAITING_RECEIVER: 9,
      COMPLETED: 20,
      SYNCED_TO_RENTRI: 1,
      CANCELLED: 1,
    },
    chart: [],
  },
  waste: {
    totalKg: 31000,
    byCERCode: [
      { cerCode: '17 04 05', count: 6, totalQuantity: 12400 },
      { cerCode: '15 01 06', count: 4, totalQuantity: 6200 },
      { cerCode: '08 01 11*', count: 2, totalQuantity: 3100 },
    ],
    byDestination: {
      recovery: { count: 14, quantity: 24800 },
      awaiting: { count: 0, quantity: 0 },
      disposal: { count: 6, quantity: 6200 },
      unclassified: { count: 0, quantity: 0 },
      senzaPeso: { formulari: 0, unita: [] },
      recyclingRate: 0.8,
    },
    recyclingRate: 0.8,
  },
  rentri: { syncRate: 0.75, totalCompleted: 20, synced: 15, pending: 5 },
  signatures: { completionRate: 0.9, total: 20, completed: 18, averageTimeHours: 12.5 },
  compliance: {
    score: 0.82,
    level: 'GOOD',
    factors: { signatureCompletionRate: 0.9, rentriSyncRate: 0.75, overdueRate: 0.04 },
  },
  trends: {
    monthOverMonth: { current: 7, previous: 7, percentage: 0 },
    prediction: { nextMonth: 45 },
  },
  top: {
    producers: [
      { partitaIva: '01234567890', nome: 'Acciaierie Valdelsa S.p.A.', count: 12 },
      { partitaIva: '09876543210', nome: null, count: 3 },
    ],
    carriers: [{ partitaIva: '11111111111', nome: 'Trasporti Arno S.r.l.', count: 8 }],
  },
  generatedAt: '2026-11-05T00:00:00Z',
}

const ATTENZIONE = {
  voci: [
    {
      chiave: 'certificato-rentri',
      gravita: 'critico',
      titolo: 'Certificato RENTRI in scadenza',
      dettaglio: 'scade fra 3 giorni',
      azione: { etichetta: 'Rinnova', rotta: '/rentri/certificato' },
    },
    {
      chiave: 'autorizzazione',
      gravita: 'avviso',
      titolo: 'Autorizzazione impianto Acciaierie Valdelsa S.p.A. in scadenza',
      dettaglio: 'scade fra 20 giorni',
      azione: { etichetta: 'Apri', rotta: '/destinatari' },
    },
  ],
}

const MOCK: Array<[RegExp, unknown]> = [
  // Profilo: all'avvio l'app lo rilegge e SOVRASCRIVE l'utente ricavato dal token. Senza questa
  // voce arriverebbe la lista vuota di ripiego (nessun `role`) e la scheda «Avvisi sul telefono»,
  // riservata agli ADMIN, non comparirebbe.
  [/\/auth\/profile$/, { id: 'u1', email: 'admin@example.test', role: 'ADMIN' }],
  // Il ruolo che conta per azioni e schede riservate e' quello nell'azienda attiva.
  [/\/me\/company$/, { id: 't1', ragioneSociale: 'Ecologia di prova S.r.l.', ruolo: 'ADMIN' }],
  [/\/me\/features$/, { features: ['campo', 'fir', 'ritiri'] }],
  [/\/me\/tenants$/, []],
  [/\/notifications\/unread-count$/, { count: 0 }],
  [/\/notifications$/, []],
  [/\/dashboard\/attenzione$/, ATTENZIONE],
  [
    /\/dashboard\/andamento$/,
    {
      mesi: [
        { mese: '2026-09', conteggio: 4 },
        { mese: '2026-10', conteggio: 9 },
        { mese: '2026-11', conteggio: 7 },
      ],
    },
  ],
  [/\/dashboard$/, DASHBOARD],
  [/\/push\/configurazione$/, { disponibile: false, chiavePubblica: null }],
]

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function conSessioneAdmin(page: Page) {
  await page.addInitScript(t => {
    localStorage.setItem('accessToken', t)
    localStorage.setItem('refreshToken', t)
  }, TOKEN)
  await page.route('**/api/v1/**', route => {
    const percorso = new URL(route.request().url()).pathname
    const trovato = MOCK.find(([re]) => re.test(percorso))
    // Ogni altra lettura: lista vuota paginata (la prova non guarda i dati).
    return json(route, trovato ? trovato[1] : { data: [], items: [], total: 0 })
  })
}

/** Larghezza del documento oltre quella della finestra = scroll orizzontale. */
const eccedenza = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

test.describe('Campo P8: amministratore sul telefono (390 px)', () => {
  test('il cruscotto non scorre in orizzontale e mostra la voce critica per prima', async ({
    page,
  }) => {
    await conSessioneAdmin(page)
    await page.goto('/dashboard')
    await expect(page.getByText('Certificato RENTRI in scadenza')).toBeVisible()
    // Un dato mancante nella risposta finta lascia la pagina disegnata a meta'.
    await expect(page.getByText('Errore Applicazione')).toHaveCount(0)
    await expect(
      page.getByTestId('attenzione-voce-certificato-rentri').getByText('Urgente')
    ).toBeVisible()
    expect(await eccedenza(page)).toBeLessThanOrEqual(0)
    // L'azione della voce e' un bersaglio tappabile (almeno 40 px di altezza, linee guida touch).
    const azione = page.getByRole('link', { name: 'Rinnova' })
    await expect(azione).toBeVisible()
    const box = await azione.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(40)
  })

  for (const percorso of ['/fir', '/ritiri', '/esiti-campo', '/ricevute-campo', '/notifications']) {
    test(`${percorso}: nessuno scroll orizzontale`, async ({ page }) => {
      await conSessioneAdmin(page)
      await page.goto(percorso)
      await page.waitForLoadState('networkidle')
      await expect(page).toHaveURL(new RegExp(`${percorso}$`))
      expect(await eccedenza(page)).toBeLessThanOrEqual(0)
    })
  }

  test('la navigazione si apre dal menu a tre linee', async ({ page }) => {
    await conSessioneAdmin(page)
    await page.goto('/dashboard')
    await page.getByRole('button', { name: /menu/i }).first().click()
    await expect(page.getByRole('navigation', { name: 'Navigazione mobile' })).toBeVisible()
  })

  test('la scheda «Avvisi sul telefono» dichiara che gli avvisi non sono disponibili senza chiavi', async ({
    page,
  }) => {
    // Permesso gia' concesso: lo stato dipende solo dal server (senza chiavi VAPID = non disponibile).
    await page.addInitScript(() =>
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' })
    )
    await conSessioneAdmin(page)
    await page.goto('/notifications')
    await expect(page.getByTestId('avvisi-stato')).toContainText('non sono disponibili')
    await expect(page.getByTestId('avvisi-attiva')).toHaveCount(0)
  })
})

test.describe('Campo P8: PWA installabile', () => {
  test('la pagina collega il manifest; il manifest e le icone dichiarate si scaricano', async ({
    page,
    request,
  }) => {
    await conSessioneAdmin(page)
    await page.goto('/dashboard')
    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(href).toBe('manifest.webmanifest')

    const r = await request.get('/manifest.webmanifest')
    expect(r.status()).toBe(200)
    expect(r.headers()['content-type']).toContain('json')
    const m = await r.json()
    expect(m).toMatchObject({
      scope: '/',
      start_url: '/dashboard',
      display: 'standalone',
      lang: 'it',
    })
    // Distinta dall'app campo: un'altra radice, un altro nome.
    expect(m.scope).not.toContain('/campo')
    const dimensioni = m.icons.map((i: { sizes: string }) => i.sizes)
    expect(dimensioni).toEqual(expect.arrayContaining(['192x192', '512x512']))
    expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true)
    for (const icona of m.icons as Array<{ src: string }>) {
      expect((await request.get(icona.src)).status()).toBe(200)
    }
    expect((await request.get('/icone/apple-touch-180.png')).status()).toBe(200)
  })

  test('il service worker e servito come JavaScript e senza cache', async ({ request }) => {
    const r = await request.get('/sw-ufficio.js')
    expect(r.status()).toBe(200)
    expect(r.headers()['content-type']).toMatch(/javascript/)
    // `no-cache` lo da l'nginx del container; con `ng serve` non c'e' (la prova vale in CI).
    if (process.env.E2E_NGINX !== '0') {
      expect(r.headers()['cache-control'] ?? '').toContain('no-cache')
    }
  })
})

// --- Il worker, eseguito con un `self` finto -------------------------------------------------
type Listener = (event: unknown) => void
function caricaWorker() {
  const listener: Record<string, Listener> = {}
  const notifiche: Array<{ titolo: string; opzioni: Record<string, unknown> }> = []
  const aperte: string[] = []
  const messeAFuoco: string[] = []
  let finestre: Array<{ url: string; focus: () => Promise<void> }> = []
  const self = {
    location: { origin: 'https://app.example.test' },
    skipWaiting: () => undefined,
    registration: {
      showNotification: (titolo: string, opzioni: Record<string, unknown>) => {
        notifiche.push({ titolo, opzioni })
        return Promise.resolve()
      },
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(finestre),
      openWindow: (url: string) => {
        aperte.push(url)
        return Promise.resolve()
      },
    },
    addEventListener: (nome: string, fn: Listener) => (listener[nome] = fn),
  }
  const sorgente = readFileSync(
    join(__dirname, '../../../apps/frontend/src/pwa/sw-ufficio.js'),
    'utf8'
  )
  new Function('self', sorgente)(self)
  return {
    listener,
    notifiche,
    aperte,
    messeAFuoco,
    impostaFinestre: (f: typeof finestre) => (finestre = f),
  }
}
const evento = (extra: Record<string, unknown> = {}) => {
  const attese: Promise<unknown>[] = []
  return {
    ev: { waitUntil: (p: Promise<unknown>) => attese.push(p), ...extra },
    fine: () => Promise.all(attese),
  }
}

test.describe('Campo P8: sw-ufficio.js (push senza dati)', () => {
  test('un push mostra un testo generico, con o senza payload', async () => {
    const w = caricaWorker()
    for (const data of [undefined, { json: () => ({ cliente: 'Rossi SRL', fir: 'abc' }) }]) {
      const { ev, fine } = evento({ data })
      w.listener['push'](ev)
      await fine()
    }
    expect(w.notifiche).toHaveLength(2)
    for (const n of w.notifiche) {
      expect(n.titolo).toBe('WasteFlow')
      expect(JSON.stringify(n)).not.toMatch(/Rossi|abc/)
      expect(n.opzioni['tag']).toBe('ufficio')
    }
  })

  test("il tocco apre il cruscotto o riporta in primo piano la finestra d'ufficio (mai quella dell'app campo)", async () => {
    const w = caricaWorker()
    const chiusa = { close: () => undefined }
    w.impostaFinestre([
      {
        url: 'https://app.example.test/campo/ritiro/1',
        focus: async () => void w.messeAFuoco.push('campo'),
      },
    ])
    let e = evento({ notification: chiusa })
    w.listener['notificationclick'](e.ev)
    await e.fine()
    expect(w.messeAFuoco).toEqual([])
    expect(w.aperte).toEqual(['https://app.example.test/dashboard'])

    w.impostaFinestre([
      {
        url: 'https://app.example.test/fir',
        focus: async () => void w.messeAFuoco.push('ufficio'),
      },
    ])
    e = evento({ notification: chiusa })
    w.listener['notificationclick'](e.ev)
    await e.fine()
    expect(w.messeAFuoco).toEqual(['ufficio'])
    expect(w.aperte).toHaveLength(1)
  })
})
