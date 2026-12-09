import { FastifyInstance } from 'fastify'
import { Archivio, EsitoMessaggio, Formulario } from '../stato/archivio'
import { inviaProblemDetails } from '../errori/problem-details'
import { OperazioneRegistro } from '../stato/registri-operatore'
import { siti } from '../stato/fixture-anagrafiche'
import { applicaNumeroRichiesto } from '../dominio/esito-creazione'

/** Servizi esposti dalla fake (prefisso del percorso). */
const SERVIZI_FAKE = [
  'formulari',
  'ca-rentri',
  'codifiche',
  'anagrafiche',
  'dati-registri',
  'vidimazione-formulari',
]

/**
 * Apparato di prova: prefisso __controllo, inesistente in RENTRI e
 * deliberatamente riconoscibile. Non richiede autenticazione perche' serve
 * ai test per pilotare guasti, popolare l'archivio e completare
 * l'elaborazione asincrona.
 */
export function registraRotteControllo(app: FastifyInstance, archivio: Archivio): void {
  // Guasto: il corpo storico `{stato, volte}` resta valido (tutti i servizi, N richieste). Estensioni: `servizio`
  // (prefisso), `ritardo_ms`, `tipo: 'connessione'`, `per_secondi` (scade da solo), `volte: -1` (finche' non si toglie).
  app.post<{
    Body: {
      stato?: number
      volte?: number
      servizio?: string
      ritardo_ms?: number
      tipo?: string
      per_secondi?: number
    }
  }>('/__controllo/guasto', async (richiesta, risposta) => {
    const c = richiesta.body ?? {}
    if (c.stato === undefined && c.ritardo_ms === undefined && c.tipo === undefined) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: "Serve almeno uno fra 'stato', 'ritardo_ms' e 'tipo'.",
      })
    }
    if (c.tipo !== undefined && c.tipo !== 'connessione') {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: "'tipo' ammette solo 'connessione'.",
      })
    }
    const intero = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
    const errore =
      (c.stato !== undefined && !(intero(c.stato) && c.stato >= 100 && c.stato <= 599)) ||
      (c.volte !== undefined && !(intero(c.volte) && (c.volte >= 1 || c.volte === -1))) ||
      (c.ritardo_ms !== undefined &&
        !(
          typeof c.ritardo_ms === 'number' &&
          Number.isFinite(c.ritardo_ms) &&
          c.ritardo_ms >= 0
        )) ||
      (c.per_secondi !== undefined &&
        !(typeof c.per_secondi === 'number' && Number.isFinite(c.per_secondi) && c.per_secondi > 0))
    if (errore) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: "'stato' 100-599, 'volte' >= 1 o -1, 'ritardo_ms' >= 0, 'per_secondi' > 0.",
      })
    }
    const servizio = c.servizio?.replace(/^\/+|\/+$/g, '') || undefined
    if (servizio && !SERVIZI_FAKE.includes(servizio)) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: `'servizio' deve essere uno fra: ${SERVIZI_FAKE.join(', ')}.`,
      })
    }
    archivio.impostaGuasto({
      stato: c.stato,
      volte: c.volte ?? (c.per_secondi !== undefined ? -1 : 1),
      servizio,
      ritardoMs: c.ritardo_ms,
      tipo: c.tipo === 'connessione' ? 'connessione' : undefined,
      scadeAlMs: c.per_secondi !== undefined ? Date.now() + c.per_secondi * 1000 : undefined,
    })
    return { impostato: true }
  })

  app.delete('/__controllo/guasto', async () => {
    archivio.impostaGuasto(null)
    return { rimosso: true }
  })

  // Stato del `GET /status` di un servizio (`Ok`/`Warning`/`Planned`...). Senza `status` torna `Ok` e vuoto (non c'e' un DELETE: si ripristina cosi' o con /azzera).
  app.post<{
    Body: { servizio?: string; status?: string; warnings?: string[]; planned_notices?: string[] }
  }>('/__controllo/stato-api', async (richiesta, risposta) => {
    const c = richiesta.body ?? {}
    if (!c.servizio) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: "'servizio' e' obbligatorio.",
      })
    }
    if (!SERVIZI_FAKE.includes(c.servizio)) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametri non validi',
        detail: `'servizio' deve essere uno fra: ${SERVIZI_FAKE.join(', ')}.`,
      })
    }
    archivio.impostaStatoApi(c.servizio, {
      status: c.status ?? 'Ok',
      warnings: c.warnings ?? [],
      planned_notices: c.planned_notices ?? [],
    })
    return { impostato: true }
  })

  app.post<{
    Body: {
      transazione_id: string
      errore?: boolean
      validazione?: EsitoMessaggio[]
      esito?: unknown
      tipo?: string
      tempo_elaborazione?: string
      /** Simula un ente difettoso: ammette un numero_fir diverso da quello richiesto. */
      esito_non_conforme?: boolean
    }
  }>('/__controllo/completa-transazione', async (richiesta, risposta) => {
    const transazione = archivio.leggiTransazione(richiesta.body.transazione_id)
    if (!transazione) {
      return inviaProblemDetails(risposta, 404, { title: 'Transazione non trovata' })
    }

    let esito = richiesta.body.esito
    // Creazione riuscita: il numero e' quello richiesto (contratto), mai uno diverso in silenzio.
    if (
      !(richiesta.body.errore ?? false) &&
      transazione.richiestaCreazione &&
      !richiesta.body.esito_non_conforme
    ) {
      const verifica = applicaNumeroRichiesto(transazione.richiestaCreazione, esito)
      if (!verifica.conforme) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Esito non conforme al contratto',
          detail: verifica.motivo,
        })
      }
      esito = verifica.esito
    }

    archivio.completaTransazione(richiesta.body.transazione_id, {
      esito,
      tipo: richiesta.body.tipo,
      validazione: richiesta.body.validazione ?? [],
      errore: richiesta.body.errore ?? false,
      tempo_elaborazione: richiesta.body.tempo_elaborazione,
    })
    return { completata: true }
  })

  // Punto 7 della correzione di fedeltà: senza un modo di popolare
  // l'archivio, nessuno scenario di lettura positiva è verificabile
  // (`Archivio` nasce vuoto e nessuna rotta di dominio scrive un
  // formulario).
  app.post<{ Body: Formulario }>('/__controllo/formulario', async richiesta => {
    archivio.salvaFormulario(richiesta.body)
    return { salvato: true }
  })

  // Ente automatico (solo CI e2e): le transazioni delle operazioni su un formulario esistente si
  // concludono da sole con esito positivo. Vedi `Archivio.completamentoAutomatico`.
  app.post<{ Body?: { attivo?: boolean; creazioni?: boolean } }>(
    '/__controllo/completamento-automatico',
    async richiesta => {
      archivio.completamentoAutomatico = richiesta.body?.attivo !== false
      archivio.creazioniAutomatiche = richiesta.body?.creazioni === true
      return {
        attivo: archivio.completamentoAutomatico,
        creazioni: archivio.creazioniAutomatiche,
      }
    }
  )

  app.post('/__controllo/azzera', async () => {
    archivio.azzera()
    return { azzerato: true }
  })

  // R4 Task 8: simula l'ente che smette di confermare un codice EER tra due
  // cicli di allineamento (v. `Archivio.rimuoviCodiceEer`), stesso motivo e
  // stesso pattern di `/__controllo/formulario`.
  app.post<{ Body: { code: string } }>('/__controllo/rimuovi-codice-eer', async richiesta => {
    const rimosso = archivio.rimuoviCodiceEer(richiesta.body.code)
    return { rimosso }
  })

  // Sito aggiuntivo (solo CI e2e): il backend accetta numeri di sito nel formato dell'ente (`OP1234ABC123456-RM1234`)
  // mentre la fixture ha solo `MI00001234-001/002`. Questo canale aggiunge all'operatore di fixture un'unita' locale
  // col numero chiesto, cosi' i registri dell'azienda di prova hanno una sede nota alla fake. Idempotente.
  app.post<{ Body?: { num_iscr_sito?: string } }>(
    '/__controllo/sito',
    async (richiesta, risposta) => {
      const numero = richiesta.body?.num_iscr_sito?.trim()
      if (!numero) {
        return inviaProblemDetails(risposta, 400, {
          title: 'Parametro non valido',
          detail: "'num_iscr_sito' e' obbligatorio.",
        })
      }
      if (siti.some(s => s.numIscrSito === numero)) {
        return { num_iscr_sito: numero, aggiunto: false }
      }
      const modello = siti[0]
      siti.push({
        ...modello,
        numIscrSito: numero,
        nome: `Sede di prova ${numero}`,
        isSedeLegale: false,
        autorizzazioni: [],
        delegatoDaNumIscrAss: [],
      })
      return { num_iscr_sito: numero, aggiunto: true }
    }
  )

  // Autorizzazione automatica: ogni nuova richiesta di firma remota nasce gia' confermata, come se l'utente
  // toccasse subito il telefono. Solo per la CI e2e; le spec dell'attesa (T9) lo spengono per la loro durata.
  app.post<{ Body?: { attivo?: boolean } }>(
    '/__controllo/autorizzazione-automatica',
    async richiesta => {
      archivio.autorizzazioneAutomatica = richiesta.body?.attivo !== false
      return { attivo: archivio.autorizzazioneAutomatica }
    }
  )

  // R3 Task 3 — firma remota (`ca-rentri`). Simula la conferma dell'utente
  // sul PROPRIO dispositivo con l'app ufficiale RENTRI: e' l'unico modo per
  // far passare una sessione a `AUTORIZZATA`, perche' quel gesto e' per
  // definizione fuori dal nostro backend (che infatti non chiama mai
  // `PUT /credentials/authorize-confirmation`). Se la fake si autorizzasse da
  // sola, nessun test potrebbe distinguere «confermato» da «non ancora
  // confermato».
  app.post<{ Params: { handle: string } }>(
    '/__controllo/ca-rentri/autorizza/:handle',
    async (richiesta, risposta) => {
      const autorizzata = archivio.autorizzaSessioneFirma(richiesta.params.handle)
      if (!autorizzata) {
        return inviaProblemDetails(risposta, 404, { title: 'Autorizzazione non trovata' })
      }
      return { autorizzata: true }
    }
  )

  // C1 — credenziale di firma per persona: registra (o sostituisce) una
  // credenziale con stato pilotabile. Solo codici fiscali sintetici.
  app.post<{
    Body: {
      credentials_id?: string
      user_name?: string | null
      nome_cognome?: string
      stato?: string
      siti?: Array<Record<string, string>>
      is_abbinato_solo_soggetto?: boolean
    }
  }>('/__controllo/ca-rentri/credenziali', async (richiesta, risposta) => {
    const corpo = richiesta.body ?? {}
    if (!corpo.credentials_id || corpo.credentials_id.length !== 9) {
      return inviaProblemDetails(risposta, 400, {
        title: 'Parametro non valido',
        detail: "'credentials_id' deve essere di 9 caratteri.",
      })
    }
    archivio.registraCredenzialeFirma({
      credentialsId: corpo.credentials_id,
      userName: corpo.user_name === undefined ? null : corpo.user_name,
      nomeCognome: corpo.nome_cognome ?? 'Utente di prova',
      stato: corpo.stato ?? 'Attivo',
      siti: corpo.siti ?? [],
      abbinataSoloSoggetto: corpo.is_abbinato_solo_soggetto ?? false,
    })
    return { registrata: true }
  })

  // Quali credenziali hanno firmato (una riga per `sign-hash` riuscito).
  app.get('/__controllo/ca-rentri/firme', async () => ({
    firme: archivio.elencaFirmeRegistrate().map(f => ({
      credentials_id: f.credentialsId,
      handle: f.handle,
    })),
  }))

  // Sessioni di autorizzazione alla firma note alla fake (handle e credenziale): serve a un test end-to-end
  // che, come l'app sul telefono, deve poter confermare la richiesta che il backend ha appena creato.
  app.get('/__controllo/ca-rentri/sessioni', async () => ({
    sessioni: archivio.elencaSessioniFirma().map(sessione => ({
      handle: sessione.handle,
      credentials_id: sessione.credentialsId,
      stato: sessione.stato,
    })),
  }))

  // Simula l'utente che RIFIUTA la firma sul dispositivo: rende raggiungibile
  // lo stato RIFIUTATA, che senza questo canale resterebbe irraggiungibile e
  // lascerebbe il ramo corrispondente di `authorize-check` come codice morto.
  app.post<{ Params: { handle: string } }>(
    '/__controllo/ca-rentri/rifiuta/:handle',
    async (richiesta, risposta) => {
      const rifiutata = archivio.rifiutaSessioneFirma(richiesta.params.handle)
      if (!rifiutata) {
        return inviaProblemDetails(risposta, 404, { title: 'Autorizzazione non trovata' })
      }
      return { rifiutata: true }
    }
  )

  // Porta la scadenza nel passato: verifica il ramo «autorizzazione scaduta»
  // senza far attendere alla suite il tempo reale di `expires_in`.
  app.post<{ Params: { handle: string } }>(
    '/__controllo/ca-rentri/scadi/:handle',
    async (richiesta, risposta) => {
      const scaduta = archivio.scadiSessioneFirma(richiesta.params.handle)
      if (!scaduta) {
        return inviaProblemDetails(risposta, 404, { title: 'Autorizzazione non trovata' })
      }
      return { scaduta: true }
    }
  )

  // Registri dell'operatore (`/operatore/registri`, pezzo E1 del registro eREGI).
  //
  // Esito PERSO: l'operazione viene eseguita ma il chiamante riceve un 5xx o
  // nessuna risposta (connessione chiusa). Riproduce lo scenario che rende non
  // idempotente la POST di apertura: il registro esiste, il client non lo sa.
  // Diverso da `/__controllo/guasto`, che fallisce PRIMA di elaborare.
  app.post<{
    Body: {
      operazione: OperazioneRegistro
      tipo: '5xx' | 'timeout'
      stato?: number
      volte?: number
    }
  }>('/__controllo/registri/esito-perso', async (richiesta, risposta) => {
    const { operazione, tipo, stato, volte } = richiesta.body
    if (
      !['apri', 'modifica', 'chiudi'].includes(operazione) ||
      !['5xx', 'timeout'].includes(tipo)
    ) {
      return inviaProblemDetails(risposta, 400, { title: 'Parametri non validi' })
    }
    archivio.registriOperatore.impostaEsitoPerso(operazione, {
      tipo,
      stato: stato ?? 503,
      volte: volte ?? 1,
    })
    return { impostato: true }
  })

  // Popola un registro gia' esistente (come quelli aperti dal portale), senza
  // passare dalla POST: serve agli scenari "collega da elenco" e a quelli in cui
  // la POST e' andata persa. Non applica le regole di coerenza: e' una scorciatoia
  // dichiarata, non un campo di protocollo.
  app.post<{
    Body: {
      num_iscr_sito: string
      attivita: string[]
      descrizione?: string | null
      attivita_rec_smalt?: string[] | null
      identificativo?: string
      chiuso?: boolean
    }
  }>('/__controllo/registri/registro', async (richiesta, risposta) => {
    const corpo = richiesta.body
    if (!siti.some(s => s.numIscrSito === corpo.num_iscr_sito)) {
      return inviaProblemDetails(risposta, 404, { title: 'Sito non trovato a registro' })
    }
    const registro = archivio.registriOperatore.apri({
      numIscrSito: corpo.num_iscr_sito,
      attivita: corpo.attivita,
      attivitaRecSmalt: corpo.attivita_rec_smalt,
      descrizione: corpo.descrizione,
      identificativo: corpo.identificativo,
      chiuso: corpo.chiuso,
    })
    return { identificativo: registro.identificativo }
  })
}
