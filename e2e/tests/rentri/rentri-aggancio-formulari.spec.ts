import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl } from '../../utils/env'
import {
  FIR_PREPARATI,
  FORMULARI_DA_AGGANCIARE,
  numeroFirPreparato,
  getConRetry,
} from '../../utils/rentri-dati'
import { RentriFormulariPage } from '../../pages/rentri-formulari.page'
import { FirDetailPage } from '../../pages/fir-detail.page'
import { apriDropdown } from '../../utils/attese'

/**
 * Ricerca e aggancio dei formulari RENTRI (R2 Task 9 — verifica end-to-end
 * della fase R2). Scheletro nella stessa convenzione di
 * tests/fir/fir-rentri-status.spec.ts: `test.skip()` condizionale sulle
 * credenziali (E2E_OPERATOR_USER/PASS), MAI un test vuoto che passa
 * silenziosamente. I corpi interrogano l'API con lo stesso token della
 * sessione loggata per trovare lo stato che serve (nessun dato inventato),
 * e fanno `test.skip()` a runtime quando l'ambiente non offre un modo di
 * prepararlo (nessuna fixture nota in anticipo per un formulario RENTRI
 * reale creato da un produttore terzo).
 *
 * In QUESTO ambiente E2E_OPERATOR_USER/PASS non sono impostate (v.
 * e2e/README.md, "Cosa manca"): ogni scenario qui sotto va quindi in skip
 * al primo `test.skip(!hasRoleCredentials('operator'), ...)`. È l'esito
 * atteso e corretto di questa esecuzione, non un difetto da aggirare.
 */

interface FIRSummary {
  id: string
  numeroProgressivo?: string | null
  rentriNumeroFir?: string | null
}

async function getAccessToken(page: import('@playwright/test').Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!token) {
    throw new Error(
      'accessToken assente in localStorage dopo il login: verificare AuthService.setSession() ' +
        '(chiave "accessToken") o se il flusso di login è cambiato.'
    )
  }
  return token
}

async function listFirs(page: import('@playwright/test').Page, limit = 50): Promise<FIRSummary[]> {
  const token = await getAccessToken(page)
  const response = await getConRetry(page, `${getApiUrl()}/fir?limit=${limit}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(response.ok(), `GET /fir ha risposto ${response.status()}`).toBeTruthy()
  const body = await response.json()
  return (body.items ?? []) as FIRSummary[]
}

test.describe('RENTRI — ricerca e aggancio dei formulari', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))

  test('la ricerca dei formulari popola la tabella con le righe attese', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const rentriPage = new RentriFormulariPage(page)
    await rentriPage.goto()
    await rentriPage.expectLoaded()

    // La ricerca parte da ngOnInit se il ruolo è autorizzato: attendere che
    // esca dallo stato di caricamento prima di ispezionare il risultato.
    await expect(rentriPage.loading).toBeHidden({ timeout: 15_000 })

    const nessunRisultato = await rentriPage.emptyState.isVisible()
    test.skip(
      nessunRisultato,
      'Nessun formulario RENTRI trovato per il codice fiscale del tenant di test: ' +
        "serve un formulario reale creato da una controparte terza (produttore) sulla fake/l'ente, " +
        'nessuna fixture nota in anticipo per prepararlo in questo ambiente.'
    )

    await expect(rentriPage.table).toBeVisible()
    const primaRiga = rentriPage.table.locator('tr[data-testid^="rentri-formulari-row-"]').first()
    await expect(primaRiga).toBeVisible()
  })

  test('agganciare un formulario come NUOVO lo fa comparire nella lista FIR e ne aggiorna lo stato riga', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const rentriPage = new RentriFormulariPage(page)
    await rentriPage.goto()
    await rentriPage.expectLoaded()
    await expect(rentriPage.loading).toBeHidden({ timeout: 15_000 })

    // Il formulario di terzi preparato per questo scenario (`prepara-rentri.ts`): le tre controparti sono in
    // anagrafica, quindi il FIR si crea e si salva. Nessun'altra spec lo consuma.
    const numeroFir = FORMULARI_DA_AGGANCIARE.nuovo
    await expect(rentriPage.agganciaButton(numeroFir).locator('button')).toBeEnabled({
      timeout: 15_000,
    })

    await rentriPage.apriDialogAggancio(numeroFir)
    // Il data-testid sta sull'host `p-radiobutton`: si clicca il riquadro, non l'host.
    await rentriPage.confirmDialogModalitaNuovo.locator('.p-radiobutton-box').click()
    await rentriPage.confirmDialogConfirmButton.click()

    await expect(rentriPage.confirmDialog).toBeHidden()
    await expect(rentriPage.statusBadge(numeroFir)).toHaveText(/già nel gestionale/i)

    // Verifica indipendente via API (stesso token sessione): il FIR agganciato
    // deve comparire nella lista FIR con il numero_fir appena collegato.
    const firs = await listFirs(page, 100)
    const agganciato = firs.find(f => f.rentriNumeroFir === numeroFir)
    expect(
      agganciato,
      `Nessun FIR nella lista con rentriNumeroFir=${numeroFir} dopo l'aggancio come NUOVO`
    ).toBeTruthy()
  })

  test('agganciare come NUOVO un formulario con una controparte assente dall’anagrafica dice quale ruolo manca, senza dati personali', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const rentriPage = new RentriFormulariPage(page)
    await rentriPage.goto()
    await rentriPage.expectLoaded()
    await expect(rentriPage.loading).toBeHidden({ timeout: 15_000 })

    // Il destinatario di questo formulario di terzi NON e' in anagrafica: l'aggancio e' rifiutato prima di
    // scrivere qualunque cosa (422), col ruolo mancante. Chiamata diretta all'API: il pulsante e' attivo e il
    // rifiuto e' del backend.
    const numeroFir = FORMULARI_DA_AGGANCIARE.controparteAssente
    await expect(rentriPage.agganciaButton(numeroFir).locator('button')).toBeEnabled({
      timeout: 15_000,
    })

    const token = await getAccessToken(page)
    const risposta = await page.request.post(
      `${getApiUrl()}/rentri/formulari/${numeroFir}/aggancia`,
      { headers: { Authorization: `Bearer ${token}` }, data: { modalita: 'NUOVO' } }
    )
    expect(risposta.status()).toBe(422)
    const testo = await risposta.text()
    const corpo = JSON.parse(testo) as { message?: string; error?: string }
    expect(`${corpo.error ?? ''} ${corpo.message ?? ''}`).toMatch(
      /CONTROPARTE_NON_TROVATA|destinatario/i
    )
    expect(corpo.message ?? '').toMatch(/destinatario/i)
    // Nessun codice fiscale o partita IVA (11 cifre) ne' nel messaggio ne' altrove nel corpo.
    expect(testo).not.toMatch(/\d{11}/)

    // Il formulario resta da agganciare: nessun FIR creato a meta'.
    const firs = await listFirs(page, 100)
    expect(firs.find(f => f.rentriNumeroFir === numeroFir)).toBeUndefined()
  })

  test('agganciare a un FIR locale esistente aggiorna il numero_fir nel dettaglio di quel FIR', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const rentriPage = new RentriFormulariPage(page)
    await rentriPage.goto()
    await rentriPage.expectLoaded()
    await expect(rentriPage.loading).toBeHidden({ timeout: 15_000 })

    const nessunRisultato = await rentriPage.emptyState.isVisible()
    test.skip(
      nessunRisultato,
      'Nessun formulario RENTRI da agganciare nel tenant di test: nessuna fixture nota in anticipo.'
    )

    // Formulario di terzi dedicato a questo scenario; la bozza libera la prepara `prepara-rentri.ts`.
    const numeroFir = FORMULARI_DA_AGGANCIARE.esistente
    await expect(rentriPage.agganciaButton(numeroFir).locator('button')).toBeEnabled({
      timeout: 15_000,
    })

    await rentriPage.apriDialogAggancio(numeroFir)
    await rentriPage.confirmDialogModalitaEsistente.locator('.p-radiobutton-box').click()

    const nessunFirLibero = await rentriPage.page
      .getByText(/non ci sono fir locali ancora liberi/i)
      .isVisible()
      .catch(() => false)
    test.skip(
      nessunFirLibero,
      'Nessun FIR locale libero (senza numero RENTRI) a cui collegare il formulario trovato: ' +
        'serve una bozza esistente nel tenant di test, non presente in questo giro.'
    )

    await apriDropdown(rentriPage.confirmDialogFirLocaleSelect)
    const opzione = page.locator('.p-dropdown-item').first()
    await expect(opzione).toBeVisible()
    const labelFirLocale = (await opzione.innerText()).trim()
    await opzione.click()

    await rentriPage.confirmDialogConfirmButton.click()
    await expect(rentriPage.confirmDialog).toBeHidden()

    // Il FIR selezionato è identificato dalla label (numeroProgressivo/id —
    // v. RentriFormulariComponent.onModalitaEsistenteScelta), usata qui per
    // ritrovarlo via API e navigare al dettaglio.
    const idFirLocale = labelFirLocale.split(' — ')[0].trim()
    const firs = await listFirs(page)
    const firTarget = firs.find(f => f.numeroProgressivo === idFirLocale || f.id === idFirLocale)
    expect(firTarget, `Nessun FIR trovato con identificativo "${idFirLocale}"`).toBeTruthy()

    // Il numero e' sul FIR (lo dice l'API)...
    const aggiornati = await listFirs(page, 100)
    expect(aggiornati.find(f => f.id === firTarget!.id)?.rentriNumeroFir).toBe(numeroFir)

    // ...e il dettaglio dice che il FIR e' legato a RENTRI. NOTA (seguito, non un difetto di questa spec): la sezione
    // «Stato verso RENTRI», dove sta «Numero FIR ufficiale», non si mostra per un FIR in BOZZA
    // (`FirDetailComponent.mostraStatoRentri`), quindi un FIR appena agganciato a una bozza non mostra il numero
    // finche' non esce dalla bozza.
    const detail = new FirDetailPage(page)
    await detail.goto(firTarget!.id)
    await detail.expectLoaded()
    await expect(page.getByText(/legato a un formulario RENTRI/i)).toBeVisible()
  })

  test('rilasciare il legame lascia il FIR locale ma senza più il numero_fir RENTRI', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const firs = await listFirs(page)
    // Il FIR preparato per questo scenario: il rilascio lo consuma, nessun'altra spec lo usa.
    const firAgganciato = firs.find(
      f => f.rentriNumeroFir === numeroFirPreparato(FIR_PREPARATI.rilascioLegame)
    )
    test.skip(
      !firAgganciato,
      'Nessun FIR con un legame RENTRI rilasciabile (aggancio manuale/da terzi) nel tenant di test.'
    )

    const detail = new FirDetailPage(page)
    await detail.goto(firAgganciato!.id)
    await detail.expectLoaded()

    const bottoneVisibile = await detail.rentriRilasciaLegame.isVisible().catch(() => false)
    test.skip(
      !bottoneVisibile,
      "Il pulsante di rilascio non è mostrato per questo FIR (probabilmente l'origine del legame è " +
        'TRASMESSO_DA_NOI, non rilasciabile — v. FirDetailComponent.canRilasciareLegameRentri): ' +
        'nessun FIR con origine rilasciabile disponibile in questo giro.'
    )

    await detail.rentriRilasciaLegame.click()
    await expect(detail.rentriRilasciaLegameConfirmDialog).toBeVisible()
    await detail.rentriRilasciaLegameConfirmDialog
      .getByRole('button', { name: /rilascia/i })
      .click()

    await expect(page.getByText(/legame.{0,10}rilasciat/i)).toBeVisible({ timeout: 10_000 })

    // Il FIR locale resta raggiungibile (stessa pagina), ma senza più il
    // numero_fir RENTRI mostrato.
    await detail.goto(firAgganciato!.id)
    await detail.expectLoaded()
    // Il campo resta nella pagina con «Non ancora assegnato»: non deve piu' mostrare il numero rilasciato.
    await expect(detail.rentriNumeroUfficiale).not.toContainText(firAgganciato!.rentriNumeroFir!)
  })

  test('un secondo tentativo di aggancio sullo stesso formulario mostra un messaggio leggibile, non un codice HTTP grezzo', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')

    const rentriPage = new RentriFormulariPage(page)
    await rentriPage.goto()
    await rentriPage.expectLoaded()
    await expect(rentriPage.loading).toBeHidden({ timeout: 15_000 })

    const nessunRisultato = await rentriPage.emptyState.isVisible()
    test.skip(
      nessunRisultato,
      'Nessun formulario RENTRI nel tenant di test: nessuna fixture nota in anticipo per ' +
        'prepararne uno già agganciato con cui provocare il conflitto.'
    )

    // Un formulario "Già nel gestionale" ha il bottone Aggancia disabilitato
    // in UI (v. componente): il conflitto va quindi provocato chiamando
    // direttamente l'API con lo stesso token della sessione, aggirando solo
    // il guard client-side — non un dato inventato, un numero_fir REALE già
    // agganciato secondo la ricerca appena fatta.
    // Il data-testid sta sull'host `p-button`: il pulsante nativo disabilitato e' un suo figlio.
    const righeAgganciate = rentriPage.table
      .locator('[data-testid^="rentri-formulari-aggancia-"]')
      .filter({ has: page.locator('button[disabled]') })
    const numeroRighe = await righeAgganciate.count()
    test.skip(
      numeroRighe === 0,
      'Nessun formulario già agganciato nel tenant di test da riprovare ad agganciare.'
    )
    const testId = await righeAgganciate.first().getAttribute('data-testid')
    const numeroFir = testId!.replace('rentri-formulari-aggancia-', '')

    const token = await getAccessToken(page)
    const risposta = await page.request.post(
      `${getApiUrl()}/rentri/formulari/${numeroFir}/aggancia`,
      {
        headers: { Authorization: `Bearer ${token}` },
        data: { modalita: 'NUOVO' },
      }
    )

    expect(risposta.status(), 'Atteso un conflitto di dominio (409/400), non un 200').not.toBe(200)
    const corpo = await risposta.json().catch(() => ({}))
    const messaggio = (corpo?.message ?? '').toString()

    expect(messaggio.length).toBeGreaterThan(15)
    expect(messaggio).toMatch(/gi.{0,3}(collegat|agganciat)/i)
    expect(messaggio).not.toMatch(/^[A-Z0-9_]+$/)
  })
})
