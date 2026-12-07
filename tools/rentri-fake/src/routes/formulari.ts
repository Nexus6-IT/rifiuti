import { createHash, randomUUID } from 'crypto'
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { verificaJwt } from '../auth/jwt-verifier'
import { Archivio } from '../stato/archivio'
import { numeroFirValido } from '../dominio/numero-fir'
import { Operazione, operazioniPerStato } from '../dominio/operazione'
import { inviaProblemDetails } from '../errori/problem-details'
import {
  validaAnnotazione,
  validaDestinatario,
  validaQuantita,
  validaSostaTecnica,
  validaTrasbordoParziale,
  validaTrasbordoTotale,
  validaTrasportoTerrestre,
} from '../dominio/operazioni-viaggio'
import { Transazione } from '../stato/archivio'

type OperazioneTaggata = NonNullable<Transazione['contestoOperazione']>['operazione']

const AUDIENCE = process.env.RENTRI_AUDIENCE ?? 'rentrigov.demo.api'
const PREFISSO = '/formulari/v1.0'

async function autentica(
  richiesta: FastifyRequest,
  risposta: FastifyReply,
  archivio: Archivio
): Promise<boolean> {
  const esito = await verificaJwt(richiesta.headers.authorization, {
    audienceAttesa: AUDIENCE,
    registroReplay: archivio.registroReplay,
  })

  if (!esito.valido) {
    // Il contratto documenta 403 "Operazione non consentita" su ogni
    // operazione (formulari.yaml, es. righe 164-165) e non documenta mai
    // 401. La fake precedente rispondeva 401, un codice che il contratto
    // non prevede su alcuna rotta.
    await inviaProblemDetails(risposta, 403, {
      title: 'Operazione non consentita',
      detail: esito.motivo,
    })
    return false
  }

  return true
}

interface QueryElenco {
  num_iscr_sito?: string
  identificativo_soggetto?: string
}

export function registraRotteFormulari(app: FastifyInstance, archivio: Archivio): void {
  app.get<{ Querystring: QueryElenco }>(`${PREFISSO}/`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio))) return

    // formulari.yaml righe 22-47: uno tra num_iscr_sito e
    // identificativo_soggetto deve essere valorizzato, altrimenti 400. La
    // fake precedente rispondeva 200 a una richiesta nuda.
    const { num_iscr_sito, identificativo_soggetto } = richiesta.query
    if (!num_iscr_sito && !identificativo_soggetto) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri richiesti non specificati',
        detail: "Uno tra 'num_iscr_sito' e 'identificativo_soggetto' e' obbligatorio.",
      })
    }

    const pagingPage = Number(richiesta.headers['paging-page'] ?? 1)
    const pagingPageSize = Number(richiesta.headers['paging-pagesize'] ?? 100)
    // Filtro secondo il contratto: identificativo_soggetto e num_iscr_sito
    // sono mutuamente esclusivi lato client (v. RENTRIApiClient.cercaFormulari);
    // qui si applica quello effettivamente presente in query.
    const elenco = archivio.elencaFormulari({
      identificativoSoggetto: identificativo_soggetto,
      numIscrSito: num_iscr_sito,
    })
    const totale = elenco.length
    const pageCount = Math.max(1, Math.ceil(totale / pagingPageSize))

    // Header dichiarati sulla risposta 200 (formulari.yaml righe 134-157):
    // la fake precedente non li emetteva mai.
    risposta.header('Paging-Page', pagingPage)
    risposta.header('Paging-PageSize', pagingPageSize)
    risposta.header('Paging-PageCount', pageCount)
    risposta.header('Paging-TotalRecordCount', totale)

    // FormularioItemResult (formulari.yaml righe 9686-9800): qui solo i
    // campi che questo task verifica — visibilita_sito_acquisita è quello
    // decisivo, calcolato da `sitiConVisibilita` (v. Archivio).
    return elenco.map(f => ({
      numero_fir: f.numero_fir,
      identificativo_soggetto: f.identificativo_soggetto ?? null,
      num_iscr_sito: f.num_iscr_sito ?? null,
      stato: f.stato,
      visibilita_sito_acquisita: (f.sitiConVisibilita?.length ?? 0) > 0,
    }))
  })

  // /count e /status sono path ufficiali distinti da /{numero_fir}
  // (formulari.yaml righe 4450 e 4578): vanno registrati esplicitamente
  // perché non cadano nel gestore generico sottostante, che altrimenti li
  // maschera dietro un 404 di dominio "Formulario non trovato" — una
  // lacuna che si traveste da comportamento di dominio, invece di essere
  // dichiarata. Qui rispondono 501, riconoscibili come non implementati.
  app.get(`${PREFISSO}/count`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio))) return
    return inviaProblemDetails(risposta, 501, {
      title: 'Non implementato nella fake',
      detail: `GET ${PREFISSO}/count e' un path ufficiale del contratto ma non e' implementato in questa fake (v. FEDELTA.md).`,
    })
  })

  // GET /status (formulari.yaml riga 4578, "Verifica dello stato dell'API")
  // non richiede autenticazione nel contratto: nessun 403 e' documentato
  // per questa operazione.
  app.get(`${PREFISSO}/status`, async (_richiesta, risposta) => {
    return inviaProblemDetails(risposta, 501, {
      title: 'Non implementato nella fake',
      detail: `GET ${PREFISSO}/status e' un path ufficiale del contratto ma non e' implementato in questa fake (v. FEDELTA.md).`,
    })
  })

  // GET /{numero_fir}/stato (formulari.yaml riga 2265, "Consultazione dello
  // stato del formulario"): risposta 200 = InfoFormulario
  // ({versione, stato_formulario}). Nessun parametro oltre al path — a
  // differenza di /azioni sotto, che richiede identificativo_soggetto.
  app.get<{ Params: { identificativo: string } }>(
    `${PREFISSO}/:identificativo/stato`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }

      const formulario = archivio.leggiFormulario(numeroFir)
      if (!formulario) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      return {
        versione: formulario.versione ?? null,
        stato_formulario: formulario.stato,
      }
    }
  )

  // GET /{numero_fir}/azioni (formulari.yaml riga 1330, "Azioni disponibili
  // sul formulario"): risposta 200 = AzioniResult ({versione, stato, azioni}).
  // `identificativo_soggetto` e' OBBLIGATORIO (righe 1348-1353, il CF del
  // soggetto per cui si chiedono le azioni) — a differenza di GET /{numero_fir}
  // e di /stato sopra. `num_iscr_sito` opzionale non e' gestito da questa fake
  // (fuori scope Task 2 R3: acquisirebbe automaticamente la visibilita').
  app.get<{
    Params: { identificativo: string }
    Querystring: { identificativo_soggetto?: string }
  }>(`${PREFISSO}/:identificativo/azioni`, async (richiesta, risposta) => {
    if (!(await autentica(richiesta, risposta, archivio))) return

    const numeroFir = richiesta.params.identificativo
    if (!numeroFirValido(numeroFir)) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Numero FIR non valido',
        detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
      })
    }

    if (!richiesta.query.identificativo_soggetto) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametro richiesto non specificato',
        detail: "'identificativo_soggetto' e' obbligatorio.",
      })
    }

    const formulario = archivio.leggiFormulario(numeroFir)
    if (!formulario) {
      return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
    }

    return {
      versione: formulario.versione ?? null,
      stato: formulario.stato,
      azioni: operazioniPerStato(formulario.stato, {
        noteAnnullamentoGiaPresenti: !!formulario.note,
        ultimaFirmaPresente: !!formulario.ultimaFirma,
        trasbordoTotaleGiaPresente: !!formulario.dati_trasbordo_totale,
      }),
    }
  })

  // POST /{numero_fir}/hash (formulari.yaml riga 1498) e
  // POST /{numero_fir}/acquisizione-firma (riga 531) — R3 Task 3.
  //
  // Entrambe ASYNC: rispondono 202 + TransazioneModel, esattamente come
  // `POST /` in transazioni.ts, e si completano SOLO dal canale di controllo
  // (`/__controllo/completa-transazione`, riusato tale e quale). La fake non
  // decide da sola l'esito di una scrittura: e' il test a stabilire se
  // l'ente accetta o rifiuta, che e' il punto dell'oracolo.
  //
  // Come le altre rotte di dominio, si validano PRIMA il numero FIR (400 di
  // validazione) e l'esistenza del formulario (404), altrimenti un errore di
  // dominio si travestirebbe da transazione accettata.
  const registraOperazioneAsincrona = (
    segmento: string,
    validaCorpo: (corpo: Record<string, unknown>) => string | null,
    operazione?: OperazioneTaggata,
    // Operazioni di `/azioni` che rendono ammessa la chiamata nello stato
    // corrente. Se omesso, nessun controllo (rotte storiche di R3).
    operazioniAmmesse?: Operazione[]
  ): void => {
    app.post<{ Params: { identificativo: string }; Body: Record<string, unknown> }>(
      `${PREFISSO}/:identificativo/${segmento}`,
      async (richiesta, risposta) => {
        if (!(await autentica(richiesta, risposta, archivio))) return

        const numeroFir = richiesta.params.identificativo
        if (!numeroFirValido(numeroFir)) {
          return inviaProblemDetails(risposta, 400, {
            title: 'Numero FIR non valido',
            detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
          })
        }

        const formulario = archivio.leggiFormulario(numeroFir)
        if (!formulario) {
          return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
        }

        // Il contratto elenca gli stati ammessi per ogni operazione e dichiara
        // 403 «Operazione non consentita» (non definisce un errore dedicato
        // allo stato sbagliato: scelta dichiarata in FEDELTA.md §8).
        if (operazioniAmmesse) {
          const disponibili = operazioniPerStato(formulario.stato, {
            noteAnnullamentoGiaPresenti: !!formulario.note,
            ultimaFirmaPresente: !!formulario.ultimaFirma,
            trasbordoTotaleGiaPresente: !!formulario.dati_trasbordo_totale,
          })
          if (!operazioniAmmesse.some(o => disponibili.includes(o))) {
            return inviaProblemDetails(risposta, 403, {
              title: 'Operazione non consentita',
              detail: `Nello stato '${formulario.stato}' del formulario l'operazione non e' ammessa.`,
            })
          }
        }

        const corpo = richiesta.body ?? {}
        const motivo = validaCorpo(corpo)
        if (motivo) {
          return inviaProblemDetails(risposta, 400, {
            title: 'Corpo della richiesta non valido',
            detail: motivo,
          })
        }

        // Collega la transazione al formulario/operazione (R3 Task 4): serve
        // ad `Archivio.completaTransazione` per applicare la macchina a
        // stati minima del ciclo scrivi→firma→esito. `hash` non passa alcun
        // `operazione`: non ha effetto di dominio da applicare.
        const id = archivio.creaTransazione(
          undefined,
          operazione ? { numeroFir, operazione, corpo } : undefined,
          // Esito di `hash` con l'ente automatico: i dati da firmare (HashModel, formulari.yaml).
          segmento === 'hash'
            ? {
                hash_algorithm: '2.16.840.1.101.3.4.2.1',
                digest_to_sign: createHash('sha256')
                  .update(`${numeroFir}:${randomUUID()}`)
                  .digest('base64'),
                token: randomUUID(),
                versione: 1,
              }
            : segmento === 'allegato'
              ? // AllegatoModel: l'ente assegna l'identificativo (intero) dell'allegato caricato.
                { allegato_id: archivio.prossimoAllegatoIdAutomatico() }
              : undefined
        )
        return risposta
          .status(202)
          .header('Location', `${PREFISSO}/${id}/status`)
          .send({ transazione_id: id })
      }
    )
  }

  // DatiPerFirmaModel (formulari.yaml riga 7614): `certificato` obbligatorio,
  // `tipo_firma` opzionale (non inviato dal nostro client, v. il commento di
  // `RENTRIApiClient.richiediHashPerFirma`). Nessun tag `operazione`: `hash`
  // non ha effetto di dominio da applicare al completamento.
  registraOperazioneAsincrona('hash', corpo =>
    typeof corpo.certificato === 'string' && corpo.certificato.trim() !== ''
      ? null
      : "'certificato' e' obbligatorio (DatiPerFirmaModel)."
  )

  // FirmaModel (formulari.yaml riga 9646): certificato + token + firma, tutti
  // obbligatori. Un client che dimenticasse il `token` ricevuto da /hash se ne
  // accorgerebbe qui, non in produzione. Taggata `'AcquisizioneFirma'`: se
  // un'accettazione è in corso (`pendingOperazione`), il completamento di
  // QUESTA transazione fa transitare il formulario allo stato terminale (v.
  // `Archivio.applicaEffettoOperazione`).
  registraOperazioneAsincrona(
    'acquisizione-firma',
    corpo => {
      const mancanti = ['certificato', 'token', 'firma'].filter(
        campo => typeof corpo[campo] !== 'string' || (corpo[campo] as string).trim() === ''
      )
      return mancanti.length === 0
        ? null
        : `Campi obbligatori mancanti (FirmaModel): ${mancanti.join(', ')}.`
    },
    'AcquisizioneFirma'
  )

  // DatiAccettazioneModel (formulari.yaml righe 6828-6862, R3 Task 4):
  // validazione strutturale MINIMA, deliberatamente NON i vincoli
  // condizionali di business (quantita_accettata/causale/motivo per certi
  // tipi) — quelli sono responsabilità del chiamante (`AccettaORespingiFIRUseCase`),
  // l'oracolo verifica il CICLO, non la correttezza del modello dati di
  // scrittura (v. commento di testata del piano).
  registraOperazioneAsincrona(
    'accettazione',
    corpo => {
      if (
        corpo.tipo_accettazione !== 'A' &&
        corpo.tipo_accettazione !== 'P' &&
        corpo.tipo_accettazione !== 'R'
      ) {
        return "'tipo_accettazione' deve essere uno tra 'A', 'P', 'R' (DatiAccettazioneModel)."
      }
      if (typeof corpo.data_ora_arrivo !== 'string' || corpo.data_ora_arrivo.trim() === '') {
        return "'data_ora_arrivo' e' obbligatorio (DatiAccettazioneModel)."
      }
      return null
    },
    'Accettazione'
  )

  // POST /{numero_fir}/annulla-fir (formulari.yaml righe 1232-1329, R3 Task 5,
  // NON /annulla, deprecato riga 1136): NESSUN requestBody nel contratto —
  // nessuna validazione strutturale necessaria (DatiAnnullamentoModel non si
  // applica qui).
  registraOperazioneAsincrona('annulla-fir', () => null, 'Annulla')

  // POST /{numero_fir}/note-annullamento (formulari.yaml righe 1642-1738,
  // R3 Task 5): NoteAnnullamentoModel (righe 9895-9906), un solo campo
  // obbligatorio, `note` (stringa non vuota, max 1024 caratteri).
  registraOperazioneAsincrona(
    'note-annullamento',
    corpo => {
      if (typeof corpo.note !== 'string' || corpo.note.trim() === '') {
        return "'note' e' obbligatorio (NoteAnnullamentoModel)."
      }
      if (corpo.note.length > 1024) {
        return "'note' non puo' superare 1024 caratteri (NoteAnnullamentoModel)."
      }
      return null
    },
    'NoteAnnullamento'
  )

  // POST /{numero_fir}/allegato (formulari.yaml righe 776-881, R3 Task 6):
  // DatiAllegatoModel (righe 6902-6938) — validazione strutturale MINIMA
  // (stesso principio di 'accettazione'/'note-annullamento' sopra: il
  // vincolo di business sulla dimensione, 1 MB, e' responsabilita' del
  // CHIAMANTE, GestisciAllegatiFIRUseCase, verificato PRIMA di raggiungere
  // questa rotta — l'oracolo verifica il CICLO, non la correttezza del
  // modello dati di scrittura). NESSUN effetto di firma (v. operazione.ts):
  // l'allegato viene registrato in archivio non appena la transazione si
  // completa, usando l'`allegato_id` che il TEST dichiara nell'esito (v.
  // `Archivio.applicaEffettoOperazione`, ramo 'Allegato').
  registraOperazioneAsincrona(
    'allegato',
    corpo => {
      if (typeof corpo.content_type !== 'string' || corpo.content_type.trim() === '') {
        return "'content_type' e' obbligatorio (DatiAllegatoModel)."
      }
      if (typeof corpo.nome_file !== 'string' || corpo.nome_file.trim() === '') {
        return "'nome_file' e' obbligatorio (DatiAllegatoModel)."
      }
      if (corpo.nome_file.length > 255) {
        return "'nome_file' non puo' superare 255 caratteri (DatiAllegatoModel)."
      }
      if (typeof corpo.contenuto !== 'string' || corpo.contenuto.trim() === '') {
        return "'contenuto' e' obbligatorio (DatiAllegatoModel)."
      }
      if (
        typeof corpo.identificativo_soggetto !== 'string' ||
        corpo.identificativo_soggetto.trim() === ''
      ) {
        return "'identificativo_soggetto' e' obbligatorio (DatiAllegatoModel)."
      }
      return null
    },
    'Allegato'
  )

  // Operazioni del FIR in viaggio (piano `2026-11-18-rentri-fir-viaggio.md`,
  // P0 T1). Tutte ASYNC (202 + TransazioneModel) e validate contro i modelli
  // del contratto, generati in `schema-*.ts`.
  registraOperazioneAsincrona('quantita', corpo => validaQuantita(corpo), 'Quantita', [
    'DatiQuantita',
    'DatiQuantitaUpdate',
  ])
  registraOperazioneAsincrona('trasporto', corpo => validaTrasportoTerrestre(corpo), 'Trasporto', [
    'Trasporto',
    'TrasportoUpdate',
  ])
  registraOperazioneAsincrona('annotazione', corpo => validaAnnotazione(corpo), 'Annotazione', [
    'Annotazione',
  ])
  registraOperazioneAsincrona('sosta-tecnica', corpo => validaSostaTecnica(corpo), 'SostaTecnica', [
    'SostaTecnica',
  ])
  registraOperazioneAsincrona(
    'trasbordo-totale',
    corpo => validaTrasbordoTotale(corpo),
    'TrasbordoTotale',
    ['TrasbordoTotale']
  )
  registraOperazioneAsincrona(
    'trasbordo-parziale',
    corpo => validaTrasbordoParziale(corpo),
    'TrasbordoParziale',
    ['TrasbordoParziale']
  )
  registraOperazioneAsincrona(
    'destinatario',
    corpo => validaDestinatario(corpo),
    'NuovoDestinatario',
    ['NuovoDestinatario']
  )
  // `reset` e `rollback-firma`: nessun requestBody nel contratto.
  registraOperazioneAsincrona('reset', () => null, 'Reset', ['Reset'])
  registraOperazioneAsincrona('rollback-firma', () => null, 'RollbackFirma', ['RollbackFirma'])

  // POST /{numero_fir}/invia-a-dispositivo (formulari.yaml riga 1583):
  // SINCRONA, 200 senza corpo. `credentials_id` e' obbligatorio. La fake non
  // verifica che la credenziale esista ne' l'associazione all'unita' locale
  // (divergenza permissiva, FEDELTA.md).
  app.post<{ Params: { identificativo: string }; Querystring: { credentials_id?: string } }>(
    `${PREFISSO}/:identificativo/invia-a-dispositivo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }
      if (!richiesta.query.credentials_id) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Parametro richiesto non specificato',
          detail: "'credentials_id' e' obbligatorio.",
        })
      }
      if (!archivio.leggiFormulario(numeroFir)) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      return risposta.status(200).send()
    }
  )

  // DELETE /{numero_fir}/allegato/{allegato_id} (formulari.yaml righe
  // 941-1017, R3 Task 6): nessun corpo nel contratto, l'`allegato_id` viene
  // dal PATH — non riusa `registraOperazioneAsincrona` (un solo parametro di
  // path) ma segue lo stesso schema ASYNC (202 + TransazioneModel).
  app.delete<{ Params: { identificativo: string; allegato_id: string } }>(
    `${PREFISSO}/:identificativo/allegato/:allegato_id`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }
      if (!archivio.leggiFormulario(numeroFir)) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      const allegatoId = Number(richiesta.params.allegato_id)
      if (!Number.isFinite(allegatoId)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'allegato_id non valido',
          detail: `'${richiesta.params.allegato_id}' non e' un intero valido.`,
        })
      }

      const id = archivio.creaTransazione(undefined, {
        numeroFir,
        operazione: 'RimuoviAllegato',
        allegatoId,
      })
      return risposta
        .status(202)
        .header('Location', `${PREFISSO}/${id}/status`)
        .send({ transazione_id: id })
    }
  )

  // GET /{numero_fir}/allegato/{allegato_id} (formulari.yaml righe 882-940,
  // R3 Task 6): SINCRONO (200 diretto, a differenza di POST/DELETE sullo
  // stesso path) — DownloadableBaseResponse (nome_file/mime/content).
  app.get<{ Params: { identificativo: string; allegato_id: string } }>(
    `${PREFISSO}/:identificativo/allegato/:allegato_id`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }
      if (!archivio.leggiFormulario(numeroFir)) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      const allegatoId = Number(richiesta.params.allegato_id)
      const allegato = archivio.leggiAllegato(numeroFir, allegatoId)
      if (!allegato) {
        return inviaProblemDetails(risposta, 404, { title: 'Allegato non trovato' })
      }

      return {
        nome_file: allegato.nome_file,
        mime: allegato.content_type,
        content: allegato.contenuto,
      }
    }
  )

  // GET /{numero_fir}/pdf (formulari.yaml riga 1739, "Stampa PDF del FIR",
  // R3 Task 7): SINCRONO, stessa forma di `DownloadableBaseResponse` di
  // /{numero_fir}/allegato/{allegato_id} sopra. La fake non genera un PDF
  // reale — un contenuto placeholder deterministico, sufficiente per
  // verificare il CICLO (200/204/404), non il contenuto del documento.
  // Il 204 dichiarato dal contratto (righe 1758-1765) è raggiungibile
  // tramite `Formulario.pdfDisponibile === false` (v. archivio.ts): senza
  // questo controllo esplicito dal test, quel ramo del client resterebbe
  // verificato solo per lettura del codice, mai eseguito.
  app.get<{ Params: { identificativo: string } }>(
    `${PREFISSO}/:identificativo/pdf`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }

      const formulario = archivio.leggiFormulario(numeroFir)
      if (!formulario) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      if (formulario.pdfDisponibile === false) {
        return risposta.status(204).send()
      }

      const contenuto = Buffer.from(`%PDF-FAKE ${numeroFir}`, 'utf-8').toString('base64')
      return {
        nome_file: `FIR-${numeroFir}.pdf`,
        mime: 'application/pdf',
        content: contenuto,
      }
    }
  )

  // Nome del parametro `:identificativo` (non `:numero_fir`): questa rotta
  // condivide la posizione nel path con le rotte di transazione registrate
  // da `registraRotteTransazioni` (`/status`, `/result`). find-my-way
  // (router di Fastify) ammette un solo nome di parametro per posizione
  // nell'albero delle rotte: nomi diversi qui e in `transazioni.ts`
  // causerebbero un errore alla registrazione. Il path esterno resta
  // invariato, cambia solo il nome interno del parametro. Le rotte statiche
  // /count e /status sopra hanno comunque priorità su questo segmento
  // generico nel router di find-my-way.
  app.get<{ Params: { identificativo: string } }>(
    `${PREFISSO}/:identificativo`,
    async (richiesta, risposta) => {
      if (!(await autentica(richiesta, risposta, archivio))) return

      const numeroFir = richiesta.params.identificativo

      // formulari.yaml riga 299: un numero_fir mal formato e' un 400 di
      // validazione, non un 404 di dominio — la fake precedente li
      // confondeva.
      if (!numeroFirValido(numeroFir)) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Numero FIR non valido',
          detail: `'${numeroFir}' non rispetta il pattern numero_fir del contratto.`,
        })
      }

      const formulario = archivio.leggiFormulario(numeroFir)
      if (!formulario) {
        return inviaProblemDetails(risposta, 404, { title: 'Formulario non trovato' })
      }

      return formulario
    }
  )
}
