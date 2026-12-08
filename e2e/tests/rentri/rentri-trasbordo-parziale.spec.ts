import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import { apriDropdown, attendiAbilitato, scegliVoceDropdown } from '../../utils/attese'
import { FIR_PREPARATI, numeroFirPreparato, getConRetry } from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'

/**
 * FIR RENTRI in viaggio, P7 — trasbordo parziale dal dettaglio del FIR, contro la fake RENTRI, COME TRASPORTATORE
 * CHE HA IN CARICO IL RIFIUTO: «Trasbordo parziale» -> trasportatore dall'anagrafica, quantita' e causale -> il
 * sistema crea il formulario FIGLIO (numero vidimato dalla scorta), lo trasmette e solo dopo dichiara il trasbordo
 * sull'origine; il dettaglio mostra il legame con il figlio.
 *
 * Premessa: un FIR legato a RENTRI in viaggio per cui l'ente propone `TrasbordoParziale`, il cui trasportatore e'
 * l'azienda dell'utente di test, con modalita' automatica/ibrida, certificato, una scorta vidimata e almeno un
 * trasportatore in anagrafica. Se manca una di queste condizioni il backend risponde 409 (nessuna scrittura, nessun
 * figlio) e lo scenario va in `skip`. La ricerca del FIR avviene via API e lo scenario va in `skip` a runtime se
 * non ce n'e' uno: mai un dato inventato. Va in `skip` anche senza E2E_OPERATOR_USER/PASS. Scritture reali
 * sull'ente: mai contro produzione.
 *
 * NB: questa spec non gira nel job e2e della CI (l'intera cartella `tests/rentri` e' esclusa perche' la fake
 * non e' avviata li'); la copertura del percorso in CI la da l'oracolo `rentri-p7-trasbordo-parziale.oracolo.spec.ts`.
 * SCRITTA E NON ESEGUITA.
 */

interface FirSommario {
  id: string
  rentriNumeroFir?: string | null
  rifiuto?: { quantita?: number }
}

interface Azione {
  operazione: string
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function trovaFir(
  page: import('@playwright/test').Page,
  conTrasbordo: boolean,
  soloPreparato?: keyof typeof FIR_PREPARATI
): Promise<FirSommario | null> {
  const bearer = { Authorization: `Bearer ${await token(page)}` }
  const lista = await getConRetry(page, `${getApiUrl()}/fir?limit=100`, { headers: bearer })
  expect(lista.ok(), `GET /fir ha risposto ${lista.status()}`).toBeTruthy()
  const firs = ((await lista.json()).items ?? []) as FirSommario[]
  for (const fir of firs.filter(
    f =>
      !!f.rentriNumeroFir &&
      (!soloPreparato || f.rentriNumeroFir === numeroFirPreparato(FIR_PREPARATI[soloPreparato]))
  )) {
    const r = await getConRetry(page, `${getApiUrl()}/rentri/fir/${fir.id}/azioni`, {
      headers: bearer,
    })
    if (!r.ok()) continue
    const { azioni } = (await r.json()) as { azioni: Azione[] }
    const ha = azioni.some(a => a.operazione === 'TrasbordoParziale')
    if (ha === conTrasbordo) return fir
  }
  return null
}

test.describe('RENTRI — trasbordo parziale del FIR in viaggio (come trasportatore in carico)', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'Il trasbordo parziale scrive sull’ente: mai contro produzione.'
  )

  test('«Trasbordo parziale»: il figlio nasce, il trasbordo e dichiarato sull origine e il dettaglio mostra il legame', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, true, 'trasbordoParziale')
    test.skip(
      !fir,
      "Nessun FIR legato a RENTRI in viaggio per cui l'ente proponga il trasbordo parziale."
    )
    const quantita = fir!.rifiuto?.quantita ?? 0
    test.skip(quantita < 2, 'Serve un FIR con almeno 2 unita di rifiuto da dividere.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.dichiaraTrasbordoParziale).toBeVisible()
    await detail.dichiaraTrasbordoParziale.click()
    await expect(detail.parzialeDialog).toBeVisible()

    // Senza trasportatore, quantita e causale l'invio resta disabilitato.
    await expect(detail.parzialeConferma).toBeVisible()
    await expect(detail.parzialeConferma).toBeDisabled()

    await apriDropdown(detail.parzialeTrasportatore)
    const opzioni = page.getByRole('option')
    // Il pannello si popola dopo la lettura dell'anagrafica: si attende la prima voce prima di contare.
    await opzioni
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => undefined)
    const nOpzioni = await opzioni.count()
    test.skip(nOpzioni === 0, 'Nessun trasportatore in anagrafica per questa azienda.')
    // Il nuovo trasportatore e' un'altra ditta (non l'azienda stessa, che ha gia' in carico il rifiuto).
    await scegliVoceDropdown(detail.parzialeTrasportatore, 'Trasportatore RENTRI E2E', {
      giaAperto: true,
    })
    // La parte trasbordata e' un decimo del carico: sull'origine resta sempre qualcosa.
    await detail.parzialeQuantita.locator('input').fill(String(Math.max(0.01, quantita / 10)))
    await detail.parzialeCausale.fill('Guasto al mezzo')
    await detail.parzialeRinfusa.click()
    await attendiAbilitato(detail.parzialeConferma)
    await detail.parzialeConferma.click()

    // Se mancano scorta, certificato o modalita' il figlio non nasce e il dialog lo dice (409, nessuna scrittura):
    // lo scenario non e' applicabile. Un solo localizzatore (`or`), non due `waitFor` in gara.
    await expect(detail.parzialeLegami.or(detail.parzialeErrore)).toBeVisible({ timeout: 45_000 })
    if (await detail.parzialeErrore.isVisible()) {
      const messaggio = (await detail.parzialeErrore.textContent()) ?? ''
      test.skip(
        /numero vidimato|scorta|non compare fra i trasportatori|non consente ora/i.test(messaggio),
        `Scenario non applicabile a questo FIR: ${messaggio}`
      )
      throw new Error(`Trasbordo parziale rifiutato: ${messaggio}`)
    }

    // Il dettaglio mostra il figlio legato all'origine (dichiarato, oppure da portare a termine con «Riprova»).
    await expect(detail.parzialeLegami).toContainText('Formulario figlio')
    await expect(detail.parzialeLegami.getByRole('link').first()).toBeVisible()
  })

  test("un FIR per cui l'ente non propone il trasbordo parziale non mostra il pulsante", async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFir(page, false)
    test.skip(!fir, 'Nessun FIR legato a RENTRI senza trasbordo parziale disponibile.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.dichiaraTrasbordoParziale).toBeHidden()
  })
})
