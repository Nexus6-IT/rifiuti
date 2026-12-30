import { test, expect, type Locator, type Page } from '@playwright/test'
import {
  accediUiComeAzienda,
  assicuraDbLocale,
  clientDbLocale,
  creaAziendaDiTest,
  eliminaAziendaDiTest,
  MOTIVO_DB_NON_LOCALE,
  saltaSeDbNonLocale,
  tokenAzienda,
  type AziendaDiTest,
} from '../../utils/azienda-di-test'
import { ATTESA_SERVER, attendiRisposta } from '../../utils/attese'
import { eseguiAzioneRiga } from '../../utils/azioni-riga'
import { scriviData } from '../../utils/campo-data'
import {
  creaAutista,
  creaMezzo,
  creaProduttoriSullaMappa,
  isolaDallEsterno,
  type AutistaDiTest,
  type MezzoDiTest,
} from '../../utils/giri-api'
import { giornoItaliano } from '../../utils/legami-api'
import { testoPdf } from '../../utils/pdf'
import {
  creaAnagraficheRitiri,
  creaRitiri,
  eliminaAnagraficheRitiri,
  leggiRitiro,
  type AnagraficaCreata,
  type AnagraficheRitiri,
  type OpzioniRitiro,
  type SoggettoRitiro,
} from '../../utils/ritiri-api'

/**
 * E2E UI — Pianificazione dei giri (`/ritiri/giri`), con il server vero.
 *
 * Scenari, ognuno su un giorno suo:
 *   1. proponi → sposta una tappa con «Sposta in…» → conferma → distinta del giorno;
 *   2. il mezzo cambiato a mano nei Ritiri blocca il ritiro nella proposta seguente;
 *   3. giro di soli ritiri assegnati a mano, senza autista: l'autista scelto nella pagina si salva;
 *   4. un ritiro arrivato dopo la proposta: 409, la pagina ripropone da sola e si puo' confermare;
 *   5. primo giorno: trasportatore senza mezzi, poi senza autisti, conferma senza alcun giro e
 *      punto del deposito raggiunto da «Zone e depositi».
 *
 * Nessuna chiamata esterna: le coordinate si mettono a mano, le tessere della mappa sono intercettate.
 * Un'azienda PROFESSIONAL dedicata creata in `beforeAll`; pulizia per id esatti in `afterAll`.
 */

const db = clientDbLocale()

const CER_PERICOLOSO = '15 01 10*'

let pro: AziendaDiTest
let anagrafiche: AnagraficheRitiri
let produttori: SoggettoRitiro[]
let mezzo: MezzoDiTest
let mezzoAdr: MezzoDiTest
let autista: AutistaDiTest
let autistaAdr: AutistaDiTest
const anagraficheCreate: AnagraficaCreata[] = []

async function tokenDellaPagina(page: Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem('accessToken'))
  expect(token, 'token di sessione nella pagina').toBeTruthy()
  return token!
}

/** Un ritiro del produttore `i`; restituisce l'id. */
async function ritiroDa(token: string, i: number, o: OpzioniRitiro): Promise<string> {
  const [r] = await creaRitiri(token, { ...anagrafiche, produttore: produttori[i] }, o)
  return r.id
}

const colonna = (page: Page, m: MezzoDiTest): Locator => page.getByTestId(`pg-giro-${m.id}`)
const tappa = (dove: Page | Locator, ritiroId: string): Locator =>
  dove.getByTestId(`pg-tappa-${ritiroId}`)
const sceltaAutista = (page: Page, m: MezzoDiTest): Locator =>
  page.getByTestId(`pg-autista-${m.id}`)

/** Id dei ritiri di una colonna, nell'ordine di passaggio. */
const tappeDi = (col: Locator): Promise<string[]> =>
  col.locator('[data-ritiro]').evaluateAll(els => els.map(e => e.getAttribute('data-ritiro') ?? ''))

/** Apre la pagina sul giorno e chiede la proposta. */
async function proponi(page: Page, data: string): Promise<void> {
  await page.goto(`/ritiri/giri?data=${data}`)
  await attendiRisposta(page, () => page.getByTestId('pg-proponi').click(), {
    metodo: 'POST',
    percorso: '/giri/proposta',
  })
}

/** Esegue una correzione e attende il ricalcolo del server. */
const correggi = (page: Page, azione: () => Promise<unknown>) =>
  attendiRisposta(page, async () => void (await azione()), {
    metodo: 'POST',
    percorso: '/giri/valuta',
  })

async function conferma(page: Page): Promise<void> {
  await attendiRisposta(page, () => page.getByTestId('pg-conferma').click(), {
    metodo: 'POST',
    percorso: '/giri/conferma',
  })
  await expect(page.getByTestId('pg-messaggio')).toContainText('Giri confermati')
}

/** Il PDF spezza le parole sui trattini: i testi si confrontano senza spazi. */
const senzaSpazi = (s: string): string => s.replace(/\s+/g, '')

/** Testo, senza spazi, della distinta scaricata dai Ritiri per giorno, mezzo e autista. */
async function distinta(
  page: Page,
  data: string,
  m: MezzoDiTest,
  a: AutistaDiTest
): Promise<string> {
  await page.goto('/ritiri')
  await page.getByTestId('ri-distinta').click()
  await scriviData(page, page.getByTestId('di-data'), data)
  await page.getByTestId('di-mezzo').selectOption({ label: m.targa })
  await page.getByTestId('di-autista').selectOption({ label: a.etichetta })
  const r = await attendiRisposta(page, () => page.getByTestId('di-scarica').click(), {
    metodo: 'GET',
    percorso: '/ritiri/distinta.pdf',
  })
  return senzaSpazi(testoPdf(await r.body()))
}

test.describe('Pianificazione dei giri', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 })
  test.skip(saltaSeDbNonLocale(db), MOTIVO_DB_NON_LOCALE)

  test.beforeAll(async () => {
    assicuraDbLocale(db)
    pro = await creaAziendaDiTest(db, 'giri', 'PROFESSIONAL')
    const token = await tokenAzienda(pro, 'admin')
    anagrafiche = await creaAnagraficheRitiri(token, anagraficheCreate)
    produttori = await creaProduttoriSullaMappa(token, anagrafiche, anagraficheCreate)
    const trasportatoreId = anagrafiche.trasportatore.id
    // Portata scelta perche' quattro ritiri da 400 kg vogliano due mezzi, e tre stiano in uno.
    mezzo = await creaMezzo(token, {
      targa: 'GG100AA',
      trasportatoreId,
      portataKg: 1300,
      adr: false,
    })
    mezzoAdr = await creaMezzo(token, {
      targa: 'GG200BB',
      trasportatoreId,
      portataKg: 1300,
      adr: true,
    })
    autista = await creaAutista(token, {
      nome: 'Aldo',
      cognome: 'Bianchi',
      trasportatoreId,
      adrScadenza: null,
    })
    autistaAdr = await creaAutista(token, {
      nome: 'Carla',
      cognome: 'Verdi',
      trasportatoreId,
      adrScadenza: giornoItaliano(365),
    })
  })

  test.afterAll(async () => {
    if (!db) return
    const problemi: string[] = []
    try {
      if (pro) {
        // Ordine imposto dalle chiavi esterne: ritiri → mezzi e autisti → anagrafiche → azienda.
        const { tenantId } = pro
        await db.ritiro.deleteMany({ where: { tenantId } })
        await db.automezzo.deleteMany({ where: { tenantId } })
        await db.autista.deleteMany({ where: { tenantId } })
        const token = await tokenAzienda(pro, 'admin')
        problemi.push(...(await eliminaAnagraficheRitiri(token, anagraficheCreate)))
        problemi.push(...(await eliminaAziendaDiTest(db, pro)))
      }
      expect(problemi, 'pulizia dei dati creati dallo spec').toEqual([])
    } finally {
      await db.$disconnect()
    }
  })

  test('proponi, sposta una tappa, conferma: la distinta riporta mezzo, autista e ordine', async ({
    page,
  }) => {
    const tessere = await isolaDallEsterno(page)
    await accediUiComeAzienda(page, pro, 'admin')
    const token = await tokenDellaPagina(page)
    const data = giornoItaliano(1)
    const comune = { data, quantitaPresunta: '400.00' }
    const adr = await ritiroDa(token, 0, { ...comune, cerCode: CER_PERICOLOSO })
    const ids = [adr]
    for (const i of [1, 2, 3]) ids.push(await ritiroDa(token, i, comune))

    await proponi(page, data)
    await expect(page.locator('[data-testid^="pg-giro-"]')).toHaveCount(2)
    const prima = await tappeDi(colonna(page, mezzo))
    const nelGiroAdr = await tappeDi(colonna(page, mezzoAdr))
    expect([...prima, ...nelGiroAdr].sort(), 'ogni ritiro in un giro').toEqual([...ids].sort())
    expect(nelGiroAdr, 'il pericoloso sul mezzo ADR').toContain(adr)
    await expect(sceltaAutista(page, mezzoAdr)).toHaveValue(autistaAdr.id)
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autista.id)
    // La mappa e' viva: tessere chieste (e intercettate).
    await expect.poll(() => tessere.length).toBeGreaterThan(0)

    // La proposta non scrive.
    expect((await leggiRitiro(token, ids[1])).ordineGiro).toBeNull()

    const spostato = nelGiroAdr.find(id => id !== adr) ?? ''
    expect(spostato, 'nel giro ADR c’è anche un ritiro non pericoloso da spostare').not.toBe('')
    const produttore = produttori[ids.indexOf(spostato)].ragioneSociale
    await page.getByTestId(`pg-sposta-${spostato}`).click()
    await correggi(page, () =>
      page.getByRole('menuitem', { name: `Giro ${mezzo.targa}`, exact: true }).click()
    )
    const ordine = prima.length + 1
    await expect(tappa(colonna(page, mezzo), spostato).locator('.numero')).toHaveText(
      String(ordine)
    )
    expect(await tappeDi(colonna(page, mezzo))).toEqual([...prima, spostato])
    await expect(tappa(colonna(page, mezzoAdr), spostato)).toHaveCount(0)

    await conferma(page)

    const testo = await distinta(page, data, mezzo, autista)
    expect(testo).toContain(`Mezzo:${mezzo.targa}`)
    expect(testo).toContain(senzaSpazi(`Autista:${autista.etichetta}`))
    expect(testo, 'numero d’ordine accanto al produttore').toContain(
      senzaSpazi(`${ordine}${produttore}`)
    )
    expect(testo, 'il ritiro ADR sta sull’altro mezzo').not.toContain(
      senzaSpazi(produttori[0].ragioneSociale)
    )

    // Assegnati dalla proposta, non a mano: nessun lucchetto.
    await page.goto('/ritiri')
    for (const id of ids) {
      await expect(page.getByTestId(`ri-riga-${id}`)).toBeVisible({ timeout: ATTESA_SERVER })
      await expect(page.getByTestId(`ri-bloccato-${id}`)).toHaveCount(0)
    }
  })

  test('mezzo cambiato a mano nei ritiri: la nuova proposta lo tiene bloccato su quel mezzo', async ({
    page,
  }) => {
    await isolaDallEsterno(page)
    await accediUiComeAzienda(page, pro, 'admin')
    const token = await tokenDellaPagina(page)
    const data = giornoItaliano(2)
    const id = await ritiroDa(token, 0, { data })

    // Da solo il ritiro andrebbe sul mezzo senza ADR: il blocco si vede perche' poi cambia mezzo.
    await proponi(page, data)
    await expect(tappa(colonna(page, mezzo), id)).toBeVisible()

    await page.goto('/ritiri')
    // L'azione principale si cerca subito sulla riga: prima la riga deve esserci.
    const riga = page.getByTestId(`ri-riga-${id}`)
    await expect(riga).toBeVisible({ timeout: ATTESA_SERVER })
    await eseguiAzioneRiga(page, riga, /^Modifica/)
    await page.getByTestId('rd-automezzo').selectOption({ label: mezzoAdr.targa })
    await attendiRisposta(page, () => page.getByTestId('rd-salva').click(), {
      metodo: 'PUT',
      percorso: `/ritiri/${id}`,
    })
    await expect(page.getByTestId(`ri-bloccato-${id}`)).toBeVisible({ timeout: ATTESA_SERVER })

    await proponi(page, data)
    const bloccata = tappa(colonna(page, mezzoAdr), id)
    await expect(bloccata).toContainText('Bloccato a mano')
    await expect(page.getByTestId(`pg-sposta-${id}`)).toHaveCount(0)
    await expect(colonna(page, mezzo)).toHaveCount(0)
  })

  test('giro di soli ritiri assegnati a mano, senza autista: l’autista scelto arriva in distinta', async ({
    page,
  }) => {
    await isolaDallEsterno(page)
    await accediUiComeAzienda(page, pro, 'admin')
    const token = await tokenDellaPagina(page)
    const data = giornoItaliano(3)
    const ids = [
      await ritiroDa(token, 1, { data, automezzoId: mezzo.id }),
      await ritiroDa(token, 2, { data, automezzoId: mezzo.id }),
    ]

    await proponi(page, data)
    expect((await tappeDi(colonna(page, mezzo))).sort()).toEqual([...ids].sort())
    // La proposta suggerisce l'autista senza ADR: l'ufficio ne sceglie un altro.
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autista.id)
    await correggi(page, () => sceltaAutista(page, mezzo).selectOption(autistaAdr.id))
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autistaAdr.id)
    const ordine = await tappeDi(colonna(page, mezzo))
    await conferma(page)

    const testo = await distinta(page, data, mezzo, autistaAdr)
    expect(testo).toContain(senzaSpazi(`Autista:${autistaAdr.etichetta}`))
    for (const [i, id] of ordine.entries()) {
      const { ragioneSociale } = produttori[ids.indexOf(id) + 1]
      expect(testo).toContain(senzaSpazi(`${i + 1}${ragioneSociale}`))
    }

    // Restano assegnati a mano, e ora l'autista e' salvato: la pagina non lo fa piu' cambiare.
    await proponi(page, data)
    await expect(tappa(colonna(page, mezzo), ids[0])).toContainText('Bloccato a mano')
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autistaAdr.id)
    await expect(sceltaAutista(page, mezzo)).toBeDisabled()
  })

  test('ritiro arrivato dopo la proposta: 409, la pagina ripropone e la conferma riesce', async ({
    page,
  }) => {
    await isolaDallEsterno(page)
    await accediUiComeAzienda(page, pro, 'admin')
    const token = await tokenDellaPagina(page)
    const data = giornoItaliano(4)
    const primo = await ritiroDa(token, 1, { data })

    await proponi(page, data)
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autista.id)
    // Una scelta dell'ufficio che la nuova proposta deve mantenere.
    await correggi(page, () => page.getByTestId(`pg-escludi-${mezzo.id}`).click())
    await correggi(page, () => sceltaAutista(page, mezzo).selectOption(autistaAdr.id))

    const secondo = await ritiroDa(token, 2, { data })
    const nuovaProposta = page.waitForResponse(
      r => r.url().includes('/giri/proposta') && r.request().method() === 'POST',
      { timeout: ATTESA_SERVER }
    )
    await attendiRisposta(page, () => page.getByTestId('pg-conferma').click(), {
      metodo: 'POST',
      percorso: '/giri/conferma',
      stato: [409],
    })
    expect((await nuovaProposta).ok()).toBe(true)
    await expect(page.getByTestId('pg-messaggio')).toContainText('sono cambiati nel frattempo')
    expect((await leggiRitiro(token, primo)).ordineGiro, 'il 409 non scrive niente').toBeNull()

    await expect(tappa(page, secondo)).toBeVisible()
    expect((await tappeDi(colonna(page, mezzo))).sort()).toEqual([primo, secondo].sort())
    await expect(page.getByTestId(`pg-riammetti-${autista.id}`)).toBeVisible()
    await expect(sceltaAutista(page, mezzo)).toHaveValue(autistaAdr.id)

    await conferma(page)
    const ordini = [await leggiRitiro(token, primo), await leggiRitiro(token, secondo)]
    expect(ordini.map(r => r.ordineGiro).sort()).toEqual([1, 2])
  })

  test('primo giorno: testi e link portano a mezzi, autisti e punto del deposito', async ({
    page,
  }) => {
    await isolaDallEsterno(page)
    await accediUiComeAzienda(page, pro, 'admin')
    const token = await tokenDellaPagina(page)
    const data = giornoItaliano(5)
    // Un trasportatore appena registrato, senza mezzi ne' autisti.
    const { trasportatore } = await creaAnagraficheRitiri(token, anagraficheCreate)
    const [{ id }] = await creaRitiri(
      token,
      { ...anagrafiche, produttore: produttori[0], trasportatore },
      { data }
    )

    await proponi(page, data)
    await expect(page.getByTestId('pg-vuota')).toContainText('Nessun ritiro da mettere nei giri')
    const terzi = page.getByTestId('pg-terzi')
    await expect(terzi).toContainText(trasportatore.ragioneSociale)
    await expect(terzi).toContainText('se è la tua azienda, aggiungi i mezzi in Mezzi')
    await terzi.getByRole('link', { name: 'Mezzi', exact: true }).click()
    await expect(page).toHaveURL(/\/ritiri\/mezzi$/)

    // Con un mezzo ma senza autisti il ritiro resta fuori, e la pagina dice dove rimediare.
    await creaMezzo(token, {
      targa: 'GG300CC',
      trasportatoreId: trasportatore.id,
      portataKg: 1300,
      adr: false,
    })
    await proponi(page, data)
    const fuori = tappa(page.getByTestId('pg-fuori'), id)
    await expect(fuori).toContainText('Nessun mezzo o autista libero')
    await expect(fuori.getByRole('link', { name: 'Mezzi', exact: true })).toBeVisible()
    await expect(fuori.getByRole('link', { name: 'Autisti', exact: true })).toHaveAttribute(
      'href',
      '/autisti'
    )

    await page.getByTestId('pg-conferma').click()
    await expect(
      page.getByRole('dialog').filter({ hasText: 'Confermare senza giri?' })
    ).toContainText('1 ritiro resta senza mezzo')
    await attendiRisposta(
      page,
      () => page.getByTestId('pg-scarta-conferma').getByRole('button').click(),
      { metodo: 'POST', percorso: '/giri/conferma' }
    )
    await expect(page.getByTestId('pg-messaggio')).toContainText('Nessun giro')
    await expect(page.getByTestId('pg-messaggio')).toContainText('1 ritiro lasciato senza mezzo')

    await page.goto('/ritiri/impostazioni-giri')
    await page.getByTestId(`ig-punto-${trasportatore.id}`).click()
    await expect(page.getByTestId('cs-titolo')).toContainText(trasportatore.ragioneSociale, {
      timeout: ATTESA_SERVER,
    })
  })
})
