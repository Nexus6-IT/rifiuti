import { test, expect, type Page } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import {
  getApiUrl,
  getDevLoginSeedEmail,
  getRentriFakeUrl,
  getRoleCredentials,
  hasRoleCredentials,
} from '../../utils/env'
import { FIR_PREPARATI, numeroFirPreparato, getConRetry } from '../../utils/rentri-dati'
import { FirDetailPage } from '../../pages/fir-detail.page'
import { senzaAutorizzazioneAutomatica } from '../../utils/rentri-fake'

/**
 * App campo C1 — credenziale CA-RENTRI per persona, sulla fake RENTRI:
 * collega -> firma della partenza -> la fake vede il `credentials_id` PERSONALE -> revoca -> la persona
 * torna a firmare con la credenziale dell'azienda.
 *
 * Premesse che nessuna fixture nota puo' garantire in anticipo (fake raggiungibile, azienda con la
 * credenziale RENTRI e un FIR per cui l'ente propone una firma di partenza): quando mancano il test
 * fa `test.skip()` a runtime con il motivo, mai un test vuoto che passa. Scritture reali sull'ente
 * (la fake): mai contro produzione. Solo codici fiscali ricavati dall'utente di prova: nessun dato reale.
 *
 * La conferma sul telefono si simula dal canale di controllo della fake (`/__controllo/ca-rentri/*`),
 * perche' e' un gesto dell'utente sull'app RENTRI FIR Digitale, mai del nostro backend. Il PIN non
 * compare in nessun passo: il backend non lo conosce.
 */

const FIRME_PARTENZA = [
  'AcquisizioneFirmaProduttoreTrasportatore',
  'AcquisizioneFirmaProduttore',
  'AcquisizioneFirmaTrasportatore',
]
const CODICE_PERSONALE = 'E2EPERS01'

interface UtenteAdmin {
  id: string
  email: string
  fiscalCode: string
  firstName: string
  lastName: string
}

async function token(page: Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

async function trovaFirConFirmaPartenza(
  page: Page,
  bearer: Record<string, string>,
  chiave: keyof typeof FIR_PREPARATI
) {
  const lista = await getConRetry(page, `${getApiUrl()}/fir?limit=100`, { headers: bearer })
  expect(lista.ok(), `GET /fir ha risposto ${lista.status()}`).toBeTruthy()
  const firs = ((await lista.json()).items ?? []) as Array<{ id: string; rentriNumeroFir?: string }>
  for (const fir of firs.filter(
    f => f.rentriNumeroFir === numeroFirPreparato(FIR_PREPARATI[chiave])
  )) {
    const r = await getConRetry(page, `${getApiUrl()}/rentri/fir/${fir.id}/azioni`, {
      headers: bearer,
    })
    if (!r.ok()) continue
    const { azioni } = (await r.json()) as { azioni: Array<{ operazione: string }> }
    if (azioni.some(a => FIRME_PARTENZA.includes(a.operazione))) return fir
  }
  return null
}

/**
 * Conferma sulla fake l'ULTIMA richiesta di firma in attesa della credenziale indicata (come farebbe l'app
 * sul telefono). Solo l'ultima: altre richieste in attesa della stessa credenziale appartengono ad altre
 * spec (es. «firma in attesa») e non vanno confermate da qui.
 */
async function confermaSuTelefono(page: Page, credentialsId: string): Promise<void> {
  const fake = getRentriFakeUrl()
  const { sessioni } = (await (
    await page.request.get(`${fake}/__controllo/ca-rentri/sessioni`)
  ).json()) as { sessioni: Array<{ handle: string; stato: string; credentials_id: string }> }
  const ultima = sessioni
    .filter(x => x.stato === 'IN_ATTESA' && x.credentials_id === credentialsId)
    .pop()
  if (ultima) await page.request.post(`${fake}/__controllo/ca-rentri/autorizza/${ultima.handle}`)
}

test.describe('RENTRI — credenziale CA-RENTRI per persona (sulla fake)', () => {
  // Prova l'ATTESA della conferma sul telefono: qui la fake non conferma da sola.
  senzaAutorizzazioneAutomatica()
  test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
  test.skip(
    currentTargetIsProduction(),
    "La firma scrive sull'ente (la fake): mai contro produzione."
  )

  test("collega, firma la partenza con la credenziale personale, revoca e torna all'azienda", async ({
    page,
    context,
  }) => {
    // Due attese della conferma sul telefono (20 s ciascuna, volute) e due firme: oltre il minuto di default.
    test.setTimeout(150_000)
    await loginAndSaveState(page, context, 'admin')
    const bearer = { Authorization: `Bearer ${await token(page)}` }
    const api = getApiUrl()
    const fake = getRentriFakeUrl()

    const fakeViva = await page.request
      .get(`${fake}/__salute`, { failOnStatusCode: false })
      .then(r => r.ok())
      .catch(() => false)
    test.skip(
      !fakeViva,
      'La fake RENTRI non risponde: avviare tools/rentri-fake (E2E_RENTRI_FAKE_URL).'
    )

    const stato = await getConRetry(page, `${api}/rentri/credential`, { headers: bearer })
    const credenzialeAzienda = stato.ok()
      ? ((await stato.json()) as { credentialsIdFirmaRemota?: string | null })
      : {}
    test.skip(
      !credenzialeAzienda.credentialsIdFirmaRemota,
      "L'azienda di test non ha la credenziale di firma remota RENTRI: non c'e' una credenziale d'azienda con cui confrontare."
    )

    const fir = await trovaFirConFirmaPartenza(page, bearer, 'credenzialePersona')
    test.skip(
      !fir,
      "Nessun FIR legato a RENTRI per cui l'ente proponga la firma di partenza (stato Firma*Iniziale)."
    )

    // La persona di prova e' l'amministratore stesso: il suo codice fiscale e' quello che la fake deve restituire.
    const emailAdmin = getRoleCredentials('admin')?.email ?? getDevLoginSeedEmail('admin')
    const utenti = await getConRetry(page, `${api}/admin/users`, { headers: bearer })
    expect(utenti.ok(), `GET /admin/users ha risposto ${utenti.status()}`).toBeTruthy()
    const persona = ((await utenti.json()) as UtenteAdmin[]).find(u => u.email === emailAdmin)
    test.skip(!persona, "L'utente amministratore di prova non e' fra quelli dell'azienda.")

    // Parte pulito: nessuna credenziale personale attiva per questa persona.
    const elenco0 = (await (
      await getConRetry(page, `${api}/rentri/credenziali-persona`, { headers: bearer })
    ).json()) as { righe: Array<{ id: string; utenteId: string; stato: string }> }
    for (const r of elenco0.righe.filter(x => x.utenteId === persona!.id && x.stato === 'ATTIVA')) {
      await page.request.post(`${api}/rentri/credenziali-persona/${r.id}/revoca`, {
        headers: bearer,
        data: { motivo: 'preparazione e2e' },
      })
    }

    // 1. La fake conosce la credenziale personale; il backend la verifica presso l'ente e la collega.
    await page.request.post(`${fake}/__controllo/ca-rentri/credenziali`, {
      data: {
        credentials_id: CODICE_PERSONALE,
        user_name: persona!.fiscalCode,
        nome_cognome: `${persona!.firstName} ${persona!.lastName}`,
        siti: [{ num_iscr_sito: 'E2E-SITO-1' }],
      },
    })
    const collega = await page.request.post(`${api}/rentri/credenziali-persona`, {
      headers: bearer,
      data: { utenteId: persona!.id, credentialsId: CODICE_PERSONALE },
    })
    expect(collega.status(), await collega.text()).toBe(201)
    const credenziale = (await collega.json()) as { id: string; credentialsIdMascherato: string }
    expect(credenziale.credentialsIdMascherato).toBe('******S01')

    // Un PIN non entra mai: un campo `pin` e' rifiutato.
    const conPin = await page.request.post(`${api}/rentri/credenziali-persona`, {
      headers: bearer,
      data: { utenteId: persona!.id, credentialsId: 'ZZZZZZZZZ', pin: '123456' },
    })
    expect(conPin.status()).toBe(400)

    // 2. Firma della partenza dal dettaglio del FIR: «Firmerai con» dice la credenziale personale.
    const detail = new FirDetailPage(page)
    await detail.goto(fir!.id)
    await detail.expectLoaded()
    await expect(page.getByTestId('fir-detail-firmerai-con')).toContainText(
      'la tua credenziale personale'
    )
    await detail.firmaPartenza.click()
    await expect(detail.firmaInAttesa).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('fir-detail-firma-attesa-persona')).toContainText(
      `${persona!.firstName} ${persona!.lastName}`
    )

    // 3. La conferma sul telefono e la ripresa: la fake ha visto firmare il credentials_id PERSONALE.
    await confermaSuTelefono(page, CODICE_PERSONALE)
    await detail.firmaRiprendi.click()
    await expect
      .poll(
        async () => {
          const r = await page.request.get(`${fake}/__controllo/ca-rentri/firme`)
          return ((await r.json()) as { firme: Array<{ credentials_id: string }> }).firme.map(
            f => f.credentials_id
          )
        },
        { timeout: 60_000, message: 'La fake non ha registrato alcuna firma' }
      )
      .toContain(CODICE_PERSONALE)

    // 4. Revoca dalla pagina d'ufficio: la riga passa a «Revocata» e «Firmerai con» torna all'azienda.
    await page.goto('/rentri/credenziali-persona')
    await expect(page.getByTestId(`cp-riga-${credenziale.id}`)).toContainText('******S01')
    await page.getByTestId(`cp-revoca-${credenziale.id}`).click()
    await page.getByTestId('cp-conferma').click()
    await expect(page.getByTestId(`cp-stato-${credenziale.id}`)).toContainText('Revocata')

    const mia = (await (
      await getConRetry(page, `${api}/rentri/credenziali-persona/mia`, { headers: bearer })
    ).json()) as { origine: string }
    expect(mia.origine).toBe('AZIENDA')

    // 5. La firma successiva (se c'e' un altro FIR da firmare) usa la credenziale dell'azienda, mai la personale.
    const altro = await trovaFirConFirmaPartenza(page, bearer, 'credenzialePersonaSecondo')
    if (altro && altro.id !== fir!.id) {
      const prima = (
        (await (await page.request.get(`${fake}/__controllo/ca-rentri/firme`)).json()) as {
          firme: unknown[]
        }
      ).firme.length
      await detail.goto(altro.id)
      await detail.expectLoaded()
      await expect(page.getByTestId('fir-detail-firmerai-con')).toContainText(
        "la credenziale dell'azienda"
      )
      await detail.firmaPartenza.click()
      await expect(detail.firmaInAttesa).toBeVisible({ timeout: 30_000 })
      await confermaSuTelefono(page, credenzialeAzienda.credentialsIdFirmaRemota!)
      await detail.firmaRiprendi.click()
      await expect
        .poll(
          async () => {
            const r = await page.request.get(`${fake}/__controllo/ca-rentri/firme`)
            return ((await r.json()) as { firme: Array<{ credentials_id: string }> }).firme
              .slice(prima)
              .map(f => f.credentials_id)
          },
          { timeout: 60_000 }
        )
        .toEqual([credenzialeAzienda.credentialsIdFirmaRemota])
    }
  })
})
