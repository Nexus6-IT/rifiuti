import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import {
  assicuraDbLocale,
  clientDbLocale,
  creaAziendaDiTest,
  MOTIVO_DB_NON_LOCALE,
  saltaSeDbNonLocale,
  type AziendaDiTest,
} from '../../utils/azienda-di-test'
import { ok } from '../../utils/fatturazione-api'
import { FatturazionePage } from '../../pages/fatturazione.page'
import { ATTESA_SERVER } from '../../utils/attese'
import { partitaIvaCasualeValida } from '../../utils/partita-iva'
import { getApiUrl } from '../../utils/env'
import {
  idFatturaRicevutaFake,
  xmlFatturaRicevuta,
  type DatiFatturaRicevuta,
} from '../../utils/fattura-ricevuta-xml'

/**
 * E2E delle fatture ricevute (4.5p) col provider `fake` in-process. I dati si preparano via API
 * (azienda ENTERPRISE propria con la sua partita IVA, configurazione SDI `fake` con segreto noto),
 * le azioni sotto prova si fanno dalla UI: l'arrivo dal webhook firmato, il caricamento manuale,
 * il dettaglio con lo scarico dell'originale, il doppione fra i due canali, il rifiuto di una
 * fattura altrui e i permessi del VIEWER.
 *
 * L'arrivo dal webhook lo elabora il job delle fatture passive (ogni 30 secondi): l'attesa e` sulla
 * riga nel database (client del proprietario), senza richieste che pesino sul throttler per IP.
 *
 * Senza un database locale (`DATABASE_URL`) lo spec si salta, ma in CI fallisce. Le fatture restano (non c'e' una rotta
 * di cancellazione), riconoscibili dall'azienda col prefisso della run.
 */

const db = clientDbLocale()

const SEGRETO_WEBHOOK = 'segreto-webhook-e2e'

test.describe('Fatture ricevute (interfaccia, provider fake)', () => {
  test.skip(saltaSeDbNonLocale(db), MOTIVO_DB_NON_LOCALE)
  test.describe.configure({ mode: 'serial' })
  // Il job delle fatture passive gira ogni 30 secondi: margine per il runner lento.
  test.setTimeout(180_000)

  let owner: PrismaClient
  let azienda: AziendaDiTest
  let tokenWebhook = ''
  let fp: FatturazionePage
  let page: Page
  /** La fattura che arriva dal webhook, quella caricata a mano e quella intestata ad altri. */
  let dalProvider: DatiFatturaRicevuta
  let aMano: DatiFatturaRicevuta
  let altrui: DatiFatturaRicevuta

  test.beforeAll(async ({ browser }) => {
    assicuraDbLocale(db)
    owner = db
    azienda = await creaAziendaDiTest(owner, 'Fatture ricevute', 'ENTERPRISE')
    const { partitaIva } = await owner.tenant.findUniqueOrThrow({
      where: { id: azienda.tenantId },
      select: { partitaIva: true },
    })
    const fornitore = partitaIvaCasualeValida()
    const base = { cessionario: partitaIva as string, cedente: fornitore, tipo: 'TD01' }
    dalProvider = { ...base, numero: 'E2E-1', data: '2026-12-01' }
    aMano = { ...base, numero: 'E2E-2', data: '2026-12-02' }
    altrui = {
      ...base,
      cessionario: partitaIvaCasualeValida(),
      numero: 'E2E-3',
      data: '2026-12-03',
    }

    page = await (await browser.newContext()).newPage()
    fp = new FatturazionePage(page)
    const token = await fp.accedi(azienda, 'admin')
    const creata = await ok<{ webhookToken?: string }>('PUT', '/sdi/configurazione', token, {
      provider: 'fake',
      ambiente: 'PRODUZIONE',
      segretoWebhook: SEGRETO_WEBHOOK,
      versione: 0,
    })
    expect(creata.webhookToken, 'il token del webhook si vede alla creazione').toBeTruthy()
    tokenWebhook = creata.webhookToken!
  })

  test.afterAll(async () => {
    if (!db) return
    try {
      await page?.context().close()
    } finally {
      await db.$disconnect()
    }
  })

  async function vaiAllElenco(): Promise<void> {
    await page.goto('/sdi/fatture-ricevute')
    await expect(page.getByTestId('fr-lista')).toBeVisible({ timeout: ATTESA_SERVER })
  }

  /** Carica un XML dal dialog, attende l'esito atteso e chiude il dialog. */
  async function carica(d: DatiFatturaRicevuta, esito: string): Promise<void> {
    await fp.bottone('fr-carica').click()
    await page.getByTestId('fr-file').setInputFiles({
      name: nomeFile(d),
      mimeType: 'application/xml',
      buffer: xmlFatturaRicevuta(d),
    })
    await expect(page.getByTestId('fr-esito-0')).toContainText(esito, { timeout: ATTESA_SERVER })
    await fp.bottone('fr-chiudi').click()
    await expect(page.getByTestId('fr-file')).toBeHidden()
  }

  async function contaArchiviate(): Promise<number> {
    const [r] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM fatture_ricevute WHERE tenant_id = $1::uuid`,
      azienda.tenantId
    )
    return r.n
  }

  // Un nome per fattura: e' quello che lo scarico dell'originale deve restituire.
  const nomeFile = (d: DatiFatturaRicevuta): string => `IT${d.cedente}_${d.numero}.xml`

  test('arrivo dal webhook: la fattura compare in elenco con il canale provider', async () => {
    const corpo = Buffer.from(
      JSON.stringify({
        id: `evt-e2e-ric-${azienda.tenantId}`,
        fatturaRicevuta: {
          idProvider: idFatturaRicevutaFake(dalProvider),
          nomeFile: nomeFile(dalProvider),
        },
      })
    )
    const ts = Math.floor(Date.now() / 1000)
    const firma = createHmac('sha256', SEGRETO_WEBHOOK).update(`${ts}.`).update(corpo).digest('hex')
    const risposta = await fetch(`${getApiUrl()}/sdi/webhook/fake/${tokenWebhook}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sdi-signature': `t=${ts},v1=${firma}` },
      body: corpo,
    })
    expect(risposta.status).toBe(200)

    await expect
      .poll(contaArchiviate, {
        message: 'il job delle fatture passive archivia la fattura',
        timeout: 120_000,
      })
      .toBe(1)

    await vaiAllElenco()
    const riga = page.getByTestId('fr-riga-E2E-1')
    await expect(riga).toContainText(`Fornitore di prova ${dalProvider.cedente}`, {
      timeout: ATTESA_SERVER,
    })
    await expect(riga.getByTestId('fr-canale-provider')).toBeVisible()
    await expect(riga.getByTestId('fr-canale-caricamento')).toHaveCount(0)
  })

  test('caricamento manuale di un xml dalla UI, dettaglio leggibile e scarico', async () => {
    await vaiAllElenco()
    await carica(aMano, 'Archiviata (1 nuova)')

    const riga = page.getByTestId('fr-riga-E2E-2')
    await expect(riga).toBeVisible({ timeout: ATTESA_SERVER })
    await expect(riga.getByTestId('fr-canale-caricamento')).toBeVisible()
    await expect(riga.getByTestId('fr-canale-provider')).toHaveCount(0)

    await riga.getByRole('link', { name: 'E2E-2' }).click()
    await expect(page.getByTestId('fr-testata')).toContainText('E2E-2', { timeout: ATTESA_SERVER })
    const documento = page.frameLocator('iframe[title="Documento della fattura"]')
    await expect(documento.locator('body')).toContainText('numero E2E-2', {
      timeout: ATTESA_SERVER,
    })
    await expect(documento.locator('footer')).toContainText(
      'non sostituisce la conservazione a norma'
    )

    const [scaricato] = await Promise.all([
      page.waitForEvent('download', { timeout: ATTESA_SERVER }),
      fp.bottone('fr-originale').click(),
    ])
    expect(scaricato.suggestedFilename()).toBe(nomeFile(aMano))
    const contenuto = await readFile(await scaricato.path())
    expect(contenuto.equals(xmlFatturaRicevuta(aMano)), 'stesso contenuto, byte per byte').toBe(
      true
    )
  })

  test('doppione fra i due canali: nessuna riga in piu`', async () => {
    await vaiAllElenco()
    await expect(page.getByTestId('fr-riga-E2E-1')).toBeVisible({ timeout: ATTESA_SERVER })
    await carica(dalProvider, 'Già presente')

    const riga = page.getByTestId('fr-riga-E2E-1')
    await expect(riga.getByTestId('fr-canale-caricamento')).toBeVisible({ timeout: ATTESA_SERVER })
    await expect(riga.getByTestId('fr-canale-provider')).toBeVisible()
    await expect(riga).toHaveCount(1)
    await expect(page.locator('[data-testid^="fr-riga-"]')).toHaveCount(2)
  })

  test('fattura intestata ad altri: rifiutata con messaggio chiaro', async () => {
    await vaiAllElenco()
    await expect(page.getByTestId('fr-riga-E2E-1')).toBeVisible({ timeout: ATTESA_SERVER })
    await carica(
      altrui,
      `Rifiutata: La fattura è intestata a ${altrui.cessionario}, non a questa azienda`
    )
    // L'elenco a schermo potrebbe essere ancora quello di prima: fa fede il database, poi si rilegge.
    expect(await contaArchiviate()).toBe(2)
    await vaiAllElenco()
    await expect(page.getByTestId('fr-riga-E2E-2')).toBeVisible({ timeout: ATTESA_SERVER })
    await expect(page.locator('[data-testid^="fr-riga-"]')).toHaveCount(2)
    await expect(page.getByTestId('fr-riga-E2E-3')).toHaveCount(0)
  })

  test('VIEWER vede l`elenco ma non il caricamento', async ({ browser }) => {
    const ctx = await browser.newContext()
    try {
      const p = await ctx.newPage()
      await new FatturazionePage(p).accedi(azienda, 'viewer')
      await p.goto('/sdi/fatture-ricevute')
      await expect(p.getByTestId('fr-riga-E2E-1')).toBeVisible({ timeout: ATTESA_SERVER })
      await expect(p.getByTestId('fr-riga-E2E-2')).toBeVisible()
      await expect(p.getByTestId('fr-carica')).toHaveCount(0)
    } finally {
      await ctx.close()
    }
  })
})
