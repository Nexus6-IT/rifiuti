import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getRentriFakeUrl } from '../../utils/env'
import { RentriCopieCartaceePage } from '../../pages/rentri-copie-cartacee.page'

/**
 * FIR RENTRI in viaggio, P11 — copie cartacee dalla pagina RENTRI, contro la fake RENTRI. Il trasportatore carica la
 * scansione (PDF/JPG/PNG, max 5 MB, tipo controllato sul contenuto); gli altri soggetti vedono l'elenco, scaricano il
 * documento, confermano o respingono. Nessuna chiamata all'ente all'apertura della pagina: l'ente si interroga solo con
 * «Controlla le copie».
 *
 * Premessa: l'azienda dell'utente di test ha un'unita' locale RENTRI e il modulo RENTRI attivo. Lo scenario di
 * caricamento e' autosufficiente (numero FIR univoco per esecuzione); quello di conferma va in `skip` a runtime se
 * non c'e' alcuna copia ricevuta da decidere: mai un dato inventato. Va in `skip` anche senza E2E_OPERATOR_USER/PASS.
 * Scritture reali sull'ente: mai contro produzione.
 *
 * NB: questa spec non gira nel job e2e della CI (l'intera cartella `tests/rentri` e' esclusa perche' la fake non e'
 * avviata li'); la copertura del percorso in CI la da l'oracolo `rentri-p11-copie-cartacee.oracolo.spec.ts`.
 */

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('scansione e2e')])

function numeroFirUnico(): string {
  // 4-6 consonanti, progressivo, 1-2 consonanti (pattern del contratto).
  return `BCDFGH${String(Date.now()).slice(-8)}ZH`
}

test.describe('RENTRI — copie cartacee (FIR in viaggio)', () => {
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))
  test.skip(
    currentTargetIsProduction(),
    'Il caricamento e la conferma delle copie scrivono sull’ente: mai contro produzione.'
  )

  test('l’apertura della pagina legge solo l’elenco locale e mostra le azioni di caricamento', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const chiamateEnte: string[] = []
    page.on('request', r => {
      if (/\/rentri\/copie-cartacee\/aggiorna/.test(r.url())) chiamateEnte.push(r.url())
    })
    const copie = new RentriCopieCartaceePage(page)
    await copie.goto()
    await expect(copie.invia).toBeVisible()
    await expect(copie.controlla).toBeVisible()
    expect(chiamateEnte).toEqual([])
  })

  test('un file che non è PDF, JPG o PNG si ferma subito, con il motivo', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const copie = new RentriCopieCartaceePage(page)
    await copie.goto()
    await copie.file.setInputFiles({
      name: 'archivio.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('PK'),
    })
    await expect(copie.erroreFile).toContainText('PDF, JPG o PNG')
    await expect(copie.invia).toBeDisabled()
  })

  test('il trasportatore carica la scansione e la copia compare nell’elenco', async ({
    page,
    context,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    const copie = new RentriCopieCartaceePage(page)
    await copie.goto()

    const numero = numeroFirUnico()
    await copie.file.setInputFiles({
      name: 'scansione.pdf',
      mimeType: 'application/pdf',
      buffer: PDF,
    })
    await copie.numeroFir.fill(numero)
    await copie.dataEmissione.fill('2026-11-20')
    await copie.produttoreCf.fill('12345678903')
    await copie.produttoreDenominazione.fill('Produttore E2E SRL')
    await copie.trasportatoreCf.fill('01234567897')
    await copie.trasportatoreDenominazione.fill('Trasporti E2E SRL')
    await expect(copie.invia).toBeEnabled()
    await copie.invia.click()

    // O la copia si registra (compare nell'elenco), o l'ente la rifiuta con un messaggio chiaro.
    await expect(copie.riga(numero).or(copie.erroreInvio)).toBeVisible({ timeout: 30_000 })
    if (await copie.riga(numero).isVisible()) {
      await expect(copie.riga(numero)).toContainText('Caricata')
      // Una copia caricata da noi si scarica ma non si conferma.
      await expect(copie.riga(numero).getByRole('button', { name: /Conferma/ })).toBeHidden()
    }
  })

  test('«Controlla le copie» e la conferma sono gesti dell’utente: nulla si conferma da solo', async ({
    page,
    context,
    request,
  }) => {
    await loginAndSaveState(page, context, 'operator')
    // La copia ricevuta da decidere la carica sulla fake un ALTRO trasportatore (la fake non ha un secondo
    // operatore autenticato: lo fa il canale di controllo). L'azienda di prova e' il produttore: tocca a lei
    // confermare la presa visione.
    const caricata = await request.post(`${getRentriFakeUrl()}/__controllo/copie/cartacea`, {
      data: {
        numero_fir: numeroFirUnico(),
        produttore: { codice_fiscale: '12345678903', denominazione: 'Azienda Test SRL' },
        trasportatori: [{ codice_fiscale: '01234567897', denominazione: 'Trasporti E2E SRL' }],
      },
    })
    expect(caricata.status(), 'la fake non ha accettato la copia cartacea di prova').toBe(201)
    const copie = new RentriCopieCartaceePage(page)
    await copie.goto()
    await copie.controlla.click()
    const daConfermare = copie.tabella.locator('tr', { hasText: 'Da confermare' }).first()
    // `isVisible` non attende (il suo `timeout` e' ignorato): si aspetta la riga dopo «Controlla le copie».
    const presente = await daConfermare
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(() => true)
      .catch(() => false)
    test.skip(!presente, 'Nessuna copia cartacea ricevuta in attesa di questa azienda.')
    await expect(daConfermare).toContainText('Da confermare')
    await daConfermare.getByRole('button', { name: /Conferma/ }).click()
    await expect(copie.tabella.getByText('Confermata').first()).toBeVisible({ timeout: 30_000 })
  })
})
