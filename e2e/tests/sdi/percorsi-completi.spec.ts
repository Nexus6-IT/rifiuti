import { test, expect, type Browser, type Page } from '@playwright/test'
import type { PrismaClient } from '@prisma/client'
import {
  assicuraDbLocale,
  clientDbLocale,
  MOTIVO_DB_NON_LOCALE,
  saltaSeDbNonLocale,
  tokenAzienda,
  type AziendaDiTest,
} from '../../utils/azienda-di-test'
import { pulisciCreati, type Creato } from '../../utils/legami-api'
import { dettaglioDocumento } from '../../utils/fatturazione-api'
import { FatturazionePage } from '../../pages/fatturazione.page'
import { ATTESA_SERVER, attendiRisposta } from '../../utils/attese'
import {
  accodaInvio,
  attendiStatoSdi,
  notificheDi,
  progressivo,
  trasmissioniDi,
  consegnaNotifica,
  emettiDefinitiva,
  impostaPartitaIvaCliente,
  partitaIvaConCifra,
  preparaPercorsoSdi,
  type PercorsoSdi,
} from '../../utils/sdi-percorsi'

/**
 * E2E dei tre percorsi SDI completi (4.5f T3) col provider `fake` in-process, uno per describe, ognuno
 * su un'azienda propria (ENTERPRISE, configurazione SDI `fake` verificata, invio acceso):
 *  1. definitiva -> invio -> ricevuta di consegna (RC) -> «Consegnata»;
 *  2. fattura alla PA (FPA12) -> RC + esito committente EC01 -> «Accettata»;
 *  3. scarto NS -> «Annulla e rifattura» -> nuova definitiva col numero successivo -> invio -> RC.
 *
 * I dati si preparano via API; l'azione sotto prova (invio dal dialog, annullo dal dettaglio) e
 * cio` che l'utente vede (badge, cronologia, esito fiscale) passano dalla UI. Le ricevute arrivano dal
 * webhook firmato (e2e/utils/sdi-percorsi.ts), come le consegnerebbe il provider.
 *
 * Il backend dell'e2e gira con `SDI_INVII_ATTIVI=true` (solo l'ambiente di collaudo; in produzione
 * l'interruttore e` spento) e `SDI_CREDENTIAL_ENC_KEY` valorizzata (vedi la CI). Il job d'invio e`
 * un cron al minuto e l'inbox degli eventi gira ogni 30 secondi: le attese sono sui badge, mai a
 * tempo fisso. Documenti e movimenti sono immutabili e restano, riconoscibili dall'azienda col
 * prefisso della run; anagrafiche e listino si ripuliscono per id esatti in `afterAll`.
 */

const db = clientDbLocale()

const ATTESA_INVIO = 150_000
const ATTESA_INBOX = 120_000
// Il caso peggiore del terzo test del percorso 3 somma preparazione, attesa dell'invio (cron al minuto)
// e attesa dell'inbox (job ogni 30 s): margine largo per il runner lento.
const TIMEOUT_TEST = 420_000

interface Contesto {
  owner: PrismaClient
  azienda: AziendaDiTest
  percorso: PercorsoSdi
  creati: Creato[]
  page: Page
  fp: FatturazionePage
}

async function apri(browser: Browser, p: PercorsoSdi) {
  const page = await (await browser.newContext()).newPage()
  const fp = new FatturazionePage(page)
  p.tok.admin = await fp.accedi(p.azienda, 'admin')
  return { page, fp }
}

/**
 * Pulizia a fine describe, anche se `beforeAll` e' fallito a meta': l'azienda si registra in `c.azienda`
 * appena creata, il token si rifa con un dev-login (quello del test puo' non esserci ancora).
 */
async function chiudi(c: Partial<Contesto>) {
  try {
    if (c.azienda && c.owner) {
      await c.owner.$executeRawUnsafe(
        `UPDATE impostazioni_fatturazione SET definitive_attive = false WHERE tenant_id = $1::uuid`,
        c.azienda.tenantId
      )
      if ((c.creati ?? []).length > 0) {
        const token = await tokenAzienda(c.azienda, 'admin')
        const errori = await pulisciCreati(token, c.creati ?? [])
        if (errori.length > 0) console.warn(`[pulizia percorsi-sdi] ${errori.join('; ')}`)
      }
    }
  } finally {
    await c.page?.context().close()
  }
}

/**
 * Invio dal dialog della lista documenti (azione sotto prova); attende la risposta 202. In SANDBOX il
 * primo clic riceve 409 e il dialog chiede la conferma; in PRODUZIONE l'invio parte subito.
 */
async function inviaDallaLista(
  page: Page,
  fp: FatturazionePage,
  documentoId: string,
  sandbox = true
) {
  await page.goto('/fatturazione/documenti')
  await expect(page.getByTestId(`documento-${documentoId}`)).toBeVisible({ timeout: ATTESA_SERVER })
  await page.getByTestId(`dl-sel-${documentoId}`).click()
  await fp.bottone('dl-invia-sdi').click()
  if (sandbox) {
    await attendiRisposta(page, () => fp.bottone('invio-sdi-ok').click(), {
      metodo: 'POST',
      percorso: /^\/documenti-fattura\/invio-sdi$/,
      stato: [409],
    })
    await page.getByTestId('invio-sdi-conferma-sandbox').click()
  }
  await attendiRisposta(page, () => fp.bottone('invio-sdi-ok').click(), {
    metodo: 'POST',
    percorso: /^\/documenti-fattura\/invio-sdi$/,
    stato: [202],
  })
  await expect(page.getByTestId('invio-sdi-esito')).toContainText('1 documento accodato')
  await fp.bottone('invio-sdi-chiudi').click()
}

/** Attende che il job d'invio abbia spedito: il badge della riga passa a «Inviata» (o oltre). */
async function attendiInviata(page: Page, documentoId: string, owner: PrismaClient) {
  await page.goto('/fatturazione/documenti')
  const riga = page.getByTestId(`documento-${documentoId}`)
  await expect(riga.getByTestId('dl-sdi').locator('[data-stato-sdi]')).toHaveAttribute(
    'data-stato-sdi',
    /^(INVIATA|CONSEGNATA)$/,
    { timeout: ATTESA_INVIO }
  )
  const ts = await trasmissioniDi(owner, documentoId)
  const t = ts[ts.length - 1]
  expect(t.id_provider ?? '').toMatch(/^fake-/)
  return t.id_provider as string
}

test.describe('Percorsi SDI completi (provider fake)', () => {
  // Fuori dalla CI senza database locale si salta; in CI e' un errore (assicuraDbLocale nei beforeAll).
  test.skip(saltaSeDbNonLocale(db), MOTIVO_DB_NON_LOCALE)
  test.setTimeout(TIMEOUT_TEST)
  test.afterAll(async () => {
    await db?.$disconnect()
  })

  test.describe('1. definitiva -> invio -> ricevuta di consegna', () => {
    test.describe.configure({ mode: 'serial' })
    const c: Partial<Contesto> = { creati: [] }
    let documentoId = ''
    let idProvider = ''

    test.beforeAll(async ({ browser }) => {
      assicuraDbLocale(db)
      c.owner = db
      c.percorso = await preparaPercorsoSdi(
        c.owner,
        c.creati!,
        {
          titolo: 'Percorso RC',
          cifra: '09',
        },
        a => (c.azienda = a)
      )
      documentoId = (await emettiDefinitiva(c.percorso)).id
      Object.assign(c, await apri(browser, c.percorso))
    })
    test.afterAll(async () => {
      await chiudi(c)
    })

    test('invio dalla lista: il documento diventa emesso e il badge passa a «Inviata»', async () => {
      const { page, fp, owner } = c as Contesto
      await page.goto('/fatturazione/documenti')
      await expect(page.getByTestId(`documento-${documentoId}`).getByTestId('dl-sdi')).toHaveText(
        '—'
      )
      await inviaDallaLista(page, fp, documentoId)
      const emesso = await owner.$queryRawUnsafe<{ emesso_il: Date | null }[]>(
        `SELECT emesso_il FROM documenti_fattura WHERE id = $1::uuid`,
        documentoId
      )
      expect(emesso[0].emesso_il, 'l`invio emette il documento').not.toBeNull()
      idProvider = await attendiInviata(page, documentoId, owner)
      expect(await trasmissioniDi(owner, documentoId), 'una trasmissione sola').toHaveLength(1)
    })

    test('la ricevuta di consegna porta lo stato a «Consegnata» con esito fiscale «Fattura emessa»', async () => {
      const { page, owner, percorso } = c as Contesto
      await consegnaNotifica(percorso, idProvider, { tipo: 'RC' })
      await attendiStatoSdi(owner, documentoId, ['CONSEGNATA'], ATTESA_INBOX)
      expect(await trasmissioniDi(owner, documentoId), 'ancora una trasmissione sola').toHaveLength(
        1
      )
      await page.goto('/fatturazione/documenti')
      await expect(
        page.getByTestId(`documento-${documentoId}`).getByTestId('dl-sdi')
      ).toContainText('Consegnata', { timeout: ATTESA_SERVER })
      await page.goto(`/fatturazione/documenti/${documentoId}`)
      await expect(page.getByTestId('sc-stato')).toContainText('Consegnata', {
        timeout: ATTESA_SERVER,
      })
      await expect(page.getByTestId('sc-esito-fiscale')).toContainText('Fattura emessa')
      await expect(page.getByTestId('sc-notifiche')).toContainText('Ricevuta di consegna')
    })
  })

  test.describe('2. fattura alla PA (FPA12) -> RC + esito committente EC01', () => {
    test.describe.configure({ mode: 'serial' })
    const c: Partial<Contesto> = { creati: [] }
    let documentoId = ''
    let idProvider = ''

    test.beforeAll(async ({ browser }) => {
      assicuraDbLocale(db)
      c.owner = db
      c.percorso = await preparaPercorsoSdi(
        c.owner,
        c.creati!,
        {
          titolo: 'Percorso PA',
          cifra: '7',
          codiceDestinatarioPa: 'UFE2E1',
          firmaDalProvider: true,
        },
        a => (c.azienda = a)
      )
      const d = await emettiDefinitiva(c.percorso)
      documentoId = d.id
      Object.assign(c, await apri(browser, c.percorso))
    })
    test.afterAll(async () => {
      await chiudi(c)
    })

    test('il documento e` FPA12 e parte dal dialog: il badge passa a «Inviata»', async () => {
      const { page, fp, owner } = c as Contesto
      const [d] = await owner.$queryRawUnsafe<{ formato: string }[]>(
        `SELECT formato_trasmissione AS formato FROM documenti_fattura WHERE id = $1::uuid`,
        documentoId
      )
      expect(d.formato).toBe('FPA12')
      await inviaDallaLista(page, fp, documentoId)
      idProvider = await attendiInviata(page, documentoId, owner)
      expect(await trasmissioniDi(owner, documentoId), 'una trasmissione sola').toHaveLength(1)
    })

    test('RC poi esito committente EC01: stato «Accettata», «Fattura emessa»', async () => {
      const { page, owner, percorso } = c as Contesto
      await consegnaNotifica(percorso, idProvider, { tipo: 'RC' })
      await consegnaNotifica(percorso, idProvider, { tipo: 'NE', esitoCommittente: 'EC01' })
      await attendiStatoSdi(owner, documentoId, ['ACCETTATA'], ATTESA_INBOX)
      // Le due notifiche sono registrate, con l'esito EC01 sul NE; la trasmissione e' sempre una.
      const notifiche = await notificheDi(owner, documentoId)
      expect(notifiche.map(n => n.tipo).sort()).toEqual(['NE', 'RC'])
      expect(notifiche.find(n => n.tipo === 'NE')?.esito_committente).toBe('EC01')
      expect(notifiche.find(n => n.tipo === 'RC')?.esito_committente).toBeNull()
      expect(await trasmissioniDi(owner, documentoId)).toHaveLength(1)
      await page.goto(`/fatturazione/documenti/${documentoId}`)
      // L'esito del committente porta la trasmissione a «Accettata» (stato finale, dopo la consegna).
      await expect(page.getByTestId('sc-stato')).toContainText('Accettata')
      await expect(page.getByTestId('sc-esito-fiscale')).toContainText('Fattura emessa')
      await expect(page.getByTestId('sc-notifiche')).toContainText('Ricevuta di consegna')
      await expect(page.getByTestId('sc-notifiche')).toContainText('Esito del committente')
      await expect(page.getByTestId('sc-notifiche')).toContainText('Accettata')
    })
  })

  test.describe('3. scarto NS -> annullo e rifattura', () => {
    test.describe.configure({ mode: 'serial' })
    const c: Partial<Contesto> = { creati: [] }
    let primoId = ''
    let primoNumero = ''
    let secondoId = ''
    let idProvider = ''

    test.beforeAll(async ({ browser }) => {
      assicuraDbLocale(db)
      c.owner = db
      c.percorso = await preparaPercorsoSdi(
        c.owner,
        c.creati!,
        {
          titolo: 'Percorso NS',
          cifra: '1',
          ambiente: 'PRODUZIONE',
        },
        a => (c.azienda = a)
      )
      const d = await emettiDefinitiva(c.percorso)
      primoId = d.id
      primoNumero = d.numeroTesto
      Object.assign(c, await apri(browser, c.percorso))
    })
    test.afterAll(async () => {
      await chiudi(c)
    })

    test('invio e notifica di scarto: la trasmissione risulta «Scartata», fattura non emessa', async () => {
      const { page, fp, owner, percorso } = c as Contesto
      await inviaDallaLista(page, fp, primoId, false)
      idProvider = await attendiInviata(page, primoId, owner)
      await consegnaNotifica(percorso, idProvider, { tipo: 'NS', codiciErrore: ['00305'] })
      await attendiStatoSdi(owner, primoId, ['SCARTATA'], ATTESA_INBOX)
      expect(await trasmissioniDi(owner, primoId)).toHaveLength(1)
      const ns = await notificheDi(owner, primoId)
      expect(ns).toHaveLength(1)
      expect(ns[0].tipo).toBe('NS')
      expect(ns[0].codici_errore).toEqual(['00305'])
      await page.goto(`/fatturazione/documenti/${primoId}`)
      await expect(page.getByTestId('sc-stato')).toContainText('Scartata', {
        timeout: ATTESA_SERVER,
      })
      await expect(page.getByTestId('sc-esito-fiscale')).toContainText('Fattura non emessa')
      await expect(page.getByTestId('sc-notifiche')).toContainText('00305')
    })

    test('«Annulla e rifattura»: il documento si annulla, il numero resta consumato', async () => {
      const { page, fp, owner, percorso } = c as Contesto
      await page.goto(`/fatturazione/documenti/${primoId}`)
      await expect(page.getByTestId('dd-annulla')).toBeEnabled({ timeout: ATTESA_SERVER })
      await expect(page.getByTestId('dd-annulla')).toContainText('Annulla e rifattura')
      await page.getByTestId('dd-annulla').click()
      await expect(page.getByTestId('annulla-scarto')).toBeVisible()
      // Motivo precompilato dal sistema: si conferma cosi` com`e`.
      await expect(page.getByTestId('annulla-motivo')).not.toHaveValue('')
      await attendiRisposta(page, () => fp.bottone('annulla-conferma').click(), {
        metodo: 'POST',
        percorso: /\/annulla$/,
        stato: [200, 201],
      })
      await expect(page.getByTestId('dd-annullato')).toBeVisible({ timeout: ATTESA_SERVER })
      await expect(page.getByTestId('dd-stato')).toHaveText('Annullato')
      const annullato = await dettaglioDocumento(percorso.tok.admin, primoId)
      expect(annullato.stato).toBe('ANNULLATO')
      expect(annullato.numeroTesto, 'il numero resta quello del documento annullato').toBe(
        primoNumero
      )
      // L'annullo non tocca la storia dell'invio: la trasmissione resta SCARTATA, una sola.
      expect((await trasmissioniDi(owner, primoId)).map(t => t.stato)).toEqual(['SCARTATA'])
    })

    test('rifattura: nuova definitiva col numero successivo, invio e ricevuta di consegna', async () => {
      const { page, owner, percorso } = c as Contesto
      // Si corregge il dato che aveva causato lo scarto (partita IVA del cliente), poi si rifattura.
      await impostaPartitaIvaCliente(owner, percorso.listino.clienteId, partitaIvaConCifra('09'))
      const nuovo = await emettiDefinitiva(percorso)
      secondoId = nuovo.id
      expect(secondoId).not.toBe(primoId)
      expect(progressivo(nuovo.numeroTesto), 'numero successivo, mai il riuso').toBe(
        progressivo(primoNumero) + 1
      )

      await accodaInvio(percorso.tok.admin, secondoId)
      const idSecondo = await attendiInviata(page, secondoId, owner)
      expect(idSecondo).not.toBe(idProvider)
      expect((await trasmissioniDi(owner, secondoId)).length).toBe(1)
      await consegnaNotifica(percorso, idSecondo, { tipo: 'RC' })
      await attendiStatoSdi(owner, secondoId, ['CONSEGNATA'], ATTESA_INBOX)
      await page.goto(`/fatturazione/documenti/${secondoId}`)
      await expect(page.getByTestId('sc-stato')).toContainText('Consegnata', {
        timeout: ATTESA_SERVER,
      })
      await expect(page.getByTestId('sc-esito-fiscale')).toContainText('Fattura emessa', {
        timeout: ATTESA_SERVER,
      })
      // In tutto due trasmissioni per l'azienda: la scartata e la consegnata, mai una terza.
      const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM trasmissioni_sdi WHERE tenant_id = $1::uuid`,
        percorso.azienda.tenantId
      )
      expect(n).toBe(2)
      expect((await trasmissioniDi(owner, primoId)).map(t => t.stato)).toEqual(['SCARTATA'])
    })
  })
})
