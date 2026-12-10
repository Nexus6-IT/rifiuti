/**
 * Prepara i dati RENTRI dell'azienda di test per la passata Playwright `tests/rentri` della CI.
 *
 * Gira UNA volta, dopo la passata 2 e prima della passata 3, contro il backend di collaudo (punta alla
 * fake RENTRI, `RENTRI_API_URL`) e la fake stessa (`E2E_RENTRI_FAKE_URL`). Senza questi dati le spec di
 * `tests/rentri` andrebbero in `test.skip` a runtime («nessun FIR legato a RENTRI», «l'azienda non ha la
 * credenziale di firma remota»): verdi, ma senza aver provato nulla.
 *
 * Cosa lascia nell'azienda seed «Azienda Test SRL» (quella dell'admin del dev-login):
 *   1. il modulo `rentri` attivo e il codice fiscale dell'azienda (chiave della ricerca dei formulari);
 *   2. una unita' locale RENTRI principale;
 *   3. la credenziale RENTRI propria: il certificato EC di prova che la fake accetta (le fixture sono
 *      nel repository, NON sono segreti) e il `credentials_id` della firma remota dell'azienda;
 *   4. sulla fake: la credenziale di firma dell'azienda e un formulario in attesa di firma di partenza
 *      (`FirmaProduttoreTrasportatoreIniziale`), agganciato a un FIR locale in bozza.
 *
 * E' idempotente per le anagrafiche delle parti, la scorta e gli agganci: le anagrafiche si cercano per ragione
 * sociale nell'elenco del segmento e si riusano (il 400 «Esiste gia' un trasportatore» non si presenta piu'), la
 * scorta si rivida solo se sotto soglia, i formulari e le bozze gia' agganciate si saltano. NON lo e' per le
 * anagrafiche di terzi con partita IVA casuale e per la bozza libera: un secondo giro le ricrea (innocuo per gli
 * spec). Solo database e fake locali: rifiuta di partire se
 * `DATABASE_URL` non e' locale o se il target e' di produzione. Mai `DATABASE_URL`/token nei log.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { devLoginTokens } from '../utils/api-client'
import { clientDbLocale, MOTIVO_DB_NON_LOCALE } from '../utils/azienda-di-test'
import { partitaIvaCasualeValida } from '../utils/partita-iva'
import {
  AZIENDA_DESTINATARIO,
  AZIENDA_TRASPORTATORE,
  CER_PERICOLOSO,
  FIR_PREPARATI,
  BLOCCO_SCORTA,
  FORMULARI_DA_AGGANCIARE,
  NUMERI_IN_SCORTA,
  QUANTI_FORMULARI,
  STATO_INIZIALE_FAKE,
  numeroFirPreparato as numeroFir,
} from '../utils/rentri-dati'
import { getApiUrl, getDevLoginSeedEmail, getRentriFakeUrl, isProductionTarget } from '../utils/env'

const PARTITA_IVA_SEED = '12345678901'
/**
 * Codice fiscale dell'azienda di prova per RENTRI. Diverso dalla partita IVA del seed (cifra di controllo errata, quindi
 * non registrabile in anagrafica): serve una partita IVA valida perche' le azioni di chi ha in carico il rifiuto
 * (annotazione, trasbordi, sosta tecnica, restituzione della copia) confrontano il codice fiscale dell'azienda con i
 * trasportatori e il destinatario del FIR locale, che stanno in anagrafica.
 */
const CF_AZIENDA = '12345678903'
/**
 * Unita' locali dell'azienda di prova, nel formato che il backend accetta. La prima e' la sede principale (e quella dei
 * formulari); la seconda serve alle spec che collegano un registro nuovo. La fake le conosce SOLO dopo
 * `POST /__controllo/sito` (la sua fixture ha altri numeri), cioe' dopo il passo 3b sotto.
 */
const NUM_ISCR_SITO = 'OP1234ABC000001-AB0001'
const NUM_ISCR_SITO_SECONDO = 'OP1234ABC000002-AB0002'
/** 9 caratteri, come vuole `/__controllo/ca-rentri/credenziali`. */
const CREDENTIALS_ID_AZIENDA = 'E2EAZIEN1'
const CLIENT_ID_OPERATORE = 'operatore-test'

const FIXTURE_EC = join(__dirname, '..', '..', 'tools', 'rentri-fake', 'test', 'fixture', 'ec')

function fallisci(passo: string, stato: number, corpo: string): never {
  throw new Error(`prepara-rentri: ${passo} ha risposto ${stato}: ${corpo.slice(0, 400)}`)
}

async function chiama(
  metodo: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  opzioni: { token?: string; corpo?: unknown } = {}
): Promise<{ stato: number; testo: string; json: unknown }> {
  // Il limitatore globale del backend (100 richieste al minuto per IP, o per utente dopo il gruppo D) risponde 429
  // quando si preparano molti formulari di fila: si aspetta `Retry-After` e si riprova.
  for (let tentativo = 0; ; tentativo++) {
    const risposta = await fetch(url, {
      method: metodo,
      headers: {
        'content-type': 'application/json',
        ...(opzioni.token ? { Authorization: `Bearer ${opzioni.token}` } : {}),
      },
      body: opzioni.corpo === undefined ? undefined : JSON.stringify(opzioni.corpo),
    })
    if (risposta.status === 429 && tentativo < 8) {
      const attesa = Number(risposta.headers.get('retry-after')) || 5
      await new Promise(resolve => setTimeout(resolve, Math.min(attesa, 30) * 1000))
      continue
    }
    const testo = await risposta.text()
    let json: unknown = null
    try {
      json = testo ? JSON.parse(testo) : null
    } catch {
      json = null
    }
    return { stato: risposta.status, testo, json }
  }
}

async function main(): Promise<void> {
  if (isProductionTarget()) throw new Error('prepara-rentri: mai contro un target di produzione')
  const db = clientDbLocale()
  if (!db) throw new Error(`prepara-rentri: ${MOTIVO_DB_NON_LOCALE}`)
  const api = getApiUrl()
  const fake = getRentriFakeUrl()

  try {
    // 1. Azienda: modulo `rentri` (aggiunto al piano, senza toccare il piano) e codice fiscale.
    const tenant = await db.tenant.findUnique({ where: { partitaIva: PARTITA_IVA_SEED } })
    if (!tenant)
      throw new Error('prepara-rentri: azienda seed assente (eseguire seed-test-user.ts)')
    const flag = Array.isArray(tenant.featureFlags) ? (tenant.featureFlags as string[]) : []
    await db.tenant.update({
      where: { id: tenant.id },
      data: {
        codiceFiscale: CF_AZIENDA,
        featureFlags: Array.from(new Set([...flag, 'rentri', 'comunicazioni'])),
      },
    })

    const emailAdmin = getDevLoginSeedEmail('admin')
    if (!emailAdmin) throw new Error('prepara-rentri: email admin del seed non nota')
    const { accessToken: token } = await devLoginTokens(emailAdmin)

    // 2. Unita' locale principale (solo se manca).
    const sedi = await chiama('GET', `${api}/rentri/unita-locali`, { token })
    if (sedi.stato !== 200) fallisci('GET /rentri/unita-locali', sedi.stato, sedi.testo)
    const elenco = ((sedi.json as { items?: Array<{ numIscrSito: string }> }).items ?? []).map(
      s => s.numIscrSito
    )
    for (const [numIscrSito, denominazione] of [
      [NUM_ISCR_SITO, 'Sede di prova E2E'],
      [NUM_ISCR_SITO_SECONDO, 'Deposito di prova E2E'],
    ]) {
      if (elenco.includes(numIscrSito)) continue
      const creata = await chiama('POST', `${api}/rentri/unita-locali`, {
        token,
        corpo: { numIscrSito, denominazione },
      })
      if (creata.stato !== 201) fallisci('POST /rentri/unita-locali', creata.stato, creata.testo)
    }

    // 3. Credenziale RENTRI propria: certificato EC di prova (accettato dalla fake) + firma remota.
    const credenziale = await chiama('PUT', `${api}/rentri/credential`, {
      token,
      corpo: {
        clientId: CLIENT_ID_OPERATORE,
        certificatePem: readFileSync(join(FIXTURE_EC, 'operatore-test-ec.crt'), 'utf8'),
        privateKeyPem: readFileSync(join(FIXTURE_EC, 'operatore-test-ec.key'), 'utf8'),
        environment: 'DEMO',
        numIscrSito: NUM_ISCR_SITO,
        // Operatore delle anagrafiche di fixture della fake: abilita «Unita' locali» / «Aggiorna dall'ente».
        numIscrOperatore: 'MI00001234',
        credentialsIdFirmaRemota: CREDENTIALS_ID_AZIENDA,
      },
    })
    if (credenziale.stato !== 200)
      fallisci('PUT /rentri/credential', credenziale.stato, credenziale.testo)

    // 3b. Fake: le due sedi sono note all'ente (altrimenti nessun registro ha una sede valida sulla fake).
    for (const numero of [NUM_ISCR_SITO, NUM_ISCR_SITO_SECONDO]) {
      const sito = await chiama('POST', `${fake}/__controllo/sito`, {
        corpo: { num_iscr_sito: numero },
      })
      if (sito.stato !== 200) fallisci('fake: sito', sito.stato, sito.testo)
    }

    // 3c. Fake: due blocchi di vidimazione dell'azienda, uno attivo e uno disattivato (la pagina dei blocchi mostra
    // i disattivati attenuati, non nascosti). I blocchi si creano solo sul portale: qui li crea il canale di controllo.
    for (const [codiceBlocco, disattivo] of [
      ['BLOCCOE2E001', false],
      ['BLOCCOE2E002', true],
    ] as const) {
      const blocco = await chiama('POST', `${fake}/__controllo/vidimazione/blocco`, {
        corpo: {
          codice_blocco: codiceBlocco,
          identificativo_soggetto: CF_AZIENDA,
          num_iscr_sito: NUM_ISCR_SITO,
          descrizione: `Blocco di prova ${codiceBlocco}`,
          disattivo,
        },
      })
      if (blocco.stato !== 200) fallisci('fake: blocco', blocco.stato, blocco.testo)
    }

    // 3c bis. Modalita' di legame IBRIDA: senza (default MANUALE) nessun FIR porta un numero vidimato e il trasbordo
    // parziale, che crea un formulario figlio con un numero della scorta, risponde 409 prima di scrivere. Serve il
    // certificato, configurato qui sopra.
    const modalita = await chiama('PATCH', `${api}/rentri/modalita-legame`, {
      token,
      corpo: { modalitaLegame: 'IBRIDA' },
    })
    if (modalita.stato !== 200)
      fallisci('PATCH /rentri/modalita-legame', modalita.stato, modalita.testo)

    // 3d. Scorta vidimata: il trasbordo parziale crea un formulario figlio che prende un numero dalla scorta (senza,
    // il backend risponde 409 prima di scrivere). Il blocco ha un codice di sole consonanti, cosi' il numero risultante
    // ha il formato del contratto. La vidimazione e' asincrona: la fake la conclude da sola per il tempo del lotto.
    const blocco = await chiama('POST', `${fake}/__controllo/vidimazione/blocco`, {
      corpo: {
        codice_blocco: BLOCCO_SCORTA,
        identificativo_soggetto: CF_AZIENDA,
        num_iscr_sito: NUM_ISCR_SITO,
        descrizione: 'Blocco della scorta di prova',
      },
    })
    if (blocco.stato !== 200) fallisci('fake: blocco della scorta', blocco.stato, blocco.testo)
    const disponibili = async (): Promise<number> => {
      const scorta = await chiama('GET', `${api}/rentri/scorta`, { token })
      if (scorta.stato !== 200) fallisci('GET /rentri/scorta', scorta.stato, scorta.testo)
      return (scorta.json as { totaleDisponibili?: number }).totaleDisponibili ?? 0
    }
    if ((await disponibili()) < NUMERI_IN_SCORTA) {
      const acceso = await chiama(
        'POST',
        `${fake}/__controllo/vidimazione/completamento-automatico`,
        {
          corpo: { attivo: true },
        }
      )
      if (acceso.stato !== 200) fallisci('fake: vidimazione automatica', acceso.stato, acceso.testo)
      try {
        const vidima = await chiama('POST', `${api}/rentri/scorta/vidima`, {
          token,
          corpo: { codiceBlocco: BLOCCO_SCORTA, quantita: NUMERI_IN_SCORTA },
        })
        if (vidima.stato !== 202) fallisci('POST /rentri/scorta/vidima', vidima.stato, vidima.testo)
        // Il backend vidima in background e risponde subito 202: si attende che i numeri entrino in scorta.
        const scadenza = Date.now() + 90_000
        while ((await disponibili()) < NUMERI_IN_SCORTA) {
          if (Date.now() > scadenza) {
            throw new Error(`prepara-rentri: la scorta non ha raggiunto ${NUMERI_IN_SCORTA} numeri`)
          }
          await new Promise(resolve => setTimeout(resolve, 1000))
        }
      } finally {
        await chiama('POST', `${fake}/__controllo/vidimazione/completamento-automatico`, {
          corpo: { attivo: false },
        })
      }
    }

    // 4a. Fake: la credenziale di firma dell'azienda esiste ed e' attiva presso l'ente.
    const cred = await chiama('POST', `${fake}/__controllo/ca-rentri/credenziali`, {
      corpo: {
        credentials_id: CREDENTIALS_ID_AZIENDA,
        user_name: null,
        nome_cognome: 'Azienda Test SRL',
        siti: [{ num_iscr_sito: NUM_ISCR_SITO }],
      },
    })
    if (cred.stato !== 200) fallisci('fake: credenziale di firma', cred.stato, cred.testo)

    // 4b. Anagrafiche (una volta) e, per ogni formulario, la copia sulla fake + un FIR locale in bozza.
    // Il FIR locale da completare: anagrafiche e FIR in bozza creati via API nell'azienda dell'admin.
    // Si aggancia come ESISTENTE e non come NUOVO: l'aggancio NUOVO non riesce a salvare il FIR perche'
    // `CreaFIRDaDettaglioRENTRIUseCase` passa il codice fiscale dove il database vuole l'UUID
    // dell'anagrafica (vedi il report del gruppo G5, 2026-12-06).
    const sede = {
      via: 'Via delle Prove',
      civico: '7',
      cap: '20100',
      comune: 'Milano',
      provincia: 'MI',
    }
    const crea = async (segmento: string, corpo: Record<string, unknown>): Promise<string> => {
      // Trova o crea: la P.IVA di alcune anagrafiche e' casuale a ogni giro, quindi la chiave e' la ragione sociale.
      const elencoGia = await chiama('GET', `${api}/registry/${segmento}`, { token })
      if (elencoGia.stato !== 200)
        fallisci(`GET /registry/${segmento}`, elencoGia.stato, elencoGia.testo)
      const esistente = (
        (elencoGia.json as { items?: Array<{ id: string; ragioneSociale: string }> } | null)
          ?.items ?? []
      ).find(x => x.ragioneSociale === corpo.ragioneSociale)
      if (esistente) return esistente.id
      const r = await chiama('POST', `${api}/registry/${segmento}`, { token, corpo })
      if (r.stato !== 201) fallisci(`POST /registry/${segmento}`, r.stato, r.testo)
      return (r.json as { id: string }).id
    }
    const anno = new Date().getFullYear()
    const produttoreId = await crea('produttori', {
      ragioneSociale: 'Produttore RENTRI E2E',
      partitaIVA: partitaIvaCasualeValida(),
      sedeLegale: sede,
    })
    const trasportatoreId = await crea('trasportatori', {
      ragioneSociale: 'Trasportatore RENTRI E2E',
      partitaIVA: partitaIvaCasualeValida(),
      sedeLegale: sede,
      numeroIscrizione: `MI/${Math.floor(Math.random() * 900000 + 100000)}`,
    })
    const destinatarioId = await crea('destinatari', {
      ragioneSociale: 'Destinatario RENTRI E2E',
      partitaIVA: partitaIvaCasualeValida(),
      sede,
      numeroAutorizzazione: `AUT/${anno}/${Math.floor(Math.random() * 9000 + 1000)}`,
    })
    // L'azienda di prova come trasportatore e come destinatario (stessa ditta, due ruoli): per i formulari in cui
    // l'ente la riconosce come tale e il FIR locale deve dirlo (trasbordi, sosta tecnica, annotazione, copia).
    const aziendaTrasportatriceId = await crea('trasportatori', {
      ragioneSociale: 'Azienda Test SRL',
      partitaIVA: CF_AZIENDA,
      sedeLegale: sede,
      numeroIscrizione: `MI/${Math.floor(Math.random() * 900000 + 100000)}`,
    })
    const aziendaDestinatariaId = await crea('destinatari', {
      ragioneSociale: 'Azienda Test SRL',
      partitaIVA: CF_AZIENDA,
      sede,
      numeroAutorizzazione: `AUT/${anno}/${Math.floor(Math.random() * 9000 + 1000)}`,
    })
    // Una persona fisica o una ditta di terzi: partita IVA nota (anche alla fake) e riga di anagrafica opzionale.
    interface Soggetto {
      cf: string
      denominazione: string
    }
    const terzo = (denominazione: string): Soggetto => ({
      cf: partitaIvaCasualeValida(),
      denominazione,
    })
    const azienda: Soggetto = { cf: CF_AZIENDA, denominazione: 'Azienda Test SRL' }
    const trasportatoreFittizio: Soggetto = {
      cf: '00000000001',
      denominazione: 'Trasportatore E2E SRL',
    }
    const destinatarioFittizio: Soggetto = {
      cf: '00000000002',
      denominazione: 'Destinatario E2E SRL',
    }

    interface ParametriFormulario {
      numero: string
      stato: string
      produttore: Soggetto
      trasportatore: Soggetto
      destinatario: Soggetto
      codiceEer: string
    }
    /** Crea sulla fake il formulario (visibile all'azienda di prova) con le parti indicate. */
    const creaSullaFake = async (p: ParametriFormulario): Promise<void> => {
      const formulario = await chiama('POST', `${fake}/__controllo/formulario`, {
        corpo: {
          numero_fir: p.numero,
          stato: p.stato,
          produttore: p.produttore.denominazione,
          identificativo_soggetto: CF_AZIENDA,
          num_iscr_sito: NUM_ISCR_SITO,
          soggetti_cf: {
            produttore: p.produttore.cf,
            destinatario: p.destinatario.cf,
            trasportatori: [p.trasportatore.cf],
            intermediari: [],
          },
          codice_eer: p.codiceEer,
          data_emissione: new Date().toISOString(),
          versione: 1,
          dati_partenza: {
            produttore: {
              denominazione: p.produttore.denominazione,
              codice_fiscale: p.produttore.cf,
              indirizzo: { indirizzo: 'Via Roma', civico: '123' },
            },
            destinatario: {
              denominazione: p.destinatario.denominazione,
              codice_fiscale: p.destinatario.cf,
              attivita: 'R13',
              indirizzo: { indirizzo: 'Via delle Prove', civico: '2' },
            },
            trasportatori: [
              {
                denominazione: p.trasportatore.denominazione,
                codice_fiscale: p.trasportatore.cf,
                tipo_trasporto: 'Terrestre',
              },
            ],
            rifiuto: {
              codice_eer: p.codiceEer,
              provenienza: 'S',
              stato_fisico: 'S',
              quantita: { valore: 100, unita_misura: 'kg' },
            },
          },
        },
      })
      if (formulario.stato !== 200) fallisci('fake: formulario', formulario.stato, formulario.testo)
    }

    /** Bozza di FIR locale con le anagrafiche indicate (o le tre di base). */
    const creaBozza = async (
      cerCode: string,
      ids = { produttoreId, trasportatoreId, destinatarioId }
    ) => {
      const bozza = await chiama('POST', `${api}/fir`, {
        token,
        corpo: {
          ...ids,
          // Lo stato fisico serve alla traduzione RENTRI: il formulario figlio di un trasbordo parziale lo eredita dal FIR.
          rifiuto: { cerCode, quantita: 100, unitaMisura: 'kg', statoFisico: 'Solido' },
          provenienza: 'SPECIALE',
          tipoTrattaPrincipale: 'TERRESTRE',
        },
      })
      if (bozza.stato !== 201) fallisci('POST /fir', bozza.stato, bozza.testo)
      return (bozza.json as { id: string }).id
    }

    const agganciaEsistente = async (numero: string, firId: string): Promise<void> => {
      const aggancio = await chiama(
        'POST',
        `${api}/rentri/formulari/${encodeURIComponent(numero)}/aggancia`,
        {
          token,
          corpo: { modalita: 'ESISTENTE', firId },
        }
      )
      if (aggancio.stato !== 200)
        fallisci('aggancio del formulario', aggancio.stato, aggancio.testo)
      // Lo stato del formulario presso l'ente entra nel FIR locale alla prima lettura di `/azioni` (e' cio' che fa la
      // sincronizzazione): senza, un formulario gia' accettato non risulterebbe tale per le liste che lo cercano.
      const azioni = await chiama('GET', `${api}/rentri/fir/${firId}/azioni`, { token })
      if (azioni.stato !== 200) fallisci('lettura di /azioni', azioni.stato, azioni.testo)
    }

    // Formulari preparati e AGGANCIATI (uno per spec che li consuma).
    const chiavi = Object.keys(FIR_PREPARATI) as Array<keyof typeof FIR_PREPARATI>
    for (let i = 1; i <= QUANTI_FORMULARI; i++) {
      const NUMERO_FIR = numeroFir(i)
      const chiave = chiavi.find(k => FIR_PREPARATI[k] === i)
      const gia = await db.fIR.findFirst({
        where: { tenantId: tenant.id, rentriNumeroFir: NUMERO_FIR },
        select: { id: true },
      })
      if (gia) continue

      const codiceEer = chiave === 'pericoloso' ? CER_PERICOLOSO.replace(/ /g, '') : '150106'
      await creaSullaFake({
        numero: NUMERO_FIR,
        stato: (chiave && STATO_INIZIALE_FAKE[chiave]) || 'FirmaProduttoreTrasportatoreIniziale',
        produttore: azienda,
        trasportatore:
          chiave && AZIENDA_TRASPORTATORE.includes(chiave) ? azienda : trasportatoreFittizio,
        destinatario:
          chiave && AZIENDA_DESTINATARIO.includes(chiave) ? azienda : destinatarioFittizio,
        codiceEer,
      })
      // La copia digitale e' caricata dal destinatario (un altro soggetto): l'azienda, produttore, la trova da
      // confermare dopo «Controlla le copie».
      if (chiave === 'copiaRicevuta') {
        const copia = await chiama('POST', `${fake}/__controllo/copie/digitale`, {
          corpo: { numero_fir: NUMERO_FIR, produttore_cf: CF_AZIENDA },
        })
        if (copia.stato !== 201) fallisci('fake: copia digitale', copia.stato, copia.testo)
      }
      // Si aggancia come ESISTENTE a una bozza locale: l'aggancio NUOVO e' provato dai formulari di terzi sotto.
      await agganciaEsistente(
        NUMERO_FIR,
        await creaBozza(chiave === 'pericoloso' ? CER_PERICOLOSO : '15 01 06', {
          produttoreId,
          trasportatoreId:
            chiave && AZIENDA_TRASPORTATORE.includes(chiave)
              ? aziendaTrasportatriceId
              : trasportatoreId,
          destinatarioId:
            chiave && AZIENDA_DESTINATARIO.includes(chiave)
              ? aziendaDestinatariaId
              : destinatarioId,
        })
      )
    }

    // Formulari di TERZI, non agganciati (spec di aggancio). Con le controparti in anagrafica (`nuovo`), con il
    // destinatario assente dall'anagrafica (`controparteAssente`), e uno da agganciare a una bozza libera.
    const creaAnagraficaTerzo = async (
      segmento: 'produttori' | 'trasportatori' | 'destinatari',
      soggetto: Soggetto
    ): Promise<void> => {
      const corpo: Record<string, unknown> = {
        ragioneSociale: soggetto.denominazione,
        partitaIVA: soggetto.cf,
        ...(segmento === 'destinatari' ? { sede } : { sedeLegale: sede }),
        ...(segmento === 'trasportatori'
          ? { numeroIscrizione: `MI/${Math.floor(Math.random() * 900000 + 100000)}` }
          : {}),
        ...(segmento === 'destinatari'
          ? { numeroAutorizzazione: `AUT/${anno}/${Math.floor(Math.random() * 9000 + 1000)}` }
          : {}),
      }
      const r = await chiama('POST', `${api}/registry/${segmento}`, { token, corpo })
      if (r.stato !== 201) fallisci(`POST /registry/${segmento}`, r.stato, r.testo)
    }
    const daAgganciare = async (
      numero: string,
      anagrafica: { produttore: boolean; trasportatore: boolean; destinatario: boolean }
    ): Promise<void> => {
      const gia = await db.fIR.findFirst({
        where: { tenantId: tenant.id, rentriNumeroFir: numero },
        select: { id: true },
      })
      if (gia) return
      const produttore = terzo('Produttore di terzi E2E')
      const trasportatore = terzo('Trasportatore di terzi E2E')
      const destinatario = terzo('Destinatario di terzi E2E')
      if (anagrafica.produttore) await creaAnagraficaTerzo('produttori', produttore)
      if (anagrafica.trasportatore) await creaAnagraficaTerzo('trasportatori', trasportatore)
      if (anagrafica.destinatario) await creaAnagraficaTerzo('destinatari', destinatario)
      await creaSullaFake({
        numero,
        stato: 'FirmaProduttoreTrasportatoreIniziale',
        produttore,
        trasportatore,
        destinatario,
        codiceEer: '150106',
      })
    }
    await daAgganciare(FORMULARI_DA_AGGANCIARE.nuovo, {
      produttore: true,
      trasportatore: true,
      destinatario: true,
    })
    await daAgganciare(FORMULARI_DA_AGGANCIARE.controparteAssente, {
      produttore: true,
      trasportatore: true,
      destinatario: false,
    })
    // Da agganciare a una bozza libera: la bozza e' l'unica locale senza numero RENTRI.
    const esistenteGia = await db.fIR.findFirst({
      where: { tenantId: tenant.id, rentriNumeroFir: FORMULARI_DA_AGGANCIARE.esistente },
      select: { id: true },
    })
    if (!esistenteGia) {
      await creaSullaFake({
        numero: FORMULARI_DA_AGGANCIARE.esistente,
        stato: 'FirmaProduttoreTrasportatoreIniziale',
        produttore: azienda,
        trasportatore: trasportatoreFittizio,
        destinatario: destinatarioFittizio,
        codiceEer: '150106',
      })
      await creaBozza('15 01 06')
    }
  } finally {
    await db.$disconnect()
  }
}

main()
  .then(() => {
    // eslint-disable-next-line no-console
    console.log('prepara-rentri: dati RENTRI dell azienda di test pronti')
  })
  .catch((errore: unknown) => {
    // eslint-disable-next-line no-console
    console.error(errore instanceof Error ? errore.message : errore)
    process.exit(1)
  })
