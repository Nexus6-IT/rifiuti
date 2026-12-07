import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import { getConRetry } from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'

/**
 * FIR RENTRI in viaggio, P9 — xFIR dal dettaglio del FIR, contro la fake RENTRI: «Scarica xFIR» (il file ZIP arriva
 * dentro WasteFlow, senza redirect al portale) -> la versione compare nell'elenco «xFIR archiviato» -> «Scarica»
 * sulla riga riscarica dall'archivio locale -> «Valida xFIR» -> l'elenco mostra l'esito dell'ente.
 *
 * Premessa: almeno un FIR legato a RENTRI, per cui la fake ha un xFIR (qualunque stato). La ricerca avviene via API
 * e lo scenario va in `skip` a runtime se non ce n'e' uno: mai un dato inventato. Va in `skip` anche senza
 * E2E_OPERATOR_USER/PASS. La validazione scrive l'esito sul database locale e chiama l'ente: mai contro produzione.
 *
 * NB: come le altre spec di `tests/rentri`, non gira nel job e2e della CI (la fake non e' avviata li'); la copertura
 * del percorso in CI la da l'oracolo `rentri-p9-xfir.oracolo.spec.ts`.
 */

interface FirSommario {
  id: string
  rentriNumeroFir?: string | null
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function trovaFirLegato(page: import('@playwright/test').Page): Promise<FirSommario | null> {
  const bearer = { Authorization: `Bearer ${await token(page)}` }
  const lista = await getConRetry(page, `${getApiUrl()}/fir?limit=100`, { headers: bearer })
  expect(lista.ok(), `GET /fir ha risposto ${lista.status()}`).toBeTruthy()
  const firs = ((await lista.json()).items ?? []) as FirSommario[]
  // L'xFIR esiste solo se la fake lo conosce: lo scenario va in skip se il download non produce un file.
  return firs.find(f => !!f.rentriNumeroFir) ?? null
}

test.describe('RENTRI — xFIR del formulario (FIR in viaggio)', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'La validazione chiama l’ente e scrive: mai contro produzione.'
  )

  test('«Scarica xFIR» scarica lo ZIP, lo archivia, lo riscarica dall archivio e «Valida xFIR» mostra l esito', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFirLegato(page)
    test.skip(!fir, 'Nessun FIR legato a RENTRI disponibile.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.scaricaXfir).toBeVisible()
    await expect(detail.validaXfir).toBeVisible()

    // Scarica xFIR: il file arriva dal backend (tramite), nome xFIR-*.zip.
    const download = page.waitForEvent('download', { timeout: 30_000 })
    await detail.scaricaXfir.click()
    const file = await download.catch(() => null)
    test.skip(!file, 'La fake non ha un xFIR per questo FIR (l’ente risponde 404/409).')
    expect(file!.suggestedFilename()).toMatch(/\.zip$/i)

    // La versione compare nell'elenco (su un FIR gia validato in un'esecuzione precedente puo avere gia un esito:
    // il test non dipende dallo stato di validazione di partenza).
    await expect(detail.xfirArchiviato).toBeVisible()

    // «Scarica» sulla riga: dall'archivio locale, senza richiesta all'ente.
    const richiesteEnte: string[] = []
    page.on('request', r => {
      if (/\/rentri\/fir\/[^/]+\/xfir$/.test(new URL(r.url()).pathname)) richiesteEnte.push(r.url())
    })
    const secondo = page.waitForEvent('download', { timeout: 15_000 })
    await detail.xfirArchiviato
      .getByRole('button', { name: /Scarica/ })
      .first()
      .click()
    expect((await secondo).suggestedFilename()).toMatch(/\.zip$/i)
    expect(richiesteEnte).toEqual([])

    // Valida xFIR: l'esito dell'ente resta sulla versione.
    await detail.validaXfir.click()
    // Solo l'esito (`<strong>`) combacia: «non ancora validato» e uno `<span>` e non deve bastare.
    await expect(detail.xfirArchiviato.locator('li').first().locator('strong').first()).toHaveText(
      /^(validato|rifiutato) dall/,
      { timeout: 60_000 }
    )
  })
})
