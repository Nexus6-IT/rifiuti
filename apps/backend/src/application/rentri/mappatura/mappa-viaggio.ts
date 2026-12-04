/**
 * Corpi delle due operazioni che completano la fase iniziale di un FIR digitale (FIR in viaggio, P2):
 * `POST /{numero_fir}/quantita` (`QuantitaRifiutoModel`) e `POST /{numero_fir}/trasporto` per il
 * trasporto terrestre (`DatiTrasportoTerrestreModel`).
 *
 * Funzioni PURE e FAIL-CLOSED (stessa regola di `mappa-rifiuto`/`mappa-parti`): un dato mancante o
 * oltre i limiti del contratto solleva {@link DatoMancantePerRentriError}; nessun valore e' inventato.
 * Il giudice dei corpi prodotti e' il validatore del finto RENTRI (v. lo spec accanto).
 *
 * Il corpo di `/quantita` e il blocco `rifiuto.quantita` della creazione hanno gli stessi campi.
 */
import {
  DatiTrasportatoreRentri,
  DatoMancantePerRentriError,
  mappaTrasportatore,
} from './mappa-parti'
import { QuantitaRentri, traduciQuantita } from './mappa-quantita'

/** Limiti del contratto (`formulari.yaml`). */
export const LIMITE_NUMERO_COLLI = 50
export const LIMITE_NOME_CONDUCENTE = 50
export const LIMITE_TARGA = 10
export const LIMITE_PERCORSO = 250
export const LIMITE_ANNOTAZIONI = 10000

/** `QuantitaRifiutoModel`. */
export interface QuantitaRifiutoRentri {
  quantita: QuantitaRentri
  verificato_in_partenza?: boolean
  numero_colli?: string
  rinfusa?: boolean
}

export interface DatiQuantitaInput {
  valore: number
  /** Unita' del FIR (`kg`, `litri`, `t`, ...): la converte {@link traduciQuantita}. */
  unitaMisura: string
  numeroColli?: number | string | null
  rinfusa?: boolean | null
  verificatoInPartenza?: boolean | null
}

/**
 * Mappa quantita', colli, rinfusa e verifica in partenza.
 *
 * Il contratto chiede il numero di colli «in caso non si imposti rinfusa a true»: senza colli e senza
 * rinfusa il corpo non e' completo e si rifiuta qui, prima di arrivare all'ente. Con `rinfusa: true`
 * i colli non si inviano (il rifiuto non e' partizionato in colli).
 */
export function mappaQuantitaRifiuto(input: DatiQuantitaInput): QuantitaRifiutoRentri {
  const quantita = traduciQuantita(input.valore, input.unitaMisura)

  const corpo: QuantitaRifiutoRentri = { quantita }
  if (input.verificatoInPartenza !== undefined && input.verificatoInPartenza !== null) {
    corpo.verificato_in_partenza = input.verificatoInPartenza
  }

  if (input.rinfusa === true) {
    corpo.rinfusa = true
    return corpo
  }

  const colli =
    input.numeroColli === null || input.numeroColli === undefined
      ? ''
      : String(input.numeroColli).trim()
  if (colli === '') {
    throw new DatoMancantePerRentriError(
      'rifiuto',
      'numero_colli',
      'indicare il numero di colli oppure segnare il rifiuto come rinfusa'
    )
  }
  if (colli.length > LIMITE_NUMERO_COLLI) {
    throw new DatoMancantePerRentriError(
      'rifiuto',
      'numero_colli',
      `al massimo ${LIMITE_NUMERO_COLLI} caratteri`
    )
  }
  corpo.numero_colli = colli
  if (input.rinfusa === false) corpo.rinfusa = false
  return corpo
}

/** `DatiTrasportoTerrestreModel`. */
export interface DatiTrasportoTerrestreRentri {
  data_ora_inizio_trasporto: string
  conducente: { nome: string; cognome: string }
  targa_automezzo?: string
  targa_rimorchio?: string
  percorso?: string
  presa_in_carico_rimorchio_precedente?: boolean
  annotazioni?: string
}

export interface DatiTrasportoTerrestreInput {
  conducenteNome: string
  conducenteCognome: string
  targaAutomezzo?: string | null
  targaRimorchio?: string | null
  percorso?: string | null
  dataOraInizioTrasporto: Date
  annotazioni?: string | null
  /** Significativo solo per i trasporti successivi al primo (trasbordo totale): si invia solo se indicato. */
  presaInCaricoRimorchioPrecedente?: boolean | null
}

function pulisci(valore: string | null | undefined): string {
  return (valore ?? '').trim()
}

function richiediTesto(valore: string, campo: string, massimo: number): string {
  if (valore === '') {
    throw new DatoMancantePerRentriError('trasporto', campo)
  }
  if (valore.length > massimo) {
    throw new DatoMancantePerRentriError('trasporto', campo, `al massimo ${massimo} caratteri`)
  }
  return valore
}

function facoltativo(valore: string, campo: string, massimo: number): string | undefined {
  if (valore === '') return undefined
  if (valore.length > massimo) {
    throw new DatoMancantePerRentriError('trasporto', campo, `al massimo ${massimo} caratteri`)
  }
  return valore
}

/**
 * Mappa i dati del trasporto terrestre. Conducente (nome e cognome in campi separati, mai spezzati
 * sull'ultimo spazio) obbligatorio; targhe in maiuscolo (come il gestionale precedente), con almeno una delle due:
 * il contratto vuole la targa dell'automezzo «se non si indica una targa per il rimorchio».
 */
export function mappaDatiTrasportoTerrestre(
  input: DatiTrasportoTerrestreInput
): DatiTrasportoTerrestreRentri {
  const nome = richiediTesto(
    pulisci(input.conducenteNome),
    'conducente.nome',
    LIMITE_NOME_CONDUCENTE
  )
  const cognome = richiediTesto(
    pulisci(input.conducenteCognome),
    'conducente.cognome',
    LIMITE_NOME_CONDUCENTE
  )

  const targaAutomezzo = facoltativo(
    pulisci(input.targaAutomezzo).toUpperCase(),
    'targa_automezzo',
    LIMITE_TARGA
  )
  const targaRimorchio = facoltativo(
    pulisci(input.targaRimorchio).toUpperCase(),
    'targa_rimorchio',
    LIMITE_TARGA
  )
  if (!targaAutomezzo && !targaRimorchio) {
    throw new DatoMancantePerRentriError(
      'trasporto',
      'targa_automezzo',
      "serve la targa dell'automezzo o quella del rimorchio"
    )
  }

  const percorso = facoltativo(pulisci(input.percorso), 'percorso', LIMITE_PERCORSO)
  const annotazioni = facoltativo(pulisci(input.annotazioni), 'annotazioni', LIMITE_ANNOTAZIONI)

  const inizio = input.dataOraInizioTrasporto
  if (!(inizio instanceof Date) || Number.isNaN(inizio.getTime())) {
    throw new DatoMancantePerRentriError(
      'trasporto',
      'data_ora_inizio_trasporto',
      'data e ora di inizio non valide'
    )
  }

  return {
    data_ora_inizio_trasporto: inizio.toISOString(),
    conducente: { nome, cognome },
    ...(targaAutomezzo ? { targa_automezzo: targaAutomezzo } : {}),
    ...(targaRimorchio ? { targa_rimorchio: targaRimorchio } : {}),
    ...(percorso ? { percorso } : {}),
    ...(typeof input.presaInCaricoRimorchioPrecedente === 'boolean'
      ? { presa_in_carico_rimorchio_precedente: input.presaInCaricoRimorchioPrecedente }
      : {}),
    ...(annotazioni ? { annotazioni } : {}),
  }
}

/** `DatiTrasbordoTotaleModel`: il nuovo trasportatore (terrestre) e la sua presa in carico. */
export interface TrasbordoTotaleRentri {
  trasportatore: DatiTrasportatoreRentri
  presa_in_carico: DatiTrasportoTerrestreRentri
}

export interface TrasbordoTotaleInput {
  /** Snapshot del trasportatore dall'anagrafica. */
  trasportatore: {
    ragioneSociale: string
    /** P.IVA, oppure `''` per un privato che ha solo il codice fiscale. */
    partitaIva: string
    codiceFiscale?: string | null
    numeroIscrizioneAlbo?: string | null
  }
  presaInCarico: DatiTrasportoTerrestreInput
}

/**
 * Corpo di `POST /{numero_fir}/trasbordo-totale`. Il contratto ammette solo il trasporto TERRESTRE
 * («Il tipo del trasporto deve essere Terrestre»), quindi `tipo_trasporto` e' fisso. Il codice fiscale del
 * contratto e' la P.IVA della ditta o, per un privato, il suo codice fiscale. Dati del trasporto e Albo
 * seguono le stesse regole fail-closed di `/trasporto` e della creazione.
 */
export function mappaTrasbordoTotale(input: TrasbordoTotaleInput): TrasbordoTotaleRentri {
  const t = input.trasportatore
  const trasportatore = mappaTrasportatore(
    {
      ragioneSociale: pulisci(t.ragioneSociale),
      partitaIVA: pulisci(t.partitaIva) || pulisci(t.codiceFiscale),
      numeroIscrizione: t.numeroIscrizioneAlbo,
    },
    'Terrestre'
  )
  return {
    trasportatore,
    presa_in_carico: mappaDatiTrasportoTerrestre(input.presaInCarico),
  }
}

/**
 * Pattern di `numero_fir` del contratto (stesso di `DatiPartenzaModel.numero_fir`): 4-6 consonanti, progressivo,
 * 1-2 consonanti, con separatori ammessi fra le tre parti.
 */
export const PATTERN_NUMERO_FIR_RENTRI =
  /^([BCDFGHJKLMNPQRSTVWXYZ]{4,6})[ \t-/_]*([0-9]+)[ \t-/_]*([BCDFGHJKLMNPQRSTVWXYZ]{1,2})$/

/** Limite del contratto (`DatiTrasbordoParzialeModel.causale`, `maxLength`). */
export const LIMITE_CAUSALE_TRASBORDO = 1000

/** `DatiTrasbordoParzialeModel`. */
export interface TrasbordoParzialeRentri {
  numero_fir: string
  trasportatore: { denominazione: string; codice_fiscale: string; numero_iscrizione_albo?: string }
  quantita_residua: QuantitaRentri
  causale: string
}

export interface TrasbordoParzialeInput {
  /** Numero FIR del formulario FIGLIO, in cui viene trasbordato parzialmente il rifiuto. */
  numeroFirFiglio: string
  /** Snapshot del trasportatore che prende in carico il rifiuto trasbordato. */
  trasportatore: {
    ragioneSociale: string
    /** P.IVA, oppure `''` per un privato che ha solo il codice fiscale. */
    partitaIva: string
    codiceFiscale?: string | null
    numeroIscrizioneAlbo?: string | null
  }
  /** Quantita' che resta sul formulario d'origine, nell'unita' del FIR (`kg`, `litri`, `t`). */
  quantitaResidua: { valore: number; unitaMisura: string }
  causale: string
}

/**
 * Corpo di `POST /{numero_fir}/trasbordo-parziale` sul formulario d'ORIGINE. Il modello del trasportatore
 * (`DatiTrasportatoreTrasbordoModel`) NON ha il tipo di trasporto, a differenza di quello del trasbordo totale:
 * cosi' com'e' nel contratto. Il numero del figlio non si «aggiusta»: se non rispetta il pattern si rifiuta.
 */
export function mappaTrasbordoParziale(input: TrasbordoParzialeInput): TrasbordoParzialeRentri {
  const numero = pulisci(input.numeroFirFiglio)
  if (!PATTERN_NUMERO_FIR_RENTRI.test(numero)) {
    throw new DatoMancantePerRentriError(
      'trasbordo parziale',
      'numero_fir',
      numero === ''
        ? 'manca il numero del formulario figlio'
        : `il numero "${numero}" non rispetta il formato del contratto RENTRI`
    )
  }
  const causale = pulisci(input.causale)
  if (causale === '') {
    throw new DatoMancantePerRentriError('trasbordo parziale', 'causale')
  }
  if (causale.length > LIMITE_CAUSALE_TRASBORDO) {
    throw new DatoMancantePerRentriError(
      'trasbordo parziale',
      'causale',
      `al massimo ${LIMITE_CAUSALE_TRASBORDO} caratteri`
    )
  }

  const t = input.trasportatore
  // Riusa la normalizzazione (CF/P.IVA, Albo) del trasbordo totale; il tipo di trasporto serve solo al suo
  // modello e qui non si invia.
  const { tipo_trasporto: _tipo, ...trasportatore } = mappaTrasportatore(
    {
      ragioneSociale: pulisci(t.ragioneSociale),
      partitaIVA: pulisci(t.partitaIva) || pulisci(t.codiceFiscale),
      numeroIscrizione: t.numeroIscrizioneAlbo,
    },
    'Terrestre'
  )
  return {
    numero_fir: numero,
    trasportatore,
    quantita_residua: traduciQuantita(
      input.quantitaResidua.valore,
      input.quantitaResidua.unitaMisura
    ),
    causale,
  }
}
