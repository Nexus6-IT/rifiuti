import { test, expect, type Page } from '@playwright/test'
import { loginAndSaveState, skipReason, currentTargetIsProduction } from '../../fixtures/auth'
import { DEV_LOGIN_SUPERADMIN_EMAIL, getApiUrl, hasRoleCredentials } from '../../utils/env'
import { devLoginTokens } from '../../utils/api-client'
import { chiama, chiamaBinario } from '../../utils/legami-api'
import { testoPdf } from '../../utils/pdf'
import { CER_PERICOLOSO } from '../../utils/rentri-dati'
import { impostaGuastoFake, togliGuastoFake } from '../../utils/rentri-fake'
import {
  attendiStatoServizio,
  attendiTuttiOperativi,
  chiudiContinuitaSeAperta,
  leggiElenco,
  RIALLINEAMENTO_CRON_COLLAUDO_MS,
  SONDA_CRON_COLLAUDO_MS,
  leggiStatoEnte,
  statoServizio,
  type ElencoApi,
} from '../../utils/rentri-continuita'
import {
  creaAnagrafiche,
  eliminaAnagrafiche,
  type AnagraficaCreata,
  type Anagrafiche,
} from '../../utils/fir-api'
import { registra } from '../../fixtures/risorse'

/**
 * Continuita' RENTRI (pila 8, K11) contro la fake: ente giu' -> banner rosso -> l'ADMIN accende la continuita' ->
 * FIR cartaceo vidimato (numero dell'ente e QR sul PDF) -> operazioni digitali bloccate -> ente di nuovo su -> banner
 * verde -> l'ADMIN spegne -> elenco di riallineamento. Secondo scenario: ente lento = banner giallo, nessuna proposta.
 *
 * Il rilevamento e' quello vero (sonda su `GET /status` + valutazione con isteresi), non un finto: per non attendere
 * minuti a ogni passaggio il backend del collaudo gira con i cron accorciati e le soglie ridotte
 * (`RENTRI_SONDA_ENTE_ATTIVA=true`, `RENTRI_SONDA_CRON`, `RENTRI_VALUTAZIONE_CRON`, `RENTRI_RIALLINEAMENTO_CRON`,
 * `RENTRI_CONTINUITA_*`; v. il passo «Avvia il backend» di `.gitea/workflows/ci.yml` e
 * `docs/rentri/continuita-runbook.md`). In produzione la sonda e' spenta e valgono i default.
 *
 * La fake tiene UN guasto alla volta e lo stato dell'ente e' globale: i test girano in serie e ogni test, anche se
 * fallisce, toglie il guasto, chiude la continuita' e attende che tutti i servizi tornino operativi (`afterEach`),
 * altrimenti i file successivi della passata troverebbero rotte bloccate (409) o un banner acceso.
 */

/** Il FIR di prova e' emesso con l'azienda di prova come TRASPORTATORE (voce «copia cartacea») e un rifiuto pericoloso. */
const PARTITA_IVA_AZIENDA = '12345678903'

let token = ''
let tokenSuper = ''
const anagraficheCreate: AnagraficaCreata[] = []
let anagrafiche: Anagrafiche | null = null

const banner = (page: Page) => page.getByTestId('stato-ente-banner')

async function tokenDi(page: Page): Promise<string> {
  const t = await page.evaluate(() => localStorage.getItem('accessToken'))
  if (!t) throw new Error('accessToken assente in localStorage dopo il login')
  return t
}

/** Ricarica la pagina e attende il banner della variante indicata (la lettura dello stato avviene all'apertura). */
async function attendiBanner(page: Page, variante: string): Promise<void> {
  await page.reload()
  await expect(banner(page)).toHaveAttribute('data-variante', variante, { timeout: 20_000 })
}

async function idTrasportatoreAzienda(t: string): Promise<string> {
  const r = await chiama<{ items: Array<{ id: string; partitaIVA?: string }> }>(
    'GET',
    '/registry/trasportatori?limit=100',
    t
  )
  expect(r.stato, 'GET /registry/trasportatori').toBe(200)
  const azienda = r.corpo.items.find(x => x.partitaIVA === PARTITA_IVA_AZIENDA)
  if (!azienda) throw new Error('trasportatore «azienda di prova» assente (prepara-rentri.ts)')
  return azienda.id
}

test.describe("RENTRI — continuità con l'ente non disponibile", () => {
  test.describe.configure({ mode: 'serial' })
  test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
  test.skip(currentTargetIsProduction(), 'Guasti sulla fake: mai contro produzione.')

  test.afterEach(async ({ request }) => {
    // Pulizia che gira SEMPRE: guasto tolto, continuita' chiusa, tutti i servizi operativi. Ogni passo e' in un
    // try/finally: se uno fallisce i successivi partono lo stesso, e l'errore resta visibile. Senza il guasto tolto
    // l'ente non torna su; senza continuita' chiusa le rotte dei file successivi rispondono 409. L'attesa finale
    // puo' durare fino a 2 minuti: il timeout dell'hook e' alzato in modo esplicito.
    test.setTimeout(150_000)
    try {
      await togliGuastoFake(request)
    } finally {
      try {
        if (tokenSuper) {
          // Una dichiarazione resta fino alla revoca (la valutazione automatica non la scioglie): si revoca sempre.
          await chiama('POST', '/rentri/stato-ente/dichiarazione', tokenSuper, {
            stato: 'REVOCA',
            servizi: ['FORMULARI'],
            motivo: 'Revoca di pulizia dell’e2e',
          })
        }
      } finally {
        if (token) {
          try {
            await chiudiContinuitaSeAperta(token)
          } finally {
            await attendiTuttiOperativi(token, { traffico: true, timeout: 120_000 })
          }
        }
      }
    }
  })

  test.afterAll(async () => {
    if (token && anagraficheCreate.length > 0) {
      const errori = await eliminaAnagrafiche(token, anagraficheCreate)
      expect(errori, 'pulizia delle anagrafiche create dallo spec').toEqual([])
    }
  })

  test("ente giù: banner rosso, l'ADMIN accende, FIR cartaceo con QR, operazioni digitali bloccate, ente su, banner verde, spegne, elenco di riallineamento", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000)
    await loginAndSaveState(page, context, 'admin')
    token = await tokenDi(page)
    await attendiTuttiOperativi(token)
    await page.goto('/')
    await expect(banner(page)).toHaveCount(0)

    // --- 1. L'ente non risponde su `formulari`: sonda e valutazione portano il servizio a NON_DISPONIBILE.
    await impostaGuastoFake(request, { servizio: 'formulari', stato: 503 })
    await attendiStatoServizio(token, 'FORMULARI', 'NON_DISPONIBILE')
    await attendiBanner(page, 'ROSSO')
    await expect(page.getByTestId('stato-ente-banner-testo')).toContainText(
      'secondo le verifiche di WasteFlow'
    )

    // --- 2. L'ADMIN accende la continuita' dal banner. Il motivo e' facoltativo (FORMULARI risulta giu').
    await page.getByTestId('banner-attiva').click()
    await expect(page.getByTestId('banner-form')).toBeVisible()
    await page.getByTestId('banner-conferma').click()
    await expect(banner(page)).toHaveAttribute('data-variante', 'VIOLA')
    const stato = await chiama<{ periodoAperto: { id: string; motivoApertura: string } | null }>(
      'GET',
      '/rentri/continuita',
      token
    )
    expect(stato.corpo.periodoAperto?.id).toBeTruthy()
    expect(stato.corpo.periodoAperto?.motivoApertura).toContain('WasteFlow')

    // --- 3. Emissione di un FIR pericoloso con l'azienda come trasportatore: prende un numero dalla scorta.
    anagrafiche = anagrafiche ?? (await creaAnagrafiche(token, anagraficheCreate))
    const trasportatoreId = await idTrasportatoreAzienda(token)
    const bozza = await chiama<{ id: string }>('POST', '/fir', token, {
      produttoreId: anagrafiche.produttore.id,
      trasportatoreId,
      destinatarioId: anagrafiche.destinatario.id,
      rifiuto: { cerCode: CER_PERICOLOSO, quantita: 100, unitaMisura: 'kg', statoFisico: 'Solido' },
      provenienza: 'SPECIALE',
      tipoTrattaPrincipale: 'TERRESTRE',
    })
    expect(bozza.stato, `POST /fir: ${JSON.stringify(bozza.corpo)}`).toBe(201)
    const firId = bozza.corpo.id
    registra('fir', firId)
    // Prova in negativo: la bozza non e' vidimata, il suo PDF non porta nessuna immagine (niente QR).
    const pdfBozza = await chiamaBinario('GET', `/pdf/fir/${firId}`, token)
    expect(pdfBozza.stato).toBe(200)
    expect(pdfBozza.corpo.toString('latin1')).not.toContain('/Subtype /Image')
    const emesso = await chiama<{
      id: string
      stato: string
      numeroVidimatoConsumato?: string | null
      continuita?: { periodoId: string } | null
    }>('POST', `/fir/${firId}/emetti`, token, {})
    expect(emesso.stato, `POST /fir/:id/emetti: ${JSON.stringify(emesso.corpo)}`).toBeLessThan(300)
    const letto = await chiama<{
      numeroVidimatoConsumato?: string | null
      continuita?: { periodoId: string } | null
    }>('GET', `/fir/${firId}`, token)
    expect(letto.stato).toBe(200)
    const numeroVidimato = letto.corpo.numeroVidimatoConsumato
    expect(numeroVidimato, 'numero vidimato consumato dalla scorta').toMatch(
      /^[BCDFGHJKLMNPQRSTVWXYZ]+\d+[BCDFGHJKLMNPQRSTVWXYZ]+$/
    )
    expect(letto.corpo.continuita?.periodoId).toBe(stato.corpo.periodoAperto?.id)

    // --- 4. PDF: numero dell'ente nel testo e immagine del QR (assente se il FIR non e' vidimato).
    const pdf = await chiamaBinario('GET', `/pdf/fir/${firId}`, token)
    expect(pdf.stato).toBe(200)
    expect(testoPdf(pdf.corpo)).toContain(numeroVidimato as string)
    expect(pdf.corpo.toString('latin1')).toContain('/Subtype /Image')

    // --- 5. Operazione digitale bloccata: 409 con codice e messaggio che dicono cosa fare.
    const bloccata = await chiama<{ message?: string; error?: string; code?: string }>(
      'POST',
      `/rentri/sync/fir/${firId}`,
      token,
      {}
    )
    expect(bloccata.stato).toBe(409)
    const corpo = JSON.stringify(bloccata.corpo)
    expect(corpo).toContain('RENTRI_IN_CONTINUITA')
    expect(corpo).toMatch(/cartace/i)
    // Anche una lettura dall'ente e' bloccata (la ricerca dei formulari).
    expect((await chiama('GET', '/rentri/formulari', token)).stato).toBe(409)

    // --- 6. Nel dettaglio del FIR: badge «Cartaceo», nota e stampa a quattro copie.
    await page.goto(`/fir/${firId}`)
    await expect(page.getByTestId('fir-continuita-badge').first()).toContainText('Cartaceo')
    await expect(page.getByTestId('fir-detail-continuita-nota')).toBeVisible()
    await expect(page.getByTestId('fir-detail-stampa-cartaceo')).toBeVisible()

    // --- 7. L'ente torna su: banner verde (continuita' attiva e FORMULARI + CA_RENTRI operativi).
    await togliGuastoFake(request)
    await attendiStatoServizio(token, 'FORMULARI', 'OPERATIVO')
    await attendiBanner(page, 'VERDE')

    // --- 8. L'ADMIN chiude la continuita' dal banner: il banner sparisce e nasce l'elenco di riallineamento.
    await page.getByTestId('banner-chiudi').click()
    await page.getByTestId('banner-conferma').click()
    await expect(banner(page)).toHaveCount(0)
    const dopo = await chiama<{ periodoAperto: unknown }>('GET', '/rentri/continuita', token)
    expect(dopo.corpo.periodoAperto).toBeNull()

    // --- 9. Elenco: i dati del pericoloso e la copia cartacea sono voci «a gesto» (L9: nessuna esecuzione automatica).
    let elenco: ElencoApi = await leggiElenco(token)
    await expect
      .poll(
        async () =>
          (elenco = await leggiElenco(token)).voci.filter(v => v.oggettoId === firId).length,
        {
          timeout: 30_000,
        }
      )
      .toBeGreaterThanOrEqual(2)
    const delFir = elenco.voci.filter(v => v.oggettoId === firId)
    const tipi = delFir.map(v => v.tipo).sort()
    expect(tipi).toEqual(['COPIA_CARTACEA', 'TRASMISSIONE_PERICOLOSO'])
    for (const v of delFir) {
      expect(v.esecuzione, `${v.tipo} e' a gesto`).toBe('GESTO')
      expect(v.stato).toBe('DA_FARE')
      expect(v.scadenza, `${v.tipo}: scadenza indicativa`).toBeTruthy()
      expect(v.scadenzaIndicativa).toBe(true)
    }
    expect(elenco.terminiIndicativi).toBe(true)
    // Le voci automatiche (FIR digitale da verificare, trasmissione del registro) non riguardano questo FIR.
    expect(elenco.voci.filter(v => v.tipo === 'NUMERO_DA_ANNULLARE')).toEqual([])

    await page.goto(`/rentri/continuita?fir=${firId}#riallineamento`)
    await expect(
      page.getByTestId('ria-voce').filter({ hasText: 'Serve un tuo gesto' }).first()
    ).toBeVisible()
    await expect(page.getByTestId('ria-scadenza').first()).toContainText('Scadenza indicativa')
    // Lo storico dell'ente mostra la caduta e il ritorno del servizio, con la fonte dichiarata.
    await expect(page.getByTestId('cont-storico-riga').first()).toBeVisible()

    // Il giro del riallineamento (ogni 10 secondi nel collaudo) non esegue mai le voci a gesto.
    // Un giro del riallineamento (cron di collaudo) piu' un margine: la voce a gesto non deve essere stata toccata.
    await page.waitForTimeout(2 * RIALLINEAMENTO_CRON_COLLAUDO_MS)
    const rimasto = (await leggiElenco(token)).voci.filter(v => v.oggettoId === firId)
    expect(rimasto.map(v => v.stato)).toEqual(['DA_FARE', 'DA_FARE'])

    // --- 10. Dopo la chiusura il FIR cartaceo resta bloccato per le operazioni digitali (nessun invio all'ente).
    const ancora = await chiama('POST', `/rentri/sync/fir/${firId}`, token, {})
    expect(ancora.stato).toBe(409)
    expect(JSON.stringify(ancora.corpo)).toContain('RENTRI_FIR_CARTACEO_CONTINUITA')
  })

  test('scansione del FIR cartaceo salvata in continuità e caricata al ritorno: voce FATTA, file cancellato', async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000)
    await loginAndSaveState(page, context, 'admin')
    token = await tokenDi(page)
    await attendiTuttiOperativi(token)

    // --- 1. Ente giu' e continuita' accesa (via API: il banner e' coperto dal test sopra).
    await impostaGuastoFake(request, { servizio: 'formulari', stato: 503 })
    await attendiStatoServizio(token, 'FORMULARI', 'NON_DISPONIBILE')
    const acceso = await chiama('POST', '/rentri/continuita/attiva', token, {
      motivo: 'E2E: salvataggio della scansione in continuità',
    })
    expect(
      acceso.stato,
      `POST /rentri/continuita/attiva: ${JSON.stringify(acceso.corpo)}`
    ).toBeLessThan(300)

    // --- 2. FIR cartaceo di continuita' con l'azienda come trasportatore: prende il numero dalla scorta.
    anagrafiche = anagrafiche ?? (await creaAnagrafiche(token, anagraficheCreate))
    const bozza = await chiama<{ id: string }>('POST', '/fir', token, {
      produttoreId: anagrafiche.produttore.id,
      trasportatoreId: await idTrasportatoreAzienda(token),
      destinatarioId: anagrafiche.destinatario.id,
      rifiuto: { cerCode: CER_PERICOLOSO, quantita: 100, unitaMisura: 'kg', statoFisico: 'Solido' },
      provenienza: 'SPECIALE',
      tipoTrattaPrincipale: 'TERRESTRE',
    })
    expect(bozza.stato, `POST /fir: ${JSON.stringify(bozza.corpo)}`).toBe(201)
    const firId = bozza.corpo.id
    registra('fir', firId)
    const emesso = await chiama('POST', `/fir/${firId}/emetti`, token, {})
    expect(emesso.stato, `POST /fir/:id/emetti: ${JSON.stringify(emesso.corpo)}`).toBeLessThan(300)
    const letto = await chiama<{ numeroVidimatoConsumato?: string | null }>(
      'GET',
      `/fir/${firId}`,
      token
    )
    const numeroVidimato = letto.corpo.numeroVidimatoConsumato
    expect(numeroVidimato, 'numero vidimato consumato dalla scorta').toBeTruthy()

    // --- 3. La pagina delle copie cartacee propone di SALVARE (nessuna chiamata all'ente).
    await page.goto('/rentri/copie-cartacee')
    await expect(page.getByTestId('copie-cartacee-titolo-modulo')).toContainText(
      'Salva la scansione'
    )
    await expect(page.getByTestId('copie-cartacee-nota-continuita')).toContainText('la carichi all')

    // --- 4. Salvataggio: multipart come il caricamento, il FIR si ricava dal numero.
    const dati = {
      numeroFir: numeroVidimato,
      // L'istante attuale: la mezzanotte UTC di oggi sarebbe nel futuro fra mezzanotte e l'una italiane, e l'ente la rifiuta.
      dataEmissione: new Date().toISOString(),
      produttore: { codiceFiscale: '01234567897', denominazione: 'Produttore di prova SRL' },
      trasportatori: [
        { codiceFiscale: PARTITA_IVA_AZIENDA, denominazione: 'Trasportatore di prova' },
      ],
    }
    const pdf = Buffer.from(
      '%PDF-1.4\n%scansione di prova\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
      'latin1'
    )
    const salva = async (): Promise<{ stato: number; corpo: any }> => {
      const corpo = new FormData()
      corpo.append('dati', JSON.stringify(dati))
      corpo.append('copia', new Blob([pdf], { type: 'application/pdf' }), 'scansione.pdf')
      const r = await fetch(`${getApiUrl()}/rentri/copie-cartacee/differite`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: corpo,
      })
      return { stato: r.status, corpo: await r.json().catch(() => null) }
    }
    const salvata = await salva()
    expect(salvata.stato, `POST differite: ${JSON.stringify(salvata.corpo)}`).toBe(201)
    expect(salvata.corpo.scansione).toMatchObject({ firId, stato: 'DA_CARICARE' })
    const scansioneId: string = salvata.corpo.scansione.id
    // Una seconda scansione per lo stesso FIR e' respinta; caricare all'ente in continuita' e' bloccato.
    const seconda = await salva()
    expect(seconda.stato).toBe(409)
    // Il filtro globale degli errori non inoltra il campo `codice`: si controlla il messaggio.
    expect(JSON.stringify(seconda.corpo)).toContain('già una scansione salvata')
    const bloccata = await chiama(
      'POST',
      `/rentri/copie-cartacee/differite/${scansioneId}/carica`,
      token,
      {}
    )
    expect(bloccata.stato).toBe(409)
    expect(JSON.stringify(bloccata.corpo)).toContain('RENTRI_IN_CONTINUITA')

    // --- 5. L'ente torna su, la continuita' si chiude: nasce la voce COPIA_CARTACEA con la scansione salvata.
    await togliGuastoFake(request)
    await attendiStatoServizio(token, 'FORMULARI', 'OPERATIVO')
    const chiusa = await chiama('POST', '/rentri/continuita/disattiva', token, {
      motivo: 'E2E: ente tornato',
    })
    expect(
      chiusa.stato,
      `POST /rentri/continuita/disattiva: ${JSON.stringify(chiusa.corpo)}`
    ).toBeLessThan(300)
    type VoceConScansione = {
      tipo: string
      stato: string
      esecuzione: string
      scansioneSalvata?: { id: string; stato: string } | null
    }
    let voce: VoceConScansione | undefined
    await expect
      .poll(
        async () => {
          const elenco = (await leggiElenco(token)) as unknown as {
            voci: Array<VoceConScansione & { oggettoId: string }>
          }
          voce = elenco.voci.find(v => v.oggettoId === firId && v.tipo === 'COPIA_CARTACEA')
          return voce?.scansioneSalvata?.id
        },
        { timeout: 30_000 }
      )
      .toBe(scansioneId)
    // Con il caricamento automatico spento (RENTRI_COPIA_DIFFERITA_AUTOMATICA assente) la voce resta a gesto.
    expect(voce).toMatchObject({
      stato: 'DA_FARE',
      esecuzione: 'GESTO',
      scansioneSalvata: { stato: 'DA_CARICARE' },
    })

    // --- 6. «Carica la scansione salvata» dalla voce: la manda alla fake, la voce si chiude FATTA.
    await page.goto(`/rentri/continuita?fir=${firId}#riallineamento`)
    const riga = page.getByTestId('ria-voce').filter({ hasText: 'Scansione salvata' })
    await expect(riga).toBeVisible()
    await riga.getByTestId('ria-carica-scansione').click()
    await expect
      .poll(
        async () =>
          (
            (await leggiElenco(token)).voci.find(
              v => v.oggettoId === firId && v.tipo === 'COPIA_CARTACEA'
            ) ?? {}
          ).stato,
        { timeout: 30_000 }
      )
      .toBe('FATTA')
    const dopo = await chiama<Array<{ id: string; stato: string }>>(
      'GET',
      '/rentri/copie-cartacee/differite',
      token
    )
    expect(dopo.corpo.find(x => x.id === scansioneId)?.stato).toBe('CARICATA')
    // La copia e' ora fra quelle registrate presso l'ente.
    const copie = await chiama<Array<{ firId: string | null; verso: string }>>(
      'GET',
      '/rentri/copie-cartacee',
      token
    )
    expect(copie.corpo.some(c => c.firId === firId && c.verso === 'CARICATA')).toBe(true)
  })

  test('ente lento: banner giallo, nessuna proposta di continuità', async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000)
    await loginAndSaveState(page, context, 'admin')
    token = await tokenDi(page)
    await attendiTuttiOperativi(token)

    // Risposte corrette ma oltre la soglia di lentezza del collaudo (1,5 s): `formulari` diventa LENTO, non giu'.
    await impostaGuastoFake(request, { servizio: 'formulari', ritardo_ms: 2_500 })
    await attendiStatoServizio(token, 'FORMULARI', 'LENTO')
    await attendiBanner(page, 'GIALLO')
    await expect(banner(page)).toContainText(/lent|risposte/i)
    // Nessun pulsante «Attiva la continuita'»: il disservizio non e' tale da proporla.
    await expect(page.getByTestId('banner-attiva')).toHaveCount(0)
    const stato = await chiama<{ continuitaConsigliata: boolean }>(
      'GET',
      '/rentri/stato-ente',
      token
    )
    expect(stato.corpo.continuitaConsigliata).toBe(false)
    const continuita = await chiama<{ periodoAperto: unknown }>('GET', '/rentri/continuita', token)
    expect(continuita.corpo.periodoAperto).toBeNull()
  })

  test('dichiarazione del SUPER_ADMIN: fissa anche con la sonda che risponde bene, finché non la revoca', async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000)
    await loginAndSaveState(page, context, 'admin')
    token = await tokenDi(page)
    await attendiTuttiOperativi(token)
    tokenSuper = (await devLoginTokens(DEV_LOGIN_SUPERADMIN_EMAIL)).accessToken

    // L'ente risponde bene (nessun guasto), ma un SUPER_ADMIN dichiara il disservizio di `formulari`.
    const dichiarata = await chiama<{ servizi: Array<{ servizio: string; esito: string }> }>(
      'POST',
      '/rentri/stato-ente/dichiarazione',
      tokenSuper,
      {
        stato: 'NON_DISPONIBILE',
        servizi: ['FORMULARI'],
        motivo: "Disservizio comunicato al supporto dall'ente (prova e2e)",
      }
    )
    expect(dichiarata.stato, JSON.stringify(dichiarata.corpo)).toBe(200)
    expect(dichiarata.corpo.servizi).toEqual([{ servizio: 'FORMULARI', esito: 'TRANSIZIONE' }])
    await attendiStatoServizio(token, 'FORMULARI', 'NON_DISPONIBILE')
    const stato = await leggiStatoEnte(token)
    expect(stato.servizi.find(s => s.servizio === 'FORMULARI')?.fonte).toBe('DICHIARAZIONE')
    expect(stato.continuitaConsigliata).toBe(true)

    // Il banner lo dice come segnalazione della piattaforma, non come verifica.
    await attendiBanner(page, 'ROSSO')
    await expect(page.getByTestId('stato-ente-banner-testo')).toContainText(
      "Segnalazione dell'amministrazione di WasteFlow"
    )

    // Fissa: tre giri di sonda riusciti non la sciolgono.
    // Tre giri di sonda (cron di collaudo) piu' un margine: la dichiarazione non deve essere sciolta.
    await page.waitForTimeout(3 * SONDA_CRON_COLLAUDO_MS + 1_000)
    expect(await statoServizio(token, 'FORMULARI')).toBe('NON_DISPONIBILE')

    // Revoca: torna alla valutazione automatica e, con la sonda che risponde, a operativo.
    const revocata = await chiama<{ servizi: Array<{ esito: string }> }>(
      'POST',
      '/rentri/stato-ente/dichiarazione',
      tokenSuper,
      { stato: 'REVOCA', servizi: ['FORMULARI'], motivo: 'Il collegamento è tornato (prova e2e)' }
    )
    expect(revocata.stato, JSON.stringify(revocata.corpo)).toBe(200)
    await attendiStatoServizio(token, 'FORMULARI', 'OPERATIVO')

    // Lo storico ha la dichiarazione e la revoca, con la fonte e il motivo.
    const storico = await chiama<Array<{ fonte: string; motivo: string | null }>>(
      'GET',
      '/rentri/stato-ente/storico?servizio=FORMULARI&limite=10',
      token
    )
    expect(storico.stato).toBe(200)
    const dichiarazioni = storico.corpo.filter(t => t.fonte === 'DICHIARAZIONE')
    expect(dichiarazioni.length).toBeGreaterThanOrEqual(2)
    expect(dichiarazioni.map(t => t.motivo).join(' ')).toContain('prova e2e')
  })
})
