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
 * Idempotente: rilanciato non crea un secondo FIR. Solo database e fake locali: rifiuta di partire se
 * `DATABASE_URL` non e' locale o se il target e' di produzione. Mai `DATABASE_URL`/token nei log.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { devLoginTokens } from '../utils/api-client'
import { clientDbLocale, MOTIVO_DB_NON_LOCALE } from '../utils/azienda-di-test'
import { partitaIvaCasualeValida } from '../utils/partita-iva'
import {
  STATO_INIZIALE_FAKE,
  FIR_PREPARATI,
  numeroFirPreparato as numeroFir,
  QUANTI_FORMULARI,
} from '../utils/rentri-dati'
import { getApiUrl, getDevLoginSeedEmail, getRentriFakeUrl, isProductionTarget } from '../utils/env'

const PARTITA_IVA_SEED = '12345678901'
const NUM_ISCR_SITO = 'OP1234ABC000001-AB0001'
/** 9 caratteri, come vuole `/__controllo/ca-rentri/credenziali`. */
const CREDENTIALS_ID_AZIENDA = 'E2EAZIEN1'
const CLIENT_ID_OPERATORE = 'operatore-test'

const FIXTURE_EC = join(__dirname, '..', '..', 'tools', 'rentri-fake', 'test', 'fixture', 'ec')

function fallisci(passo: string, stato: number, corpo: string): never {
  throw new Error(`prepara-rentri: ${passo} ha risposto ${stato}: ${corpo.slice(0, 400)}`)
}

async function chiama(
  metodo: 'GET' | 'POST' | 'PUT',
  url: string,
  opzioni: { token?: string; corpo?: unknown } = {}
): Promise<{ stato: number; testo: string; json: unknown }> {
  const risposta = await fetch(url, {
    method: metodo,
    headers: {
      'content-type': 'application/json',
      ...(opzioni.token ? { Authorization: `Bearer ${opzioni.token}` } : {}),
    },
    body: opzioni.corpo === undefined ? undefined : JSON.stringify(opzioni.corpo),
  })
  const testo = await risposta.text()
  let json: unknown = null
  try {
    json = testo ? JSON.parse(testo) : null
  } catch {
    json = null
  }
  return { stato: risposta.status, testo, json }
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
        codiceFiscale: PARTITA_IVA_SEED,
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
    if (!elenco.includes(NUM_ISCR_SITO)) {
      const creata = await chiama('POST', `${api}/rentri/unita-locali`, {
        token,
        corpo: { numIscrSito: NUM_ISCR_SITO, denominazione: 'Sede di prova E2E' },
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
    for (let i = 1; i <= QUANTI_FORMULARI; i++) {
      const NUMERO_FIR = numeroFir(i)
      const chiave = (Object.keys(FIR_PREPARATI) as Array<keyof typeof FIR_PREPARATI>).find(
        k => FIR_PREPARATI[k] === i
      )
      const gia = await db.fIR.findFirst({
        where: { tenantId: tenant.id, rentriNumeroFir: NUMERO_FIR },
        select: { id: true },
      })
      if (gia) continue

      const formulario = await chiama('POST', `${fake}/__controllo/formulario`, {
        corpo: {
          numero_fir: NUMERO_FIR,
          stato: (chiave && STATO_INIZIALE_FAKE[chiave]) || 'FirmaProduttoreTrasportatoreIniziale',
          produttore: 'Azienda Test SRL',
          identificativo_soggetto: PARTITA_IVA_SEED,
          num_iscr_sito: NUM_ISCR_SITO,
          soggetti_cf: {
            produttore: PARTITA_IVA_SEED,
            destinatario: '00000000002',
            trasportatori: ['00000000001'],
            intermediari: [],
          },
          codice_eer: '150106',
          data_emissione: new Date().toISOString(),
          versione: 1,
          dati_partenza: {
            produttore: {
              denominazione: 'Azienda Test SRL',
              codice_fiscale: PARTITA_IVA_SEED,
              indirizzo: { indirizzo: 'Via Roma', civico: '123' },
            },
            destinatario: {
              denominazione: 'Destinatario E2E SRL',
              codice_fiscale: '00000000002',
              attivita: 'R13',
              indirizzo: { indirizzo: 'Via delle Prove', civico: '2' },
            },
            trasportatori: [
              {
                denominazione: 'Trasportatore E2E SRL',
                codice_fiscale: '00000000001',
                tipo_trasporto: 'Terrestre',
              },
            ],
            rifiuto: {
              codice_eer: '150106',
              provenienza: 'S',
              stato_fisico: 'S',
              quantita: { valore: 100, unita_misura: 'kg' },
            },
          },
        },
      })
      if (formulario.stato !== 200) fallisci('fake: formulario', formulario.stato, formulario.testo)

      const bozza = await chiama('POST', `${api}/fir`, {
        token,
        corpo: {
          produttoreId,
          trasportatoreId,
          destinatarioId,
          rifiuto: { cerCode: '15 01 06', quantita: 100, unitaMisura: 'kg' },
          provenienza: 'SPECIALE',
          tipoTrattaPrincipale: 'TERRESTRE',
        },
      })
      if (bozza.stato !== 201) fallisci('POST /fir', bozza.stato, bozza.testo)
      const firId = (bozza.json as { id: string }).id

      const aggancio = await chiama(
        'POST',
        `${api}/rentri/formulari/${encodeURIComponent(NUMERO_FIR)}/aggancia`,
        { token, corpo: { modalita: 'ESISTENTE', firId } }
      )
      if (aggancio.stato !== 200) {
        fallisci('aggancio del formulario', aggancio.stato, aggancio.testo)
      }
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
