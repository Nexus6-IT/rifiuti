import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { verificaJwt } from '../auth/jwt-verifier'
import { Archivio } from '../stato/archivio'
import {
  ArchivioCopie,
  CopiaDigitale,
  CopiaCartacea,
  confermaDelRuolo,
  ruoliDelSoggetto,
  soggettiCopiaCartacea,
} from '../stato/copie'
import { numIscrSitoValido } from '../dominio/num-iscr-sito'
import { numeroFirValido } from '../dominio/numero-fir'
import { validaCopiaDigitale } from '../dominio/copia-digitale'
import { validaCopiaCartacea } from '../dominio/copia-cartacea'
import { validaFileCopiaCartacea } from '../dominio/copia-cartacea-file'
import { validaCopiaCartaceaConferma } from '../dominio/copia-cartacea-conferma'
import { inviaProblemDetails } from '../errori/problem-details'

const AUDIENCE = process.env.RENTRI_AUDIENCE ?? 'rentrigov.demo.api'
const PREFISSO = '/formulari/v1.0'

async function autentica(
  richiesta: FastifyRequest,
  risposta: FastifyReply,
  archivio: Archivio
): Promise<{ ok: true; soggetto: string } | { ok: false }> {
  const esito = await verificaJwt(richiesta.headers.authorization, {
    audienceAttesa: AUDIENCE,
    registroReplay: archivio.registroReplay,
  })

  if (!esito.valido) {
    // Come le altre rotte del servizio: il contratto documenta 403
    // "Operazione non consentita" su ogni operazione di questo gruppo, mai 401.
    await inviaProblemDetails(risposta, 403, {
      title: 'Operazione non consentita',
      detail: esito.motivo,
    })
    return { ok: false }
  }

  return { ok: true, soggetto: esito.soggetto }
}

function erroreNumIscrSito(numIscrSito: string): { title: string; detail: string } {
  return {
    title: "Numero iscrizione unita' locale non valido",
    detail: `'${numIscrSito}' non rispetta il pattern num_iscr_sito del contratto.`,
  }
}

function erroreNumeroFir(numeroFir: string): { title: string; detail: string } {
  return {
    title: 'Numero FIR non valido',
    detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
  }
}

// ---- Rappresentazioni di risposta ------------------------------------------

/**
 * Un soggetto della copia digitale. Nell'ELENCO (`CopiaDigitaleRuoloItemResult`, formulari.yaml righe 6766-6790) il
 * codice fiscale e' `identificativo`; nel DETTAGLIO (`CopiaDigitaleRuoloResult`, righe 6791-6816) e' `codice_fiscale`.
 * `data_conferma` e' quella del RUOLO (P10): la conferma data come produttore non vale per il trasportatore.
 */
function ruoloDigitale(
  copia: CopiaDigitale,
  codiceFiscale: string,
  ruolo: 'Produttore' | 'Trasportatore' | 'Intermediario',
  forma: 'elenco' | 'dettaglio'
): Record<string, unknown> {
  const conferma = confermaDelRuolo(copia, ruolo)
  if (forma === 'elenco') {
    return {
      identificativo: codiceFiscale,
      denominazione: null,
      num_iscr_sito: null,
      nome_sito: null,
      data_conferma: conferma?.dataConferma ?? null,
    }
  }
  return {
    codice_fiscale: codiceFiscale,
    denominazione: null,
    num_iscr_sito: null,
    num_iscr_sito_conferma: conferma?.numIscrSito ?? null,
    data_conferma: conferma?.dataConferma ?? null,
    via: null,
    civico: null,
    comune_id: null,
  }
}

function soggettiDigitale(
  copia: CopiaDigitale,
  forma: 'elenco' | 'dettaglio'
): {
  produttore: Record<string, unknown> | null
  trasportatori: Record<string, unknown>[] | null
  intermediari: Record<string, unknown>[] | null
} {
  return {
    produttore: copia.produttoreCodiceFiscale
      ? ruoloDigitale(copia, copia.produttoreCodiceFiscale, 'Produttore', forma)
      : null,
    trasportatori: copia.trasportatoriCodiciFiscali.length
      ? copia.trasportatoriCodiciFiscali.map(cf => ruoloDigitale(copia, cf, 'Trasportatore', forma))
      : null,
    intermediari: copia.intermediariCodiciFiscali.length
      ? copia.intermediariCodiciFiscali.map(cf => ruoloDigitale(copia, cf, 'Intermediario', forma))
      : null,
  }
}

/** Tutti i soggetti a cui la copia e' resa disponibile hanno confermato (quelli noti alla fake). */
function confermataDaTutti(copia: CopiaDigitale): boolean {
  const ruoli: ('Produttore' | 'Trasportatore' | 'Intermediario')[] = [
    ...(copia.produttoreCodiceFiscale ? (['Produttore'] as const) : []),
    ...copia.trasportatoriCodiciFiscali.map(() => 'Trasportatore' as const),
    ...copia.intermediariCodiciFiscali.map(() => 'Intermediario' as const),
  ]
  if (ruoli.length === 0) return copia.conferme.size > 0
  return ruoli.every(r => confermaDelRuolo(copia, r) !== undefined)
}

/**
 * `CopiaDigitaleItemResult` (elenco, formulari.yaml righe 6617-6671).
 *
 * **Divergenze dichiarate**: `data_emissione` e `tipo_accettazione` sono
 * sempre `null` — nessuno dei due è ricavabile da `CopiaDigitaleModel`
 * (che porta solo `num_iscr_sito`/`note`/`xfir`) senza un parser xFIR
 * completo, fuori dall'ambito di questo modulo (v. commento di
 * `CopiaDigitale` in `stato/copie.ts`). I soggetti vengono dal formulario
 * seminato (`soggetti_cf`), non dall'xFIR.
 */
function aItemDigitale(copia: CopiaDigitale): Record<string, unknown> {
  return {
    identificativo: copia.identificativo,
    numero_fir: copia.numeroFir,
    data_emissione: null,
    data_caricamento: copia.dataCaricamento,
    tipo_accettazione: null,
    is_confermata: confermataDaTutti(copia),
    note: copia.note,
    ...soggettiDigitale(copia, 'elenco'),
  }
}

/** `CopiaDigitaleResult` (dettaglio, formulari.yaml righe 6691-6757). */
function aDettaglioDigitale(copia: CopiaDigitale): Record<string, unknown> {
  const { produttore, trasportatori, intermediari } = soggettiDigitale(copia, 'dettaglio')
  return {
    identificativo: copia.identificativo,
    numero_fir: copia.numeroFir,
    data_emissione: null,
    num_iscr_sito: copia.numIscrSitoCaricamento,
    produttore,
    destinatari: null,
    trasportatori,
    intermediari,
    note: copia.note,
    data_caricamento: copia.dataCaricamento,
    codice_fiscale_caricamento: copia.codiceFiscaleCaricamento,
    denominazione_caricamento: null,
    emesso_da_identificativo: null,
    emesso_da_denominazione: null,
  }
}

/** `CopiaCartaceaRuoloResult` (formulari.yaml righe 6513-6533). */
function ruoloCartacea(
  soggetto: { codiceFiscale: string; denominazione: string; numIscrSito?: string | null },
  conferme: CopiaCartacea['conferme']
): Record<string, unknown> {
  const conferma = conferme.get(soggetto.codiceFiscale)
  return {
    codice_fiscale: soggetto.codiceFiscale,
    denominazione: soggetto.denominazione,
    num_iscr_sito: soggetto.numIscrSito ?? null,
    data_conferma: conferma?.dataConferma ?? null,
  }
}

/** `CopiaCartaceaResult` (formulari.yaml righe 6440-6512), usato sia per l'elenco che per il dettaglio (stesso schema nel contratto). */
function aCartaceaResult(copia: CopiaCartacea): Record<string, unknown> {
  return {
    identificativo: copia.identificativo,
    numero_fir: copia.numeroFir,
    data_emissione: copia.dataEmissione,
    num_iscr_sito: copia.numIscrSitoCaricamento,
    produttore: ruoloCartacea(copia.produttore, copia.conferme),
    trasportatori: copia.trasportatori.map(t => ruoloCartacea(t, copia.conferme)),
    intermediari: copia.intermediari.map(i => ruoloCartacea(i, copia.conferme)),
    note: copia.note,
    data_caricamento: copia.dataCaricamento,
    num_iscr_sito_caricamento: copia.numIscrSitoCaricamento,
    codice_fiscale_caricamento: copia.codiceFiscaleCaricamento,
    denominazione_caricamento: null,
    emesso_da_identificativo: null,
    emesso_da_denominazione: null,
  }
}

function aSoggettoCopiaCartacea(soggetto: unknown): {
  codiceFiscale: string
  denominazione: string
  numIscrSito?: string | null
} {
  const s = soggetto as Record<string, unknown>
  return {
    // `codice_fiscale` è il campo corrente; `identificativo` è deprecato in
    // favore di `codice_fiscale` (CopiaCartaceaSoggettoInfo, righe 6555-6564)
    // — la fake legge solo il campo corrente, come il resto del programma.
    codiceFiscale: String(s.codice_fiscale),
    denominazione: String(s.denominazione),
    numIscrSito: typeof s.num_iscr_sito === 'string' ? s.num_iscr_sito : null,
  }
}

interface ParamsUnoSegmento {
  identificativo: string
}
interface ParamsDueSegmenti {
  num_iscr_sito: string
  identificativo: string
}
interface ParamsConfermaDettaglio {
  soggetto: string
  identificativo: string
}

/**
 * Rotte "Copia FIR cartaceo"/"Copia FIR digitale" (formulari.yaml, gruppi
 * `/copia-cartacea/...` righe 2898-3627 e `/copia-digitale/...` righe
 * 3628-4451): restituzione della copia del formulario, obbligo distinto
 * dalla trasmissione dati (`trasmissioni-dati.ts`) — fino al 15/09/2026 la
 * copia cartacea era l'alternativa ammessa alla copia digitale, poi resta
 * solo quest'ultima.
 *
 * Entrambi i cicli di caricamento sono **ASYNC** (🔁 nel summary del
 * contratto): 202 + `TransazioneModel` + header `Location`, stesso schema
 * NONBLOCK_PULL già canonizzato da `transazioni.ts` su
 * `/formulari/v1.0/{transazione_id}/status`/`/result` — riusato qui senza
 * reimplementarlo (stesso principio di `trasmissioni-dati.ts`, endpoint
 * `.../estrai`).
 *
 * **Divergenza dichiarata sul completamento**: a differenza della creazione
 * di un FIR (`Archivio.completaTransazione`, che materializza il
 * `Formulario` SOLO al completamento), qui la copia diventa visibile
 * immediatamente al momento del `POST` — non alla `POST
 * /__controllo/completa-transazione` successiva. Il motivo è strutturale:
 * `Archivio.completaTransazione` collega l'esito a un `Formulario` tramite
 * `richiestaCreazione`/`contestoOperazione`, un meccanismo generico definito
 * in `archivio.ts` (fuori dai file che questo task può toccare) che non sa
 * nulla di `CopiaDigitale`/`CopiaCartacea`. La transazione creata da
 * `archivio.creaTransazione()` esiste comunque ed è interrogabile da
 * `/status`/`/result` — il TEST deve comunque completarla esplicitamente per
 * ottenere un `esito` da `/result` (altrimenti resta "in elaborazione") — ma
 * la copia stessa è già consultabile da subito tramite le rotte di lettura
 * di questo stesso gruppo. E' una divergenza PERMISSIVA (la copia compare
 * prima del previsto), mai una che nasconda un rifiuto dovuto dall'ente.
 *
 * I path deprecati `/copia-{cartacea,digitale}/{transazione_id}/status` e
 * `/result` (in favore dei canonici sotto `/formulari/v1.0/`) sono
 * implementati qui delegando allo stesso `Archivio.leggiTransazione` usato
 * dai canonici, per completezza del contratto (8/8 path cartacei, 10/10
 * digitali).
 */
export function registraRotteCopie(app: FastifyInstance, archivio: Archivio): void {
  const copie = new ArchivioCopie()

  // Canale di controllo (P10): le copie non passano da `Archivio.azzera`, hanno il loro stato.
  app.post<{ Body: { attivo?: boolean } }>(
    '/__controllo/copie/completamento-automatico',
    async richiesta => {
      copie.completamentoAutomatico = richiesta.body?.attivo !== false
      return { attivo: copie.completamentoAutomatico }
    }
  )
  // Canale di controllo (P11): una copia cartacea caricata da UN ALTRO trasportatore, resa disponibile all'azienda in
  // prova (la fake non ha un secondo operatore autenticato). `file_content` e' base64; se manca si usa un PDF minimo.
  app.post<{
    Body: {
      numero_fir: string
      produttore: { codice_fiscale: string; denominazione: string }
      trasportatori?: { codice_fiscale: string; denominazione: string }[]
      intermediari?: { codice_fiscale: string; denominazione: string }[]
      num_iscr_sito_caricamento?: string
      nome_file?: string
      mime?: string
      file_content?: string
      data_emissione?: string
      note?: string
    }
  }>('/__controllo/copie/cartacea', async (richiesta, risposta) => {
    const c = richiesta.body
    if (!c?.numero_fir || !c.produttore?.codice_fiscale) {
      return risposta
        .status(400)
        .send({ errore: 'numero_fir e produttore.codice_fiscale sono obbligatori' })
    }
    const id = archivio.creaTransazione()
    copie.creaCopiaCartacea({
      identificativo: id,
      numeroFir: c.numero_fir,
      numIscrSitoCaricamento: c.num_iscr_sito_caricamento ?? 'OP9999ZZZ999999-ZZ9999',
      fileContent: c.file_content ?? Buffer.from('%PDF-1.4\nscansione di prova').toString('base64'),
      nomeFile: c.nome_file ?? 'scansione.pdf',
      mime: c.mime ?? 'application/pdf',
      dataEmissione: c.data_emissione ?? new Date().toISOString(),
      produttore: aSoggettoCopiaCartacea(c.produttore),
      trasportatori: (c.trasportatori ?? []).map(aSoggettoCopiaCartacea),
      intermediari: (c.intermediari ?? []).map(aSoggettoCopiaCartacea),
      note: c.note ?? null,
      codiceFiscaleCaricamento: c.trasportatori?.[0]?.codice_fiscale ?? null,
    })
    return risposta.status(201).send({ identificativo: id })
  })
  // Canale di controllo (quarta copia): una copia DIGITALE caricata da UN ALTRO soggetto (il destinatario), resa
  // disponibile ai soggetti del formulario indicati; la fake non ha un secondo operatore autenticato. Solo e2e.
  // Nessuna transazione da completare: l'identificativo e' quello di una transazione gia' conclusa.
  app.post<{
    Body: {
      numero_fir: string
      produttore_cf: string
      trasportatori_cf?: string[]
      intermediari_cf?: string[]
      num_iscr_sito_caricamento?: string
      xfir?: string
      note?: string
    }
  }>('/__controllo/copie/digitale', async (richiesta, risposta) => {
    const c = richiesta.body
    if (!c?.numero_fir || !c.produttore_cf) {
      return risposta.status(400).send({ errore: 'numero_fir e produttore_cf sono obbligatori' })
    }
    const id = archivio.creaTransazione()
    copie.creaCopiaDigitale({
      identificativo: id,
      numeroFir: c.numero_fir,
      numIscrSitoCaricamento: c.num_iscr_sito_caricamento ?? 'OP9999ZZZ999999-ZZ9999',
      xfir: c.xfir ?? Buffer.from('xfir di prova').toString('base64'),
      note: c.note ?? null,
      codiceFiscaleCaricamento: null,
      produttoreCodiceFiscale: c.produttore_cf,
      trasportatoriCodiciFiscali: c.trasportatori_cf ?? [],
      intermediariCodiciFiscali: c.intermediari_cf ?? [],
    })
    return risposta.status(201).send({ identificativo: id })
  })
  app.post('/__controllo/copie/azzera', async () => {
    copie.azzera()
    return { azzerato: true }
  })

  // ---------------------------------------------------------------------
  // Copia FIR digitale
  // ---------------------------------------------------------------------

  // POST /copia-digitale/caricamento/{numero_fir} (formulari.yaml righe
  // 3731-3859) e GET /copia-digitale/caricamento/{num_iscr_sito} (righe
  // 3860-3993): condividono la stessa posizione nell'albero delle rotte di
  // find-my-way (un solo parametro dopo il segmento letterale
  // "caricamento") ma con significato diverso per verbo — stesso vincolo
  // (e stessa soluzione, un nome di parametro condiviso) già documentato in
  // `trasmissioni-dati.ts`/`transazioni.ts`.
  app.post<{ Params: ParamsUnoSegmento; Body: unknown }>(
    `${PREFISSO}/copia-digitale/caricamento/:identificativo`,
    async (richiesta, risposta) => {
      const esitoAuth = await autentica(richiesta, risposta, archivio)
      if (!esitoAuth.ok) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, erroreNumeroFir(numeroFir))
      }

      const motivo = validaCopiaDigitale(richiesta.body)
      if (motivo) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Modello dati non valido',
          detail: motivo,
        })
      }

      const corpo = richiesta.body as { num_iscr_sito: string; note?: string | null; xfir: string }
      const formulario = archivio.leggiFormulario(numeroFir)

      // Precondizioni del contratto (formulari.yaml r. 3731): il formulario deve essere `Accettato` o
      // `RespintoAccettatoParzialmente`, e lo stesso xFIR non si carica due volte per la stessa unita' locale.
      // Il controllo sullo stato vale solo se il formulario e' noto alla fake (divergenza permissiva dichiarata:
      // senza formulario seminato si accetta, come prima del P10). Che l'unita' locale sia di recupero/smaltimento
      // o centro di raccolta e che sia il destinatario del formulario NON si verifica: la fake non ha il registro.
      if (
        formulario &&
        formulario.stato !== 'Accettato' &&
        formulario.stato !== 'RespintoAccettatoParzialmente'
      ) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Formulario non nello stato richiesto',
          detail: `Il formulario e' ${formulario.stato}: la copia si carica da Accettato o RespintoAccettatoParzialmente.`,
        })
      }
      if (copie.xfirGiaCaricato(numeroFir, corpo.num_iscr_sito, corpo.xfir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Copia gia caricata',
          detail:
            "Per questa unita' locale risulta gia' caricato lo stesso xFIR per il formulario.",
        })
      }

      // Nessun `richiestaCreazione`: a differenza di "Crea FIR", qui non
      // vogliamo che un test che completa la transazione con un esito a
      // forma libera faccia scattare la materializzazione automatica di un
      // `Formulario` in `Archivio.completaTransazione` (v. commento di
      // testata di questo modulo). L'id della transazione DIVENTA anche
      // l'identificativo della copia (v. commento di
      // `ArchivioCopie.creaCopiaDigitale`).
      const id = archivio.creaTransazione()
      copie.creaCopiaDigitale({
        identificativo: id,
        numeroFir,
        numIscrSitoCaricamento: corpo.num_iscr_sito,
        xfir: corpo.xfir,
        note: corpo.note ?? null,
        codiceFiscaleCaricamento: esitoAuth.soggetto,
        produttoreCodiceFiscale:
          formulario?.soggetti_cf?.produttore ?? formulario?.produttore ?? null,
        trasportatoriCodiciFiscali: formulario?.soggetti_cf?.trasportatori ?? [],
        intermediariCodiciFiscali: formulario?.soggetti_cf?.intermediari ?? [],
      })

      // Canale di controllo: l'ente conclude subito l'elaborazione (di default resta «in elaborazione» finche' un
      // test non la completa). L'identificativo della copia e' l'id della transazione.
      if (copie.completamentoAutomatico) {
        archivio.completaTransazione(id, {
          esito: { identificativo: id },
          tipo: 'CopiaDigitale',
          validazione: [],
          errore: false,
        } as never)
      }

      const rispostaConStato = risposta.status(202)
      if (!richiesta.headers['x-replyto']) {
        rispostaConStato.header('Location', `${PREFISSO}/${id}/status`)
      }
      return rispostaConStato.send({ transazione_id: id })
    }
  )

  app.get<{ Params: ParamsUnoSegmento; Querystring: { numero_fir?: string } }>(
    `${PREFISSO}/copia-digitale/caricamento/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const numIscrSito = richiesta.params.identificativo
      const elenco = copie.elencaCopieDigitaliCaricate(numIscrSito, {
        numeroFir: richiesta.query.numero_fir,
      })
      const totale = elenco.length
      risposta.header('Paging-Page', 1)
      risposta.header('Paging-PageSize', 100)
      risposta.header('Paging-PageCount', Math.max(1, Math.ceil(totale / 100)))
      risposta.header('Paging-TotalRecordCount', totale)
      return elenco.map(aItemDigitale)
    }
  )

  // GET/DELETE /copia-digitale/caricamento/{num_iscr_sito}/{identificativo}
  // (formulari.yaml righe 3994-4103).
  app.get<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-digitale/caricamento/:num_iscr_sito/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      if (!numIscrSitoValido(numIscrSito)) {
        return inviaProblemDetails(risposta, 400, erroreNumIscrSito(numIscrSito))
      }

      const copia = copie.leggiCopiaDigitale(identificativo)
      if (!copia || copia.numIscrSitoCaricamento !== numIscrSito) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      return aDettaglioDigitale(copia)
    }
  )

  app.delete<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-digitale/caricamento/:num_iscr_sito/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      const esito = copie.eliminaCopiaDigitale(numIscrSito, identificativo)
      if (esito === 'non-trovata') {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      if (esito === 'ha-conferme') {
        return inviaProblemDetails(risposta, 400, {
          title: 'Copia gia confermata',
          detail: "Non e' possibile cancellare una copia gia' presa in visione da un soggetto.",
        })
      }
      return risposta.status(204).send()
    }
  )

  // GET .../documento (formulari.yaml righe 4104-4155).
  //
  // **Divergenza dichiarata**: il ramo 204 "No Content" (documentato dal
  // contratto per un documento assente) non e' mai raggiungibile: `xfir` e'
  // un campo obbligatorio di `CopiaDigitaleModel`, quindi ogni copia
  // caricata da questa fake ne ha sempre uno.
  app.get<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-digitale/caricamento/:num_iscr_sito/:identificativo/documento`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      const copia = copie.leggiCopiaDigitale(identificativo)
      if (!copia || copia.numIscrSitoCaricamento !== numIscrSito) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      return { nome_file: null, mime: null, content: copia.xfir }
    }
  )

  // GET /copia-digitale/conferma/{identificativo_soggetto} (formulari.yaml
  // righe 4156-4294) e PUT /copia-digitale/conferma/{num_iscr_sito}/{identificativo}
  // (righe 4391-4451): condividono la posizione a DUE segmenti dopo
  // "conferma" solo per il PUT; il GET elenco e' a un solo segmento e non
  // collide. Il GET dettaglio (righe 4295-4341) e il PUT condividono invece
  // la STESSA posizione a due segmenti — nome di parametro comune
  // (`:soggetto`), rinominato localmente secondo l'operazione (codice
  // fiscale per il GET, num_iscr_sito per il PUT — il contratto usa
  // volutamente due identificatori diversi per le due operazioni).
  app.get<{
    Params: ParamsUnoSegmento
    Querystring: { numero_fir?: string; confermate?: string; ruolo?: string }
  }>(`${PREFISSO}/copia-digitale/conferma/:identificativo`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio)).ok) return

    const identificativoSoggetto = richiesta.params.identificativo
    // `identificativo_soggetto` e' un codice fiscale (11 cifre, o 16 caratteri): un altro valore (es. una partita IVA
    // con prefisso o spazi) e' una richiesta non valida, che l'ente conta verso il ban (423).
    if (!/^([0-9]{11}|[A-Z0-9]{16})$/.test(identificativoSoggetto)) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Identificativo soggetto non valido',
        detail: "L'identificativo del soggetto deve essere un codice fiscale.",
      })
    }
    const elenco = copie.elencaCopieDigitaliPerSoggetto(identificativoSoggetto, {
      ruolo: richiesta.query.ruolo,
      numeroFir: richiesta.query.numero_fir,
      confermate:
        richiesta.query.confermate === undefined
          ? undefined
          : richiesta.query.confermate === 'true',
    })
    const totale = elenco.length
    risposta.header('Paging-Page', 1)
    risposta.header('Paging-PageSize', 100)
    risposta.header('Paging-PageCount', Math.max(1, Math.ceil(totale / 100)))
    risposta.header('Paging-TotalRecordCount', totale)
    return elenco.map(aItemDigitale)
  })

  app.get<{ Params: ParamsConfermaDettaglio }>(
    `${PREFISSO}/copia-digitale/conferma/:soggetto/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const identificativoSoggetto = richiesta.params.soggetto
      const copia = copie.leggiCopiaDigitale(richiesta.params.identificativo)
      if (!copia || ruoliDelSoggetto(copia, identificativoSoggetto).length === 0) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      return aDettaglioDigitale(copia)
    }
  )

  app.put<{
    Params: ParamsConfermaDettaglio
    Querystring: { ruolo?: string; respingi?: string }
  }>(
    `${PREFISSO}/copia-digitale/conferma/:soggetto/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const numIscrSito = richiesta.params.soggetto
      const esito = copie.confermaCopiaDigitale(richiesta.params.identificativo, numIscrSito, {
        ruolo: richiesta.query.ruolo,
        respingi: richiesta.query.respingi === 'true',
      })
      if (esito === 'non-trovata') {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      return risposta.status(204).send()
    }
  )

  app.get<{ Params: ParamsConfermaDettaglio }>(
    `${PREFISSO}/copia-digitale/conferma/:soggetto/:identificativo/documento`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const identificativoSoggetto = richiesta.params.soggetto
      const copia = copie.leggiCopiaDigitale(richiesta.params.identificativo)
      if (!copia || ruoliDelSoggetto(copia, identificativoSoggetto).length === 0) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR digitale non trovata' })
      }
      return { nome_file: null, mime: null, content: copia.xfir }
    }
  )

  // Deprecati: /copia-digitale/{transazione_id}/status e /result
  // (formulari.yaml righe 3628-3730), in favore dei canonici
  // /formulari/v1.0/{transazione_id}/status e /result gia' registrati da
  // `transazioni.ts`. Stessa semantica, delegano allo stesso `Archivio`.
  app.get<{ Params: ParamsUnoSegmento }>(
    `${PREFISSO}/copia-digitale/:identificativo/status`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const transazione = archivio.leggiTransazione(richiesta.params.identificativo)
      if (!transazione) {
        return inviaProblemDetails(risposta, 404, { title: 'Transazione non trovata' })
      }
      if (transazione.stato === 'in_elaborazione') {
        return risposta.status(200).send()
      }
      return risposta
        .status(303)
        .header('Location', `${PREFISSO}/copia-digitale/${richiesta.params.identificativo}/result`)
        .send()
    }
  )

  app.get<{ Params: ParamsUnoSegmento }>(
    `${PREFISSO}/copia-digitale/:identificativo/result`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const transazione = archivio.leggiTransazione(richiesta.params.identificativo)
      if (!transazione) {
        return inviaProblemDetails(risposta, 404, { title: 'Transazione non trovata' })
      }
      if (transazione.stato === 'in_elaborazione') {
        return inviaProblemDetails(risposta, 400, {
          title: 'Richiesta non ancora elaborata',
          detail: "Interrogare /status finche' non risponde 303.",
        })
      }
      return { transazione_id: transazione.id, ...transazione.esito }
    }
  )

  // ---------------------------------------------------------------------
  // Copia FIR cartaceo
  // ---------------------------------------------------------------------

  // POST/GET /copia-cartacea/caricamento/{num_iscr_sito} (formulari.yaml
  // righe 3001-3194): a differenza della digitale, QUI il POST e il GET
  // condividono lo stesso significato di parametro (num_iscr_sito del
  // trasportatore) — nessuna rinomina necessaria.
  app.post<{ Params: { num_iscr_sito: string }; Body: unknown }>(
    `${PREFISSO}/copia-cartacea/caricamento/:num_iscr_sito`,
    async (richiesta, risposta) => {
      const esitoAuth = await autentica(richiesta, risposta, archivio)
      if (!esitoAuth.ok) return

      const numIscrSito = richiesta.params.num_iscr_sito
      if (!numIscrSitoValido(numIscrSito)) {
        return inviaProblemDetails(risposta, 400, erroreNumIscrSito(numIscrSito))
      }

      const motivo = validaCopiaCartacea(richiesta.body)
      if (motivo) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Modello dati non valido',
          detail: motivo,
        })
      }

      const corpo = richiesta.body as Record<string, unknown>

      // Condizioni del contratto (formulari.yaml r. 3001): formato e dimensione del file (dal contenuto), data di
      // emissione non futura, nessuna copia digitale gia' caricata per un FIR accettato per intero. Che la
      // vidimazione non sia annullata NON si verifica: la fake non conserva i numeri vidimati degli altri.
      const motivoFile = validaFileCopiaCartacea(String(corpo.file_content), String(corpo.mime))
      if (motivoFile) {
        return inviaProblemDetails(risposta, 400, {
          title: 'File della copia non valido',
          detail: motivoFile,
        })
      }
      if (Date.parse(String(corpo.data_emissione)) > Date.now()) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Data di emissione non valida',
          detail: 'La data di emissione non puo essere successiva alla data corrente.',
        })
      }
      const formularioCartaceo = archivio.leggiFormulario(String(corpo.numero_fir))
      if (
        formularioCartaceo?.stato === 'Accettato' &&
        copie.haCopiaDigitale(String(corpo.numero_fir))
      ) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Copia digitale gia caricata',
          detail:
            'Per il formulario risulta gia caricata una copia digitale ed e accettato per intero.',
        })
      }

      // V. commento della POST digitale: l'id della transazione diventa
      // anche l'identificativo della copia.
      const id = archivio.creaTransazione()
      copie.creaCopiaCartacea({
        identificativo: id,
        numeroFir: String(corpo.numero_fir),
        numIscrSitoCaricamento: numIscrSito,
        fileContent: String(corpo.file_content),
        nomeFile: String(corpo.nome_file),
        mime: String(corpo.mime),
        dataEmissione: String(corpo.data_emissione),
        produttore: aSoggettoCopiaCartacea(corpo.produttore),
        trasportatori: Array.isArray(corpo.trasportatori)
          ? corpo.trasportatori.map(aSoggettoCopiaCartacea)
          : [],
        intermediari: Array.isArray(corpo.intermediari)
          ? corpo.intermediari.map(aSoggettoCopiaCartacea)
          : [],
        note: typeof corpo.note === 'string' ? corpo.note : null,
        codiceFiscaleCaricamento: esitoAuth.soggetto,
      })

      // Canale di controllo: come per la digitale, l'ente conclude subito se il completamento e' automatico.
      if (copie.completamentoAutomatico) {
        archivio.completaTransazione(id, {
          esito: { identificativo: id },
          tipo: 'CopiaCartacea',
          validazione: [],
          errore: false,
        } as never)
      }

      const rispostaConStato = risposta.status(202)
      if (!richiesta.headers['x-replyto']) {
        rispostaConStato.header('Location', `${PREFISSO}/${id}/status`)
      }
      return rispostaConStato.send({ transazione_id: id })
    }
  )

  app.get<{
    Params: { num_iscr_sito: string }
    Querystring: { numero_fir?: string; confermate?: string }
  }>(`${PREFISSO}/copia-cartacea/caricamento/:num_iscr_sito`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio)).ok) return

    const elenco = copie.elencaCopieCartaceeCaricate(richiesta.params.num_iscr_sito, {
      numeroFir: richiesta.query.numero_fir,
      confermate:
        richiesta.query.confermate === undefined
          ? undefined
          : richiesta.query.confermate === 'true',
    })
    const totale = elenco.length
    risposta.header('Paging-Page', 1)
    risposta.header('Paging-PageSize', 100)
    risposta.header('Paging-PageCount', Math.max(1, Math.ceil(totale / 100)))
    risposta.header('Paging-TotalRecordCount', totale)
    return elenco.map(aCartaceaResult)
  })

  // GET/DELETE /copia-cartacea/caricamento/{num_iscr_sito}/{identificativo}
  // (formulari.yaml righe 3195-3304).
  app.get<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-cartacea/caricamento/:num_iscr_sito/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      if (!numIscrSitoValido(numIscrSito)) {
        return inviaProblemDetails(risposta, 400, erroreNumIscrSito(numIscrSito))
      }

      const copia = copie.leggiCopiaCartacea(identificativo)
      if (!copia || copia.numIscrSitoCaricamento !== numIscrSito) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      return aCartaceaResult(copia)
    }
  )

  app.delete<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-cartacea/caricamento/:num_iscr_sito/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      const esito = copie.eliminaCopiaCartacea(numIscrSito, identificativo)
      if (esito === 'non-trovata') {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      if (esito === 'ha-conferme') {
        return inviaProblemDetails(risposta, 400, {
          title: 'Copia gia confermata',
          detail: "Non e' possibile cancellare una copia gia' presa in carico da un soggetto.",
        })
      }
      return risposta.status(204).send()
    }
  )

  // GET .../documento (formulari.yaml righe 3305-3356). V. divergenza
  // dichiarata sopra per l'analoga rotta digitale: `file_content` e'
  // obbligatorio in `CopiaCartaceaModel`, il ramo 204 non e' raggiungibile.
  app.get<{ Params: ParamsDueSegmenti }>(
    `${PREFISSO}/copia-cartacea/caricamento/:num_iscr_sito/:identificativo/documento`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const { num_iscr_sito: numIscrSito, identificativo } = richiesta.params
      const copia = copie.leggiCopiaCartacea(identificativo)
      if (!copia || copia.numIscrSitoCaricamento !== numIscrSito) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      return { nome_file: copia.nomeFile, mime: copia.mime, content: copia.fileContent }
    }
  )

  // GET/PUT /copia-cartacea/conferma/{identificativo_soggetto}
  // (formulari.yaml righe 3357-3531): stessa posizione per entrambi i verbi,
  // stesso significato di parametro (codice fiscale) — nessuna rinomina.
  app.get<{
    Params: { identificativo: string }
    Querystring: { numero_fir?: string; confermate?: string }
  }>(`${PREFISSO}/copia-cartacea/conferma/:identificativo`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio)).ok) return

    const elenco = copie.elencaCopieCartaceePerSoggetto(richiesta.params.identificativo, {
      numeroFir: richiesta.query.numero_fir,
      confermate:
        richiesta.query.confermate === undefined
          ? undefined
          : richiesta.query.confermate === 'true',
    })
    const totale = elenco.length
    risposta.header('Paging-Page', 1)
    risposta.header('Paging-PageSize', 100)
    risposta.header('Paging-PageCount', Math.max(1, Math.ceil(totale / 100)))
    risposta.header('Paging-TotalRecordCount', totale)
    return elenco.map(aCartaceaResult)
  })

  app.put<{ Params: { identificativo: string }; Body: unknown }>(
    `${PREFISSO}/copia-cartacea/conferma/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const motivo = validaCopiaCartaceaConferma(richiesta.body)
      if (motivo) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Modello dati non valido',
          detail: motivo,
        })
      }

      const corpo = richiesta.body as {
        identificativo: string
        num_iscr_sito?: string | null
        ruolo?: string
        respingi?: boolean
      }
      const identificativoSoggetto = richiesta.params.identificativo
      const esito = copie.confermaCopiaCartacea(corpo.identificativo, identificativoSoggetto, {
        ruolo: corpo.ruolo,
        numIscrSito: corpo.num_iscr_sito,
        respingi: corpo.respingi,
      })
      if (esito === 'nessuna-conferma') {
        return inviaProblemDetails(risposta, 400, {
          title: 'Nessuna conferma da annullare',
          detail:
            "La copia non risulta confermata da questo soggetto: non c'e' nulla da annullare.",
        })
      }
      if (esito === 'non-trovata' || esito === 'soggetto-non-pertinente') {
        // Confine di visibilita' (v. `trasmissioni-dati.ts`): un soggetto non
        // pertinente riceve lo stesso 404 di un identificativo inesistente,
        // mai una rivelazione che la copia esiste per un altro soggetto.
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      return risposta.status(204).send()
    }
  )

  app.get<{ Params: ParamsConfermaDettaglio }>(
    `${PREFISSO}/copia-cartacea/conferma/:soggetto/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const identificativoSoggetto = richiesta.params.soggetto
      const copia = copie.leggiCopiaCartacea(richiesta.params.identificativo)
      const appartiene =
        copia && soggettiCopiaCartacea(copia).some(s => s.codiceFiscale === identificativoSoggetto)
      if (!copia || !appartiene) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      return aCartaceaResult(copia)
    }
  )

  app.get<{ Params: ParamsConfermaDettaglio }>(
    `${PREFISSO}/copia-cartacea/conferma/:soggetto/:identificativo/documento`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const identificativoSoggetto = richiesta.params.soggetto
      const copia = copie.leggiCopiaCartacea(richiesta.params.identificativo)
      const appartiene =
        copia && soggettiCopiaCartacea(copia).some(s => s.codiceFiscale === identificativoSoggetto)
      if (!copia || !appartiene) {
        return inviaProblemDetails(risposta, 404, { title: 'Copia FIR cartaceo non trovata' })
      }
      return { nome_file: copia.nomeFile, mime: copia.mime, content: copia.fileContent }
    }
  )

  // Deprecati: /copia-cartacea/{transazione_id}/status e /result
  // (formulari.yaml righe 2898-3000). V. commento sopra per i corrispettivi
  // digitali: stessa delega ad `Archivio.leggiTransazione`.
  app.get<{ Params: ParamsUnoSegmento }>(
    `${PREFISSO}/copia-cartacea/:identificativo/status`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const transazione = archivio.leggiTransazione(richiesta.params.identificativo)
      if (!transazione) {
        return inviaProblemDetails(risposta, 404, { title: 'Transazione non trovata' })
      }
      if (transazione.stato === 'in_elaborazione') {
        return risposta.status(200).send()
      }
      return risposta
        .status(303)
        .header('Location', `${PREFISSO}/copia-cartacea/${richiesta.params.identificativo}/result`)
        .send()
    }
  )

  app.get<{ Params: ParamsUnoSegmento }>(
    `${PREFISSO}/copia-cartacea/:identificativo/result`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio)).ok) return

      const transazione = archivio.leggiTransazione(richiesta.params.identificativo)
      if (!transazione) {
        return inviaProblemDetails(risposta, 404, { title: 'Transazione non trovata' })
      }
      if (transazione.stato === 'in_elaborazione') {
        return inviaProblemDetails(risposta, 400, {
          title: 'Richiesta non ancora elaborata',
          detail: "Interrogare /status finche' non risponde 303.",
        })
      }
      return { transazione_id: transazione.id, ...transazione.esito }
    }
  )
}
