import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import { getConRetry } from '../../utils/rentri-dati'
import { RentriTrasmissioniPage } from '../../pages/rentri-trasmissioni.page'

/**
 * FIR RENTRI in viaggio, P12 — trasmissione dei dati dei FIR con rifiuti pericolosi dalla pagina «Trasmissioni
 * pericolosi», contro la fake RENTRI. La trasmissione e' SEMPRE un gesto dell'utente: la pagina elenca i FIR da
 * trasmettere, l'utente conferma, i dati si estraggono dall'ultimo xFIR e si inviano; ritrasmettere annulla e
 * sostituisce la precedente; l'annullamento chiede conferma perche' non e' reversibile.
 *
 * Premessa: almeno un FIR con rifiuto pericoloso, legato a RENTRI e accettato presso l'ente per cui l'azienda
 * dell'utente di test e' uno dei soggetti. La ricerca avviene via API (`GET rentri/trasmissioni/da-trasmettere`) e lo
 * scenario va in `skip` a runtime se non ce n'e' uno: mai un dato inventato. Va in `skip` anche senza
 * E2E_OPERATOR_USER/PASS. Scritture reali sull'ente: mai contro produzione.
 *
 * NB: questa spec non gira nel job e2e della CI (l'intera cartella `tests/rentri` e' esclusa perche' la fake non e'
 * avviata li'); la copertura del percorso in CI la da l'oracolo `rentri-p12-trasmissioni.oracolo.spec.ts`.
 */

interface FirDaTrasmettere {
  firId: string
  numeroFir: string
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function primoDaTrasmettere(
  page: import('@playwright/test').Page
): Promise<FirDaTrasmettere | null> {
  const r = await getConRetry(page, `${getApiUrl()}/rentri/trasmissioni/da-trasmettere`, {
    headers: { Authorization: `Bearer ${await token(page)}` },
  })
  expect(r.ok(), `GET trasmissioni/da-trasmettere ha risposto ${r.status()}`).toBeTruthy()
  const corpo = (await r.json()) as { fir: FirDaTrasmettere[] }
  return corpo.fir[0] ?? null
}

test.describe('RENTRI — trasmissione dei dati dei FIR pericolosi', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'La trasmissione e l’annullamento scrivono sull’ente: mai contro produzione.'
  )

  test('la nota dice che parte solo a richiesta e che il termine e indicativo', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const pagina = new RentriTrasmissioniPage(page)
    await pagina.goto()
    await expect(pagina.nota).toContainText('solo quando la chiedi tu')
    await expect(pagina.registro).toBeVisible()
  })

  test('«Trasmetti i dati» (con conferma), «Ritrasmetti» sostituisce, «Annulla» chiede conferma', async ({
    page,
    context,
  }) => {
    // L'annullamento presso l'ente non e' reversibile e lo fa solo un amministratore (pulsante e backend): tutto lo
    // scenario gira con quel ruolo.
    test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
    await loginAndSaveState(page, context, 'admin')
    const fir = await primoDaTrasmettere(page)
    test.skip(!fir, 'Nessun FIR pericoloso accettato in attesa di trasmissione per questa azienda.')

    const pagina = new RentriTrasmissioniPage(page)
    await pagina.goto()
    await expect(pagina.rigaDaTrasmettere(fir!.numeroFir)).toBeVisible()

    // Nessuna trasmissione parte da sola: il dialog chiede la conferma.
    await pagina.pulsanteTrasmetti(fir!.numeroFir).click()
    await expect(pagina.dialogTrasmetti).toBeVisible()
    await pagina.confermaTrasmetti.click()

    // O i dati partono (il FIR esce dall'elenco da trasmettere e compare una riga «Trasmessa»), o l'ente li rifiuta
    // con un messaggio.
    await expect(
      pagina
        .righeRegistro(fir!.numeroFir)
        .first()
        .or(page.getByText(/non accetta|non riuscita/i))
    ).toBeVisible({ timeout: 30_000 })
    if ((await pagina.righeRegistro(fir!.numeroFir).count()) === 0) return
    await expect(pagina.rigaDaTrasmettere(fir!.numeroFir)).toBeHidden()
    const trasmessa = pagina.righeRegistro(fir!.numeroFir).first()
    await expect(trasmessa).toContainText('Trasmessa')

    // Ritrasmettere: avviso di sostituzione, poi la precedente risulta annullata e ce n'e' una nuova in vigore.
    await pagina.pulsanteRitrasmetti(trasmessa).click()
    await expect(pagina.avvisoSostituzione).toBeVisible()
    await pagina.confermaTrasmetti.click()
    await expect(pagina.righeRegistro(fir!.numeroFir)).toHaveCount(2, { timeout: 30_000 })
    await expect(pagina.righeRegistro(fir!.numeroFir).filter({ hasText: 'Annullata' })).toHaveCount(
      1
    )

    // Annullare: la conferma avverte che non si disfa; senza confermare non cambia nulla.
    const inVigore = pagina.righeRegistro(fir!.numeroFir).filter({ hasText: 'Trasmessa' })
    await pagina.pulsanteAnnulla(inVigore).click()
    await expect(pagina.dialogAnnulla).toContainText('non si può disfare')
    await pagina.confermaAnnulla.click()
    await expect(pagina.righeRegistro(fir!.numeroFir).filter({ hasText: 'Annullata' })).toHaveCount(
      2,
      { timeout: 30_000 }
    )
    // Annullata: torna fra i FIR da trasmettere.
    await expect(pagina.rigaDaTrasmettere(fir!.numeroFir)).toBeVisible()
  })
})
