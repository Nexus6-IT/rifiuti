import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import {
  clientDbLocale,
  creaAziendaDiTest,
  tokenAzienda,
  type AziendaDiTest,
} from '../../utils/azienda-di-test'
import { ATTESA_SERVER, attendiRisposta } from '../../utils/attese'
import {
  PASSI_ONBOARDING,
  attendiPacchetti,
  cambiaConfigurazione,
  chiama,
  creaConfigurazione,
  abilitaModuloConservazione,
  creaFirConcluso,
  dettaglioPacchetto,
  elencoPacchetti,
  idArchivio,
  leggiConfigurazione,
  pacchettoDi,
  preparaOra,
  scaricaAllegato,
  spegniVersamento,
  verificaEAttiva,
  type FirConcluso,
  type PacchettoApi,
} from '../../utils/conservazione-api'
import {
  creaAnagrafiche,
  eliminaAnagrafiche,
  type AnagraficaCreata,
  type Anagrafiche,
} from '../../utils/fir-api'
import { FatturazionePage } from '../../pages/fatturazione.page'

/**
 * E2E della conservazione (pezzo C11) col conservatore `fake` in-process. I dati si preparano via API e
 * via database locale (formulari conclusi con il loro xFIR: il flusso RENTRI vero non gira qui); le
 * azioni sotto prova si fanno dalla UI. L'esito del fake e' guidato dall'ULTIMO carattere dell'archivio:
 * `0` accettato, `1` rifiutato, `4` incerto e non trovato.
 *
 * Il backend dell'e2e deve girare con `CONSERVAZIONE_VERSAMENTI_ATTIVI=true` (l'interruttore globale e'
 * SPENTO di default: lo accende il passo «Avvia il backend» della CI, mai la produzione) e con
 * `CONSERVAZIONE_CREDENTIAL_ENC_KEY`: senza, il salvataggio della configurazione risponde con un errore
 * chiaro e il job non versa nulla.
 *
 * Tre aziende ENTERPRISE (il modulo `conservazione` e' incluso):
 *  - A, archivio `...0`: configurazione dalla UI (verifica, checklist, interruttore), FIR concluso con
 *    xFIR, «Prepara ora», «Versato» e, a tempo scaduto, «Conservato» con il rapporto scaricabile;
 *  - B, archivio `...1`: «Rifiutato», «Riprova» e nuova versione, sorgente alterata e annullamento;
 *  - C: invariante dell'ambiente (cambio TEST -> PRODUZIONE con pacchetti in piu' stati).
 *
 * TEMPI. «Conservato» richiede DUE giri del job di riconciliazione (il fake risponde «in elaborazione» alla
 * prima lettura dello stato e «preso in carico» alla seconda). Il cron e' ogni 15 minuti, ma il backend
 * dell'e2e lo accorcia con `CONSERVAZIONE_RICONCILIAZIONE_CRON` (un giro ogni 10 secondi). Su un backend
 * col cron di produzione impostare `E2E_CONSERVAZIONE_CRON_LENTO=1` (attesa fino a ~38 minuti).
 *
 * Senza un database locale (`DATABASE_URL`) lo spec si salta. Pacchetti ed eventi sono immutabili e
 * restano, riconoscibili dall'azienda con il prefisso della run; i formulari li toglie il teardown globale.
 */

const db = clientDbLocale()

const UNICO = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const ATTESA_JOB_MS = 170_000
/**
 * Due giri della riconciliazione. Nella CI il backend dell'e2e li accorcia a 10 secondi
 * (`CONSERVAZIONE_RICONCILIAZIONE_CRON`); senza, il cron e' ogni 15 minuti (due giri = fino a ~30 minuti).
 * Il tetto copre entrambi i casi con margine; il test finisce appena il badge cambia.
 */
const ATTESA_CONSERVATO_MS =
  process.env.E2E_CONSERVAZIONE_CRON_LENTO === '1' ? 38 * 60_000 : 4 * 60_000

const riga = (page: Page, chiave: string) => page.getByTestId('pk-riga').filter({ hasText: chiave })

test.describe('Conservazione (interfaccia, conservatore fake)', () => {
  test.skip(
    !db,
    'DATABASE_URL non e` un database locale: senza il client del proprietario non si crea ' +
      "l'azienda di test"
  )
  test.describe.configure({ mode: 'serial', retries: 0 })
  test.setTimeout(6 * 60_000)

  let owner: PrismaClient
  const creatiA: AnagraficaCreata[] = []
  const creatiB: AnagraficaCreata[] = []
  const creatiC: AnagraficaCreata[] = []
  let aziendaA: AziendaDiTest
  let aziendaB: AziendaDiTest
  let aziendaC: AziendaDiTest
  const tok = { a: '', b: '', c: '' }
  let anagA: Anagrafiche
  let anagB: Anagrafiche
  let anagC: Anagrafiche
  let pageA: Page
  let pageB: Page

  // Stato condiviso fra i test di ciascuna azienda
  let firA: FirConcluso
  let pacchettoA: PacchettoApi
  let b1: FirConcluso
  let b2: FirConcluso
  const archivioA = idArchivio(UNICO, '0')

  test.beforeAll(async ({ browser }) => {
    owner = db as PrismaClient
    aziendaA = await creaAziendaDiTest(owner, 'Conservazione A', 'ENTERPRISE')
    aziendaB = await creaAziendaDiTest(owner, 'Conservazione B', 'ENTERPRISE')
    aziendaC = await creaAziendaDiTest(owner, 'Conservazione C', 'ENTERPRISE')
    // Modulo a pagamento: non e' in ENTERPRISE di default, lo si accende per azienda (featureFlags).
    for (const a of [aziendaA, aziendaB, aziendaC])
      await abilitaModuloConservazione(owner, a.tenantId)

    // Una sola sessione per utente: il token del login della UI e' quello da usare anche per l'API.
    pageA = await (await browser.newContext()).newPage()
    tok.a = await new FatturazionePage(pageA).accedi(aziendaA, 'admin')
    pageB = await (await browser.newContext()).newPage()
    tok.b = await new FatturazionePage(pageB).accedi(aziendaB, 'admin')
    tok.c = await tokenAzienda(aziendaC, 'admin')

    anagA = await creaAnagrafiche(tok.a, creatiA)
    anagB = await creaAnagrafiche(tok.b, creatiB)
    anagC = await creaAnagrafiche(tok.c, creatiC)
  })

  test.afterAll(async () => {
    try {
      // I token del beforeAll possono essere scaduti (l'ultimo test dura mezz'ora): si rifa' il login.
      // Un nuovo accesso invalida la sessione precedente dello stesso utente, ma a questo punto la UI non serve piu'.
      for (const [azienda, creati, nome] of [
        [aziendaA, creatiA, 'A'],
        [aziendaB, creatiB, 'B'],
        [aziendaC, creatiC, 'C'],
      ] as const) {
        if (!azienda) continue
        const errori = await eliminaAnagrafiche(await tokenAzienda(azienda, 'admin'), creati)
        if (errori.length > 0) console.warn(`[pulizia conservazione ${nome}] ${errori.join('; ')}`)
      }
      // Le aziende restano nel database di test: pacchetti ed eventi sono immutabili.
    } finally {
      await pageA?.context().close()
      await pageB?.context().close()
      await db?.$disconnect()
    }
  })

  // ------------------------------------------------------------------------------------------------
  // Azienda A: configurazione, FIR concluso, «Prepara ora», «Versato»
  // ------------------------------------------------------------------------------------------------

  test('A: configurazione dalla UI — verifica, checklist e interruttore «Versamento attivo»', async () => {
    const page = pageA
    // Con il frontend di produzione la UI offre solo `aruba` per una configurazione nuova: la prima
    // creazione (con le credenziali) si fa via API, il resto dalla UI.
    const creata = await creaConfigurazione(tok.a, archivioA)
    expect(creata.versamentoAttivo).toBe(false)

    // Senza verifica ne' checklist il server rifiuta l'accensione (409 con codice).
    const senzaVerifica = await chiama<{ error?: string; message?: string }>(
      'PATCH',
      '/conservazione/configurazione/versamento-attivo',
      tok.a,
      { attivo: true, versione: creata.versione }
    )
    expect(senzaVerifica.stato).toBe(409)
    expect(JSON.stringify(senzaVerifica.corpo)).toContain('NON_VERIFICATA')

    await page.goto('/conservazione/configurazione')
    await expect(page.getByTestId('cons-testo-fisso')).toContainText(
      'La conservazione a norma la fa il conservatore con cui hai il contratto',
      { timeout: ATTESA_SERVER }
    )
    await expect(page.getByTestId('cons-credenziali-impostate')).toBeVisible()
    // Le credenziali non tornano mai nella pagina.
    await expect(page.getByTestId('cons-utente')).toHaveValue('')
    await expect(page.getByTestId('cons-password')).toHaveValue('')
    const interruttore = page.getByTestId('cons-versamento').locator('input')
    await expect(interruttore).toBeDisabled()

    await attendiRisposta(page, () => page.getByTestId('cons-verifica').click(), {
      metodo: 'POST',
      percorso: /^\/conservazione\/configurazione\/verifica$/,
    })
    await expect(page.getByTestId('cons-verificata')).toContainText('Connessione verificata')
    // Verifica fatta ma checklist vuota: ancora spento, e il server lo conferma.
    await expect(interruttore).toBeDisabled()
    const checklistVuota = await chiama<unknown>(
      'PATCH',
      '/conservazione/configurazione/versamento-attivo',
      tok.a,
      { attivo: true, versione: (await leggiConfigurazione(tok.a)).versione }
    )
    expect(checklistVuota.stato).toBe(409)
    expect(JSON.stringify(checklistVuota.corpo)).toContain('ONBOARDING_INCOMPLETO')

    for (const passo of PASSI_ONBOARDING) {
      await attendiRisposta(page, () => page.getByTestId(`cons-passo-${passo}`).check(), {
        metodo: 'PUT',
        percorso: /^\/conservazione\/configurazione$/,
      })
      await expect(page.getByTestId(`cons-passo-${passo}`)).toBeChecked()
    }
    await expect(interruttore).toBeEnabled()
    await attendiRisposta(page, () => page.getByTestId('cons-versamento').click(), {
      metodo: 'PATCH',
      percorso: /^\/conservazione\/configurazione\/versamento-attivo$/,
    })
    await expect(interruttore).toBeChecked()

    const finale = await leggiConfigurazione(tok.a)
    expect(finale.versamentoAttivo).toBe(true)
    expect(finale.verificataIl).not.toBeNull()
    // Mai le credenziali nella risposta.
    expect(JSON.stringify(finale)).not.toContain('password-e2e')
  })

  test('A: FIR concluso con xFIR — «Prepara ora» crea il pacchetto e il job lo versa (badge «Versato»)', async () => {
    const page = pageA
    tok.a = await new FatturazionePage(page).accedi(aziendaA, 'admin')
    firA = await creaFirConcluso(owner, tok.a, aziendaA.tenantId, anagA)

    await page.goto('/conservazione/pacchetti')
    await expect(page.getByTestId('pk-prepara')).toBeVisible({ timeout: ATTESA_SERVER })
    await attendiRisposta(page, () => page.getByTestId('pk-prepara').click(), {
      metodo: 'POST',
      percorso: /^\/conservazione\/pacchetti\/prepara$/,
    })
    const mia = riga(page, firA.firId)
    await expect(mia).toBeVisible({ timeout: ATTESA_SERVER })
    await expect(mia.getByTestId('pk-ambiente')).toHaveText('Test')
    await expect(page.getByTestId('pk-riepilogo-ambiente')).toContainText('Test')

    // Una seconda preparazione non duplica nulla: il formulario e' gia' stato preparato.
    const seconda = await preparaOra(tok.a)
    expect(seconda.creati).toBe(0)
    expect(seconda.saltati.GIA_PREPARATO).toBeGreaterThanOrEqual(1)

    // Il job di versamento (cron ogni minuto) lo prende: il badge passa a «Versato» senza ricaricare
    // (la pagina si rilegge da sola finche' ci sono pacchetti in corso).
    // Con il cron della riconciliazione accorciato dell'e2e il pacchetto puo' passare a «Conservato» in
    // pochi secondi: il badge «Versato» puo' non farsi vedere, quindi basta uno dei due.
    await expect(mia.getByTestId('pk-stato')).toContainText(/Versato|Conservato/, {
      timeout: ATTESA_JOB_MS,
    })

    const [p] = await pacchettoDi(tok.a, firA.firId, firA.xfirId)
    expect(p.versione).toBe(1)
    expect(p.ambiente).toBe('TEST')
    expect(p.idVersamento).toMatch(/^fake-ver-/)
    pacchettoA = p

    // Dettaglio: l'impronta del documento e' quella dello xFIR; l'indice scaricato ha la sua impronta.
    const dett = await dettaglioPacchetto(tok.a, p.id)
    const indice = await scaricaAllegato(tok.a, p.id, 'indice')
    expect(indice.stato).toBe(200)
    expect(indice.tipo).toContain('xml')
    expect(indice.sha256).toBe(dett.indiceSha256)
    // Il rapporto o non c'e' ancora (404, non un file vuoto) o e' gia' arrivato (200): mai altro.
    expect([200, 404]).toContain((await scaricaAllegato(tok.a, p.id, 'rapporto')).stato)

    await mia.getByTestId('pk-apri').click()
    await expect(page.getByTestId('pd-stato')).toContainText(/Versato|Conservato/, {
      timeout: ATTESA_SERVER,
    })
    await expect(page.getByTestId('pd-impronta-documento')).toHaveText(firA.sha256)
    await expect(page.getByTestId('pd-riprova')).toHaveCount(0)
  })

  test('A: VIEWER legge i pacchetti ma non prepara, non configura e non riprova', async ({
    browser,
  }) => {
    const viewer = await tokenAzienda(aziendaA, 'viewer')
    expect((await chiama('GET', '/conservazione/pacchetti', viewer)).stato).toBe(200)
    expect((await chiama('GET', '/conservazione/riepilogo', viewer)).stato).toBe(200)
    expect((await chiama('POST', '/conservazione/pacchetti/prepara', viewer, {})).stato).toBe(403)
    expect((await chiama('GET', '/conservazione/configurazione', viewer)).stato).toBe(403)
    expect(
      (await chiama('POST', `/conservazione/pacchetti/${pacchettoA.id}/riprova`, viewer, {})).stato
    ).toBe(403)
    expect(
      (
        await chiama('POST', `/conservazione/pacchetti/${pacchettoA.id}/annulla`, viewer, {
          motivo: 'MANUALE',
        })
      ).stato
    ).toBe(403)

    const ctx = await browser.newContext()
    try {
      const p = await ctx.newPage()
      const login = new FatturazionePage(p)
      // Nuovo login del VIEWER (utente diverso dall'ADMIN: non invalida la sessione dell'ADMIN).
      await login.accedi(aziendaA, 'viewer')
      await p.goto('/conservazione/pacchetti')
      await expect(riga(p, firA.firId)).toBeVisible({ timeout: ATTESA_SERVER })
      await expect(p.getByTestId('pk-prepara')).toHaveCount(0)
    } finally {
      await ctx.close()
    }
  })

  // ------------------------------------------------------------------------------------------------
  // Azienda B: «Rifiutato», «Riprova», nuova versione; sorgente alterata
  // ------------------------------------------------------------------------------------------------

  test('B: archivio rifiutato — «Rifiutato» con il codice del conservatore e «Riprova» disponibile', async () => {
    const page = pageB
    await creaConfigurazione(tok.b, idArchivio(UNICO, '1'), { onboardingCompleto: true })
    await verificaEAttiva(tok.b)
    b1 = await creaFirConcluso(owner, tok.b, aziendaB.tenantId, anagB)
    b2 = await creaFirConcluso(owner, tok.b, aziendaB.tenantId, anagB)

    await page.goto('/conservazione/pacchetti')
    await attendiRisposta(page, () => page.getByTestId('pk-prepara').click(), {
      metodo: 'POST',
      percorso: /^\/conservazione\/pacchetti\/prepara$/,
    })
    await expect(riga(page, b1.firId)).toBeVisible({ timeout: ATTESA_SERVER })
    await expect(riga(page, b2.firId)).toBeVisible()
    await expect(riga(page, b1.firId).getByTestId('pk-stato')).toContainText('Rifiutato', {
      timeout: ATTESA_JOB_MS,
    })
    await expect(riga(page, b2.firId).getByTestId('pk-stato')).toContainText('Rifiutato', {
      timeout: ATTESA_JOB_MS,
    })

    await riga(page, b1.firId).getByTestId('pk-apri').click()
    await expect(page.getByTestId('pd-stato')).toContainText('Rifiutato', {
      timeout: ATTESA_SERVER,
    })
    await expect(page.getByTestId('pd-ultimo-errore')).toContainText('ARCHIVIO_NON_ABILITATO')
    await expect(page.getByTestId('pd-riprova')).toBeVisible()
    await expect(page.getByTestId('pd-bloccato')).toHaveCount(0)
  })

  test('B: isolamento fra aziende — nessun pacchetto dell`altra azienda, ne` per elenco ne` per id', async () => {
    const dieB = await elencoPacchetti(tok.b)
    const dieA = await elencoPacchetti(tok.a)
    expect(dieB.length).toBeGreaterThanOrEqual(2)
    const idB = new Set(dieB.map(p => p.id))
    expect(dieA.filter(p => idB.has(p.id))).toEqual([])
    expect(idB.has(pacchettoA.id)).toBe(false)
    expect((await chiama('GET', `/conservazione/pacchetti/${pacchettoA.id}`, tok.b)).stato).toBe(
      404
    )
    expect((await scaricaAllegato(tok.b, pacchettoA.id, 'indice')).stato).toBe(404)
    expect(
      (await chiama('POST', `/conservazione/pacchetti/${pacchettoA.id}/riprova`, tok.b, {})).stato
    ).toBe(404)
  })

  test('B: sorgente alterata — annullare con SORGENTE_ALTERATA vale solo se l`xFIR e` davvero cambiato, poi la preparazione lo salta', async () => {
    // Il token dura 15 minuti: dopo le attese dei job si rifa' il login (la UI riparte con la sessione nuova).
    tok.b = await new FatturazionePage(pageB).accedi(aziendaB, 'admin')
    const [p2] = await pacchettoDi(tok.b, b2.firId, b2.xfirId)
    expect(p2.stato).toBe('RIFIUTATO')

    // Sorgente integra: l'annullamento per «sorgente alterata» e' negato.
    const integra = await chiama<unknown>(
      'POST',
      `/conservazione/pacchetti/${p2.id}/annulla`,
      tok.b,
      { motivo: 'SORGENTE_ALTERATA' }
    )
    expect(integra.stato).toBe(409)
    expect(JSON.stringify(integra.corpo)).toContain('SORGENTE_INTEGRA')
    // Un RIFIUTATO non si annulla «a mano» con il motivo dei DA_VERSARE.
    const motivoSbagliato = await chiama<unknown>(
      'POST',
      `/conservazione/pacchetti/${p2.id}/annulla`,
      tok.b,
      { motivo: 'MANUALE' }
    )
    expect(motivoSbagliato.stato).toBe(409)
    expect(JSON.stringify(motivoSbagliato.corpo)).toContain('MOTIVO_NON_AMMESSO')
    // Un motivo automatico non si puo' chiedere dall'API.
    expect(
      (
        await chiama('POST', `/conservazione/pacchetti/${p2.id}/annulla`, tok.b, {
          motivo: 'CAMBIO_AMBIENTE',
        })
      ).stato
    ).toBe(400)

    // Si altera lo xFIR salvato (con il client del proprietario: il flusso normale non lo permette).
    await owner.$executeRawUnsafe(
      `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
      b2.xfirId,
      Buffer.from('PK-xfir-ALTERATO')
    )
    // «Riprova» e' bloccato: le sorgenti sono immutabili, quindi e' una manomissione.
    const riprova = await chiama<unknown>(
      'POST',
      `/conservazione/pacchetti/${p2.id}/riprova`,
      tok.b,
      {}
    )
    expect(riprova.stato).toBe(409)
    expect(JSON.stringify(riprova.corpo)).toContain('SORGENTE_ALTERATA')

    const annullato = await chiama<{ stato?: string }>(
      'POST',
      `/conservazione/pacchetti/${p2.id}/annulla`,
      tok.b,
      { motivo: 'SORGENTE_ALTERATA', nota: 'Controllo e2e' }
    )
    expect(annullato.stato, JSON.stringify(annullato.corpo)).toBe(200)
    const dopo = await dettaglioPacchetto(tok.b, p2.id)
    expect(dopo.stato).toBe('ANNULLATO')
    expect(dopo.motivoAnnullamento).toBe('SORGENTE_ALTERATA')

    // La chiave e' libera, ma la preparazione NON crea una versione dal byte alterato: lo salta
    // (SHA_NON_CORRISPONDE) finche' la sorgente non torna coerente.
    const prep = await preparaOra(tok.b)
    expect(prep.saltati.SHA_NON_CORRISPONDE).toBeGreaterThanOrEqual(1)
    expect((await pacchettoDi(tok.b, b2.firId, b2.xfirId)).map(p => p.stato)).toEqual(['ANNULLATO'])
  })

  test('B: «Riprova» dopo aver corretto l`archivio — nuova versione che sostituisce la rifiutata e viene versata', async () => {
    const page = pageB
    tok.b = await new FatturazionePage(page).accedi(aziendaB, 'admin')
    const [v1] = await pacchettoDi(tok.b, b1.firId, b1.xfirId)
    expect(v1.stato).toBe('RIFIUTATO')

    // L'archivio giusto (finisce con `0`): il cambio azzera verifica e interruttore, e l'utente li riaccende.
    await cambiaConfigurazione(tok.b, { idArchivio: idArchivio(UNICO, '0') })
    await verificaEAttiva(tok.b)

    await page.goto(`/conservazione/pacchetti/${v1.id}`)
    await expect(page.getByTestId('pd-stato')).toContainText('Rifiutato', {
      timeout: ATTESA_SERVER,
    })
    await attendiRisposta(page, () => page.getByTestId('pd-riprova').click(), {
      metodo: 'POST',
      percorso: new RegExp(`^/conservazione/pacchetti/${v1.id}/riprova$`),
      stato: [201],
    })
    // La UI porta alla nuova versione.
    await expect(page).toHaveURL(/\/conservazione\/pacchetti\/(?!.*riprova)[0-9a-f-]{36}$/)
    await expect(page.getByTestId('pd-stato')).toContainText(/Da versare|In versamento|Versato/, {
      timeout: ATTESA_SERVER,
    })

    const versioni = await pacchettoDi(tok.b, b1.firId, b1.xfirId)
    expect(versioni.map(v => v.versione)).toEqual([1, 2])
    expect(versioni[0].stato).toBe('RIFIUTATO')
    expect(versioni[1].sostituisceId).toBe(v1.id)
    // Il predecessore resta com'e' (immutabile) e cita la riprova nella cronologia.
    const eventiV1 = (await dettaglioPacchetto(tok.b, v1.id)).eventi?.map(e => e.tipo) ?? []
    expect(eventiV1).toContain('RIPROVATO')

    await attendiPacchetti(
      tok.b,
      elenco =>
        elenco.some(p => p.id === versioni[1].id && ['VERSATO', 'CONSERVATO'].includes(p.stato)),
      'la versione 2 del FIR b1 versata',
      ATTESA_JOB_MS
    )
    // Un pacchetto VERSATO non si riprova (409).
    expect(
      (await chiama('POST', `/conservazione/pacchetti/${versioni[1].id}/riprova`, tok.b, {})).stato
    ).toBe(409)
  })

  test('B: ERRORE_VERSAMENTO — se la sorgente cambia dopo la preparazione il job non versa e la UI blocca «Riprova»', async () => {
    const page = pageB
    tok.b = await new FatturazionePage(page).accedi(aziendaB, 'admin')
    const b3 = await creaFirConcluso(owner, tok.b, aziendaB.tenantId, anagB)
    await preparaOra(tok.b)
    // Subito dopo la preparazione (prima del giro al minuto del job) l'xFIR salvato viene alterato: il job
    // rilegge la sorgente, vede l'impronta diversa e NON chiama il conservatore.
    await owner.$executeRawUnsafe(
      `UPDATE fir_xfir_rentri SET contenuto = $2 WHERE id = $1::uuid`,
      b3.xfirId,
      Buffer.from('PK-xfir-ALTERATO-DOPO-LA-PREPARAZIONE')
    )
    await attendiPacchetti(
      tok.b,
      e => e.some(p => p.chiaveNaturale.endsWith(b3.xfirId) && p.stato === 'ERRORE_VERSAMENTO'),
      'il pacchetto del FIR b3 in ERRORE_VERSAMENTO',
      ATTESA_JOB_MS
    )
    const [p3] = await pacchettoDi(tok.b, b3.firId, b3.xfirId)
    expect(p3.ultimoErroreCodice).toBe('SORGENTE_ALTERATA')
    expect(p3.idVersamento, 'nessun versamento e` partito').toBeNull()

    await page.goto(`/conservazione/pacchetti/${p3.id}`)
    await expect(page.getByTestId('pd-stato')).toContainText('Errore di versamento', {
      timeout: ATTESA_SERVER,
    })
    await expect(page.getByTestId('pd-bloccato')).toBeVisible()
    await expect(page.getByTestId('pd-riprova')).toHaveCount(0)
    expect(
      (await chiama('POST', `/conservazione/pacchetti/${p3.id}/riprova`, tok.b, {})).stato
    ).toBe(409)
    // L'ADMIN lo chiude con SORGENTE_ALTERATA (la sorgente e` davvero alterata).
    const annullato = await chiama('POST', `/conservazione/pacchetti/${p3.id}/annulla`, tok.b, {
      motivo: 'SORGENTE_ALTERATA',
    })
    expect(annullato.stato).toBe(200)
  })

  // ------------------------------------------------------------------------------------------------
  // Azienda C: invariante dell'ambiente (cambio TEST -> PRODUZIONE con pacchetti in piu' stati)
  // ------------------------------------------------------------------------------------------------

  test('C: cambio ambiente TEST -> PRODUZIONE — niente DA_VERSARE nel vecchio ambiente, gli altri stati restano e PRODUZIONE riparte da v1', async () => {
    test.setTimeout(14 * 60_000)
    tok.c = await tokenAzienda(aziendaC, 'admin')
    await creaConfigurazione(tok.c, idArchivio(UNICO, '1'), { onboardingCompleto: true })
    await verificaEAttiva(tok.c)

    // RIFIUTATO (archivio `1`)
    await creaFirConcluso(owner, tok.c, aziendaC.tenantId, anagC)
    expect((await preparaOra(tok.c)).creati).toBe(1)
    await attendiPacchetti(
      tok.c,
      e => e.some(p => p.stato === 'RIFIUTATO'),
      'un pacchetto RIFIUTATO',
      ATTESA_JOB_MS
    )

    // INCERTO (archivio `4`: il versamento va in timeout e la ricerca non lo trova)
    await cambiaConfigurazione(tok.c, { idArchivio: idArchivio(UNICO, '4') })
    await verificaEAttiva(tok.c)
    await creaFirConcluso(owner, tok.c, aziendaC.tenantId, anagC)
    expect((await preparaOra(tok.c)).creati).toBe(1)
    await attendiPacchetti(
      tok.c,
      e => e.some(p => p.stato === 'INCERTO'),
      'un pacchetto INCERTO',
      ATTESA_JOB_MS
    )

    // VERSATO (archivio `0`)
    await cambiaConfigurazione(tok.c, { idArchivio: idArchivio(UNICO, '0') })
    await verificaEAttiva(tok.c)
    const cVersato = await creaFirConcluso(owner, tok.c, aziendaC.tenantId, anagC)
    expect((await preparaOra(tok.c)).creati).toBe(1)
    await attendiPacchetti(
      tok.c,
      e =>
        e.some(
          p =>
            p.chiaveNaturale.endsWith(cVersato.xfirId) &&
            ['VERSATO', 'CONSERVATO'].includes(p.stato)
        ),
      'il pacchetto del FIR c3 in stato VERSATO',
      ATTESA_JOB_MS
    )

    // DA_VERSARE e ANNULLATO (manuale): due FIR preparati e subito il versamento spento, prima che
    // il cron al minuto li prenda. Se il job fosse piu' rapido si riprova con altri formulari.
    let inAttesa: PacchettoApi[] = []
    let daAnnullare: FirConcluso | null = null
    for (let tentativo = 0; tentativo < 4 && inAttesa.length < 2; tentativo++) {
      const x = await creaFirConcluso(owner, tok.c, aziendaC.tenantId, anagC)
      const y = await creaFirConcluso(owner, tok.c, aziendaC.tenantId, anagC)
      await preparaOra(tok.c)
      await spegniVersamento(tok.c)
      const px = (await pacchettoDi(tok.c, x.firId, x.xfirId))[0]
      const py = (await pacchettoDi(tok.c, y.firId, y.xfirId))[0]
      inAttesa = [px, py].filter(p => p?.stato === 'DA_VERSARE')
      if (inAttesa.length < 2) {
        // Il job li ha gia' presi: si riaccende e si riparte da formulari nuovi.
        await verificaEAttiva(tok.c)
        continue
      }
      daAnnullare = y
    }
    expect(inAttesa, 'due pacchetti DA_VERSARE con il versamento spento').toHaveLength(2)
    const daTenere = inAttesa.find(p => !p.chiaveNaturale.endsWith(daAnnullare!.xfirId))!
    const daAnnullarePk = inAttesa.find(p => p.chiaveNaturale.endsWith(daAnnullare!.xfirId))!
    const manuale = await chiama(
      'POST',
      `/conservazione/pacchetti/${daAnnullarePk.id}/annulla`,
      tok.c,
      { motivo: 'MANUALE', nota: 'Annullato dall`e2e' }
    )
    expect(manuale.stato).toBe(200)

    // Fotografia di TUTTO il vecchio ambiente, subito prima del cambio.
    const prima = (await elencoPacchetti(tok.c, '&ambiente=TEST')).map(p => ({
      id: p.id,
      stato: p.stato,
    }))
    const statiPrima = new Set(prima.map(p => p.stato))
    for (const atteso of ['DA_VERSARE', 'ANNULLATO', 'RIFIUTATO', 'INCERTO'] as const) {
      expect(statiPrima, `stato ${atteso} presente prima del cambio`).toContain(atteso)
    }
    expect(['VERSATO', 'CONSERVATO'].some(s => statiPrima.has(s as never))).toBe(true)

    // --- Cambio ambiente: i DA_VERSARE del vecchio ambiente passano ad ANNULLATO (CAMBIO_AMBIENTE).
    const cambio = await cambiaConfigurazione(tok.c, { ambiente: 'PRODUZIONE' })
    expect(cambio.pacchettiAnnullati).toBe(1)
    const dopo = await elencoPacchetti(tok.c, '&ambiente=TEST')
    expect(
      dopo.filter(p => p.stato === 'DA_VERSARE'),
      'nessun DA_VERSARE nel vecchio ambiente'
    ).toEqual([])
    const tenuto = dopo.find(p => p.id === daTenere.id)!
    expect(tenuto.stato).toBe('ANNULLATO')
    expect(tenuto.motivoAnnullamento).toBe('CAMBIO_AMBIENTE')
    // Tutti gli altri restano esattamente dove erano: nessun pacchetto cambia stato ne' ambiente.
    for (const p of prima.filter(x => x.id !== daTenere.id)) {
      const ora = dopo.find(x => x.id === p.id)
      expect(ora?.stato, `pacchetto ${p.id} (era ${p.stato})`).toBe(p.stato)
      expect(ora?.ambiente).toBe('TEST')
    }
    // Lo stesso dalla riga di database (l'invariante e' del dato, non della lista).
    const [conto] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM pacchetti_conservazione
        WHERE tenant_id = $1::uuid AND ambiente = 'TEST' AND stato = 'DA_VERSARE'`,
      aziendaC.tenantId
    )
    expect(conto.n).toBe(0)

    // --- Nuovo ambiente: verifica, accensione e preparazione. Tutti i formulari (anche quelli rifiutati,
    // incerti o annullati in TEST) ripartono dalla versione 1: TEST non blocca PRODUZIONE.
    await verificaEAttiva(tok.c)
    const totaleFir = (
      await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM fir_xfir_rentri WHERE tenant_id = $1::uuid`,
        aziendaC.tenantId
      )
    )[0].n
    const prep = await preparaOra(tok.c)
    expect(prep.creati).toBe(totaleFir)
    const inProduzione = await elencoPacchetti(tok.c, '&ambiente=PRODUZIONE')
    expect(inProduzione).toHaveLength(totaleFir)
    for (const p of inProduzione) {
      expect(p.versione, 'PRODUZIONE riparte da v1').toBe(1)
      expect(p.sostituisceId, 'la catena delle versioni non attraversa gli ambienti').toBeNull()
    }

    // Il job versa in PRODUZIONE (archivio `0`) e non tocca il vecchio ambiente.
    await attendiPacchetti(
      tok.c,
      e =>
        e.filter(p => p.ambiente === 'PRODUZIONE').length === totaleFir &&
        e
          .filter(p => p.ambiente === 'PRODUZIONE')
          .every(p => p.stato === 'VERSATO' || p.stato === 'CONSERVATO'),
      'tutti i pacchetti di PRODUZIONE versati',
      ATTESA_JOB_MS
    )
    const dopoIlGiro = await elencoPacchetti(tok.c, '&ambiente=TEST')
    expect(dopoIlGiro.map(p => [p.id, p.stato])).toEqual(dopo.map(p => [p.id, p.stato]))
    const [conto2] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM pacchetti_conservazione
        WHERE tenant_id = $1::uuid AND ambiente = 'TEST' AND stato = 'DA_VERSARE'`,
      aziendaC.tenantId
    )
    expect(conto2.n).toBe(0)
  })

  // ------------------------------------------------------------------------------------------------
  // Azienda A: «Conservato» e rapporto (richiede due giri del cron di riconciliazione)
  // ------------------------------------------------------------------------------------------------

  test('A: dopo la riconciliazione il badge e` «Conservato» e il rapporto del conservatore si scarica', async () => {
    test.setTimeout(ATTESA_CONSERVATO_MS + 3 * 60_000)
    const page = pageA
    await expect(async () => {
      await page.goto('/conservazione/pacchetti')
      // La sessione puo' scadere in una pausa lunga (macchina in sospensione, Redis svuotato): si rientra.
      if (page.url().includes('/login')) {
        tok.a = await new FatturazionePage(page).accedi(aziendaA, 'admin')
        await page.goto('/conservazione/pacchetti')
      }
      await expect(riga(page, firA.firId).getByTestId('pk-stato')).toContainText('Conservato', {
        timeout: 5_000,
      })
    }).toPass({ timeout: ATTESA_CONSERVATO_MS, intervals: [5_000, 10_000, 20_000] })

    // Dopo ~20 minuti il token dell'ADMIN e' scaduto (la UI lo rinnova da sola): per le letture API si usa
    // un login fresco del VIEWER, che puo' leggere dettaglio e rapporto e non invalida la sessione dell'ADMIN.
    const lettura = await tokenAzienda(aziendaA, 'viewer')
    const dett = await dettaglioPacchetto(lettura, pacchettoA.id)
    expect(dett.stato).toBe('CONSERVATO')
    expect(dett.rapportoPresente).toBe(true)
    expect(dett.rapportoCorrisponde).toBe(true)

    await riga(page, firA.firId).getByTestId('pk-apri').click()
    await expect(page.getByTestId('pd-stato')).toContainText('Conservato', {
      timeout: ATTESA_SERVER,
    })
    await expect(page.getByTestId('pd-rapporto-non-corrisponde')).toHaveCount(0)
    await expect(page.getByTestId('pd-riprova')).toHaveCount(0)

    const download = page.waitForEvent('download', { timeout: 30_000 })
    await page.getByTestId('pd-scarica-rapporto').click()
    const file = await download
    expect(file.suggestedFilename()).toMatch(/\.xml$/i)
    const percorso = await file.path()
    const byte = await readFile(percorso)
    // Il rapporto del fake elenca nome file e impronta dei documenti presi in carico.
    expect(byte.toString('utf8')).toContain(`sha256="${firA.sha256}"`)
    // E' lo stesso file che l'API serve, con la stessa impronta.
    const api = await scaricaAllegato(lettura, pacchettoA.id, 'rapporto')
    expect(api.stato).toBe(200)
    expect(api.byte.equals(byte)).toBe(true)
  })
})
