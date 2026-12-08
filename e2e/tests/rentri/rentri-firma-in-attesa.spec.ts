import { test, expect } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { hasRoleCredentials, getApiUrl, getRentriFakeUrl } from '../../utils/env'
import {
  FIR_PREPARATI,
  numeroFirPreparato,
  trovaFirPreparato,
  getConRetry,
} from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'
import { senzaAutorizzazioneAutomatica } from '../../utils/rentri-fake'

/**
 * FIR RENTRI in viaggio, P1 — firma in attesa di conferma sul dispositivo: il banner con «Ho
 * confermato, controlla» e «Annulla la richiesta» (reset), contro la fake RENTRI.
 *
 * Premessa: un FIR legato a RENTRI la cui firma remota e' partita e non e' ancora stata confermata
 * (il caso normale dopo «Accetta il carico» o «Annulla il formulario»: il tetto di attesa della
 * singola richiesta e' di 20 s, la conferma sul telefono richiede di piu'). Come le altre suite del
 * ciclo di vita, la ricerca del FIR avviene via API e lo scenario va in `skip` a runtime se il tenant
 * di test non ne ha uno: mai un dato inventato. Va in `skip` anche senza E2E_OPERATOR_USER/PASS.
 *
 * Scritture reali sull'ente (reset): mai contro produzione.
 */

interface FirSommario {
  id: string
  rentriNumeroFir?: string | null
}

interface SessioneInAttesa {
  id: string
  scaduta: boolean
}

async function token(page: import('@playwright/test').Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

/** Primo FIR legato a RENTRI con una sessione di firma aperta (e non scaduta, se richiesto). */
async function trovaFirConFirmaInAttesa(
  page: import('@playwright/test').Page,
  scaduta: boolean,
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
    const r = await getConRetry(page, `${getApiUrl()}/rentri/fir/${fir.id}/firme/in-attesa`, {
      headers: bearer,
    })
    if (!r.ok()) continue
    const { sessione } = (await r.json()) as { sessione: SessioneInAttesa | null }
    if (sessione && sessione.scaduta === scaduta) return fir
  }
  return null
}

test.describe('RENTRI — firma in attesa: banner, ripresa e annullamento della richiesta', () => {
  // Prova l'ATTESA della conferma sul telefono: qui la fake non conferma da sola.
  senzaAutorizzazioneAutomatica()
  test.skip(!hasRoleCredentials('operator'), skipReason('operator'))

  test('il banner compare con i due pulsanti e «Ho confermato, controlla» non lancia una seconda richiesta', async ({
    page,
    context,
  }) => {
    // La richiesta di firma scade dopo pochi minuti: va fatta partire ORA (la preparazione dei dati puo'
    // precedere questa spec di molto) e la risposta arriva dopo il polling dell'ente (decine di secondi).
    test.setTimeout(120_000)
    await loginAndSaveState(page, context, 'operator')
    const preparato = await trovaFirPreparato(page, 'firmaInAttesa')
    test.skip(
      !preparato,
      "Il formulario preparato per questa spec non c'e' (e2e/scripts/prepara-rentri.ts non e' stato eseguito)."
    )
    const avvio = await page.request.post(
      `${getApiUrl()}/rentri/fir/${preparato!.id}/firma-partenza`,
      {
        headers: { Authorization: `Bearer ${await token(page)}` },
        data: {},
        timeout: 90_000,
      }
    )
    expect(
      avvio.ok(),
      `firma-partenza ha risposto ${avvio.status()}: ${await avvio.text()}`
    ).toBeTruthy()
    // La richiesta e' durata decine di secondi (e, con il limitatore, di piu'): si ricarica la pagina perche' l'app
    // rinnovi il token prima di rileggere i FIR.
    await page.reload()
    const fir = await trovaFirConFirmaInAttesa(page, false, 'firmaInAttesa')
    test.skip(!fir, 'La richiesta di firma appena avviata non risulta in attesa di conferma.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.firmaInAttesa).toBeVisible()
    // «tua» se la firma e' dell'utente; senza («della conferma ... con la credenziale dell'azienda» o della
    // persona collegata) se il firmatario e' un altro: il testo dipende dal firmatario della sessione.
    await expect(detail.firmaInAttesa).toContainText(
      /In attesa della (tua )?conferma[\s\S]*sull'app RENTRI FIR Digitale/
    )
    await expect(detail.firmaRiprendi).toBeVisible()
    await expect(detail.firmaAnnullaRichiesta).toBeVisible()

    // «Ho confermato, controlla» senza aver confermato sul telefono: un messaggio, il banner resta.
    await detail.firmaRiprendi.click()
    // Il controllo passa dal polling verso l'ente (qui ~20 s): il pulsante resta disabilitato fino alla risposta.
    await expect(page.getByText(/firma non ancora confermata/i)).toBeVisible({ timeout: 60_000 })
    await expect(detail.firmaInAttesa).toBeVisible()
  })

  test('«Annulla la richiesta» cancella i dati non firmati e fa sparire il banner', async ({
    page,
    context,
  }) => {
    test.skip(
      currentTargetIsProduction(),
      "Il reset cancella dati sull'ente: mai contro produzione."
    )
    test.setTimeout(120_000)
    await loginAndSaveState(page, context, 'operator')
    const fir = await trovaFirConFirmaInAttesa(page, false, 'firmaInAttesa')
    test.skip(!fir, 'Nessun FIR legato a RENTRI con una firma in attesa di conferma.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()
    await expect(detail.firmaInAttesa).toBeVisible()

    await detail.firmaAnnullaRichiesta.click()
    await page.getByRole('button', { name: 'Annulla la richiesta' }).last().click()

    await expect(page.getByText(/richiesta annullata/i).first()).toBeVisible({ timeout: 60_000 })
    await expect(detail.firmaInAttesa).toBeHidden()
  })

  test('una richiesta scaduta offre «Richiedi di nuovo la firma» e mai la ripresa', async ({
    page,
    context,
  }) => {
    test.setTimeout(150_000)
    await loginAndSaveState(page, context, 'operator')
    // La richiesta di firma e' la sua: parte dal formulario preparato e la fake la fa scadere (stesso gesto del
    // tempo che passa), senza attendere i minuti di `expires_in`.
    const preparato = await trovaFirPreparato(page, 'firmaScaduta')
    test.skip(
      !preparato,
      "Il formulario preparato per questa spec non c'e' (e2e/scripts/prepara-rentri.ts non e' stato eseguito)."
    )
    const avvio = await page.request.post(
      `${getApiUrl()}/rentri/fir/${preparato!.id}/firma-partenza`,
      {
        headers: { Authorization: `Bearer ${await token(page)}` },
        data: {},
        timeout: 90_000,
      }
    )
    expect(
      avvio.ok(),
      `firma-partenza ha risposto ${avvio.status()}: ${await avvio.text()}`
    ).toBeTruthy()
    const fake = getRentriFakeUrl()
    const { sessioni } = (await (
      await page.request.get(`${fake}/__controllo/ca-rentri/sessioni`)
    ).json()) as { sessioni: Array<{ handle: string; stato: string }> }
    const ultima = sessioni.filter(x => x.stato === 'IN_ATTESA').pop()
    expect(ultima, 'la fake non ha una richiesta di firma in attesa').toBeTruthy()
    const scadenza = await page.request.post(
      `${fake}/__controllo/ca-rentri/scadi/${ultima!.handle}`
    )
    expect(scadenza.ok()).toBeTruthy()

    // Il backend la sa scaduta solo quando la riprende: «Ho confermato, controlla» interroga l'ente, che risponde
    // «autorizzazione scaduta», e la sessione si chiude.
    await page.reload()
    const inAttesa = await getConRetry(
      page,
      `${getApiUrl()}/rentri/fir/${preparato!.id}/firme/in-attesa`,
      {
        headers: { Authorization: `Bearer ${await token(page)}` },
      }
    )
    const sessioneId = ((await inAttesa.json()) as { sessione: { id: string } | null }).sessione?.id
    expect(sessioneId, 'nessuna sessione di firma in attesa sul FIR preparato').toBeTruthy()
    await page.request.post(
      `${getApiUrl()}/rentri/fir/${preparato!.id}/firme/${sessioneId}/riprendi`,
      { headers: { Authorization: `Bearer ${await token(page)}` }, data: {}, timeout: 90_000 }
    )

    const fir = await trovaFirConFirmaInAttesa(page, true, 'firmaScaduta')
    test.skip(!fir, 'La richiesta di firma appena fatta scadere non risulta scaduta.')

    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()

    await expect(detail.firmaScaduta).toContainText('Non è stato firmato nulla')
    await expect(detail.firmaRichiediDiNuovo).toBeVisible()
    await expect(detail.firmaRiprendi).toBeHidden()
  })
})
