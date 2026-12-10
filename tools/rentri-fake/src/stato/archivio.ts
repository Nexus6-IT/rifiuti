import { createSign, randomUUID } from 'crypto'
import { RegistroReplayMemoria } from '../auth/jwt-verifier'
import { emettiCertificatoAccreditato } from '../auth/ca-test'
import * as codifiche from './fixture-codifiche'
import { LookupItem } from './fixture-codifiche'
import * as anagrafiche from './fixture-anagrafiche'
import { RegistriOperatore } from './registri-operatore'
import { applicaNumeroRichiesto } from '../dominio/esito-creazione'

/**
 * Stato iniziale di un formulario creato con `POST /` (FIR in viaggio, P2). Il contratto non documenta la
 * macchina: dai NOMI degli stati si deduce che con quantita' E trasporto di partenza il formulario nasce in
 * attesa di firma, con la sola quantita' manca il trasporto, con il solo trasporto manca la quantita'.
 * Senza nessuno dei due vale lo stato storico della fake (`InserimentoQuantita`), mantenuto per non
 * cambiare le suite esistenti: il nome piu' fedele sarebbe `InserimentoQuantitaTrasportoIniziale`
 * (divergenza dichiarata in FEDELTA.md).
 */
export function statoInizialeDa(richiesta: Record<string, unknown>): string {
  const partenza = richiesta.dati_partenza as { rifiuto?: { quantita?: unknown } } | undefined
  const haQuantita = partenza?.rifiuto?.quantita !== undefined
  const haTrasporto = richiesta.dati_trasporto_partenza !== undefined
  // Formulario figlio di un trasbordo parziale: il produttore e' quello originario, firma solo il trasportatore
  // (contratto: stato `FirmaTrasportatoreIniziale (per formulario da trasbordo parziale)`).
  const daTrasbordoParziale =
    (richiesta.dati_partenza as { trasbordo_parziale_origine?: unknown } | undefined)
      ?.trasbordo_parziale_origine != null
  if (haQuantita && haTrasporto) {
    return daTrasbordoParziale
      ? 'FirmaTrasportatoreIniziale'
      : 'FirmaProduttoreTrasportatoreIniziale'
  }
  if (haQuantita) return 'InserimentoTrasportoIniziale'
  if (haTrasporto) return 'InserimentoQuantita'
  return 'InserimentoQuantita'
}

const TRANSIZIONE_QUANTITA: Readonly<Record<string, string>> = {
  InserimentoQuantitaTrasportoIniziale: 'InserimentoTrasportoIniziale',
  InserimentoQuantita: 'FirmaProduttoreTrasportatoreIniziale',
}

const TRANSIZIONE_TRASPORTO: Readonly<Record<string, string>> = {
  InserimentoQuantitaTrasportoIniziale: 'InserimentoQuantita',
  InserimentoTrasportoIniziale: 'FirmaProduttoreTrasportatoreIniziale',
}

/**
 * Firme di partenza (FIR in viaggio, P3): `acquisizione-firma` senza operazione pendente nella fase
 * iniziale. Ipotesi dedotta dai NOMI degli stati (FEDELTA.md §8.2, da verificare sulla demo): la firma
 * unica di produttore e trasportatore (o del solo trasportatore) apre il viaggio; quella del solo
 * produttore lascia la firma del trasportatore.
 */
const TRANSIZIONE_FIRMA_PARTENZA: Readonly<Record<string, string>> = {
  FirmaProduttoreTrasportatoreIniziale: 'InserimentoAccettazione',
  FirmaTrasportatoreIniziale: 'InserimentoAccettazione',
  FirmaProduttore: 'FirmaTrasportatoreIniziale',
}

export interface Formulario {
  numero_fir: string
  stato: string
  produttore: string
  /**
   * Codice fiscale di un soggetto coinvolto nel FIR, per cui il formulario e'
   * cercabile (`GET /?identificativo_soggetto=`).
   *
   * Fino alla validazione del modello dati veniva letto da un campo inventato
   * alla radice del corpo — una scorciatoia che reggeva solo perche' la fake
   * accettava qualunque cosa. Ora si ricava da `dati_partenza` (produttore,
   * poi destinatario, poi primo trasportatore), cioe' da dove il contratto
   * mette davvero i soggetti. Il canale di controllo puo' ancora impostarlo
   * direttamente: li' e' una scorciatoia dichiarata, non un campo di
   * protocollo.
   */
  identificativo_soggetto?: string
  /** Unità locale che ha creato il FIR. */
  num_iscr_sito?: string
  /**
   * Codici fiscali dei soggetti del FIR a cui l'ente rende disponibile la copia digitale (FIR in viaggio, P10):
   * produttore, trasportatori e intermediari, ricavati da `dati_partenza` alla creazione (il canale di controllo
   * li puo' impostare). Senza, la copia e' disponibile solo al produttore letto da `produttore` (ipotesi storica).
   */
  soggetti_cf?: {
    produttore?: string
    /** Codice fiscale del destinatario di `dati_partenza` (P12: dati estratti per la trasmissione). */
    destinatario?: string
    trasportatori: string[]
    intermediari: string[]
  }
  /** Codice EER del rifiuto di `dati_partenza` (P12: dati estratti per la trasmissione dei pericolosi). */
  codice_eer?: string
  /** Quando il formulario e' stato creato nella fake (ISO 8601), usato come data di emissione (P12). */
  data_emissione?: string
  /**
   * Unità locali (diverse da quella creatrice) che hanno acquisito la
   * visibilità in ricerca su questo FIR (`POST /acquisizione-visibilita`).
   * Determina `FormularioItemResult.visibilita_sito_acquisita` nella
   * risposta di `GET /`.
   */
  sitiConVisibilita?: string[]
  /**
   * Versione del formulario (`InfoFormulario.versione`/`AzioniResult.versione`,
   * formulari.yaml righe 2265/1330): incrementata a ogni operazione di
   * scrittura reale sull'ente. La fake non la incrementa da sola (nessuna
   * operazione di scrittura esiste ancora, Task 2 R3) — resta il valore
   * impostato dal canale di controllo o `null` di default.
   */
  versione?: number | null
  /**
   * Operazione di dominio in corso su questo formulario, in attesa che la
   * transazione NONBLOCK_PULL che l'ha originata (`POST /accettazione`) si
   * completi (R3 Task 4). Applicata e svuotata da
   * {@link Archivio.applicaEffettoOperazione} quando la SUCCESSIVA
   * `POST /acquisizione-firma` si completa con successo — il meccanismo
   * minimo che dimostra il ciclo scrivi→firma→esito senza replicare l'intera
   * macchina a stati reale dell'ente (fuori scope, v. `operazione.ts`).
   */
  pendingOperazione?:
    | { tipo: 'Accettazione'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'Annulla'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'Annotazione'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'SostaTecnica'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'TrasbordoTotale'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'TrasbordoParziale'; corpo: Record<string, unknown>; statoPrecedente: string }
    | { tipo: 'NuovoDestinatario'; corpo: Record<string, unknown>; statoPrecedente: string }
  /**
   * Ultima firma apposta con successo e non ancora annullata: serve a
   * `rollback-firma` (formulari.yaml riga 2079) per tornare allo stato di
   * attesa firma precedente. Mai registrata per la firma di annullamento, che
   * il contratto esclude dal rollback.
   */
  /**
   * Annotazioni del formulario (`DettaglioFormulario.dati_annotazioni`, `DatiAnnotazioneResultModel`): esposte
   * cosi' come sono da `GET /{numero_fir}`. Una nuova annotazione accettata entra con `dati_firma: null`; la
   * firma la valorizza, il `reset` toglie quella non firmata, il `rollback-firma` la riporta a non firmata.
   */
  dati_annotazioni?: {
    annotazione: string
    identificativo_soggetto: string
    dati_firma: { data_firma: string } | null
  }[]
  /**
   * Soste tecniche del formulario (`DettaglioFormulario.dati_soste_tecniche`, `DatiSostaTecnicaResultModel`):
   * una nuova sosta accettata entra con `dati_firma: null`; la firma la valorizza, il `reset` toglie quella non
   * firmata, il `rollback-firma` la riporta a non firmata.
   */
  dati_soste_tecniche?: {
    luogo_stazionamento: string
    data_ora_sospensione: string
    data_ora_ripresa: string
    dati_firma: { data_firma: string } | null
  }[]
  /**
   * Trasbordo totale (`DettaglioFormulario.dati_trasbordo_totale`, `DatiTrasbordoTotaleResultModel`): UNO solo,
   * come nel contratto. Entra con `presa_in_carico.dati_firma_trasportatore: null` e lo firma il NUOVO
   * trasportatore; il `reset` lo toglie se non firmato, il `rollback-firma` lo riporta a non firmato.
   */
  dati_trasbordo_totale?: {
    trasportatore: Record<string, unknown>
    presa_in_carico: Record<string, unknown> & {
      dati_firma_trasportatore: { data_firma: string } | null
    }
  }
  /**
   * Trasbordi parziali (`DettaglioFormulario.dati_trasbordi_parziali`, `DatiTrasbordoParzialeResultModel[]`): UN
   * ELENCO (se ne possono fare piu'). Ogni trasbordo accettato entra con `dati_firma: null`; la firma (del
   * trasportatore che lo effettua) lo valorizza, il `reset` toglie quello non firmato, il `rollback-firma` lo
   * riporta a non firmato.
   */
  dati_trasbordi_parziali?: (Record<string, unknown> & {
    dati_firma: { data_firma: string } | null
  })[]
  /**
   * Destinazioni successive (`DettaglioFormulario.dati_destinazioni_successive`,
   * `DatiDestinazioniSuccessiveResultModel[]`, FIR in viaggio P8): UN ELENCO, una voce per ogni nuovo destinatario
   * indicato dopo un respingimento. Ogni voce entra con `dati_firma: null` e `accettazione: null`; la firma la
   * valorizza, l'accettazione successiva valorizza `accettazione`, il `reset` toglie la voce non firmata, il
   * `rollback-firma` la riporta a non firmata. Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.7).
   */
  dati_destinazioni_successive?: {
    destinatario: Record<string, unknown>
    accettazione: Record<string, unknown> | null
    dati_firma: { data_firma: string } | null
  }[]
  ultimaFirma?: {
    statoPrecedente: string
    /** Assente per le firme di partenza (P3): non c'era un'operazione in attesa da ripristinare. */
    pending?: NonNullable<Formulario['pendingOperazione']>
  }
  /**
   * Testo delle note di annullamento (R3 Task 5), impostato
   * dall'applicazione dell'effetto `NoteAnnullamento` — non da una firma
   * (quella chiamata non ha stato `Firma*` successivo, v. `operazione.ts`).
   * Usato da `GET /azioni` per distinguere "nota non ancora trasmessa" da
   * "nota già registrata" sullo stato `Annullato`.
   */
  note?: string
  /**
   * Allegati registrati con successo (R3 Task 6, `POST /{numero_fir}/allegato`).
   * L'`id` è quello dichiarato dal test nell'`esito.esito.allegato_id` passato
   * a `/__controllo/completa-transazione` — la fake non lo genera da sola:
   * è l'ente (qui simulato dal test) ad assegnarlo, il client si limita a
   * leggerlo (v. `Archivio.applicaEffettoOperazione`, ramo `'Allegato'`).
   */
  allegati?: AllegatoFake[]
  /**
   * Controlla l'esito di `GET /{numero_fir}/pdf` (R3 Task 7): il contratto
   * dichiara ESPLICITAMENTE 204 "No Content" come esito possibile, distinto
   * dal 200 con `DownloadableBaseResponse` (formulari.yaml righe 1758-1765)
   * — senza un modo per il TEST di scegliere quale dei due esiti simulare,
   * il ramo 204 resterebbe irraggiungibile dalla suite oracolo. `undefined`
   * equivale a `true` (default: il PDF è disponibile).
   */
  pdfDisponibile?: boolean
}

/**
 * Allegato in memoria (R3 Task 6): sottoinsieme minimo di
 * `DatiAllegatoModel`/`DownloadableBaseResponse` sufficiente a far
 * funzionare il ciclo carica→elenca→scarica→elimina della fake.
 */
export interface AllegatoFake {
  id: number
  nome_file: string
  content_type: string
  contenuto: string
}

export type StatoTransazione = 'in_elaborazione' | 'completata'

export interface Guasto {
  /** Stato HTTP da rispondere; assente = nessun errore (solo ritardo o connessione chiusa). */
  stato?: number
  /** Richieste ancora da colpire; `-1` = finche' non si toglie. */
  volte: number
  /** Prefisso del servizio colpito (`formulari`, `vidimazione-formulari`, ...); assente = tutti. */
  servizio?: string
  /** Ritardo prima di rispondere, in millisecondi. */
  ritardoMs?: number
  /** `connessione`: il socket viene chiuso senza alcuna risposta. */
  tipo?: 'connessione'
  /** Istante (ms epoch) in cui il guasto scade da solo. */
  scadeAlMs?: number
}

/** Stato impostabile del `GET /status` di un servizio (`StatusResponse` dei contratti). */
export interface StatoApi {
  status: string
  warnings: string[]
  planned_notices: string[]
}

/**
 * `EsitoMessaggioModel` (formulari.yaml righe 9446-9472): messaggio di
 * validazione allegato all'esito di una transazione.
 */
export interface EsitoMessaggio {
  indice?: number
  campo?: string
  tipo: 'Errore' | 'Avvertimento'
  codice_messaggio?: string
  parametri?: unknown[]
}

/**
 * Sottoinsieme di `EsitoFormularioModel` (formulari.yaml righe 9378-9414)
 * prodotto dal completamento di una transazione: conserva sempre `errore`
 * e `validazione`, i campi con cui il client distingue un esito negativo
 * da un successo. La fake precedente li ignorava del tutto.
 */
export interface EsitoTransazione {
  esito?: unknown
  tipo?: string
  validazione: EsitoMessaggio[]
  errore: boolean
  tempo_elaborazione?: string
}

export interface Transazione {
  id: string
  stato: StatoTransazione
  esito?: EsitoTransazione
  /**
   * Corpo originale di `POST /` (creazione), conservato per collegare
   * l'esito di completamento a un `Formulario` ricercabile (v.
   * {@link Archivio.completaTransazione}). `undefined` per transazioni non
   * di creazione (nessun altro tipo esiste oggi nella fake).
   */
  richiestaCreazione?: Record<string, unknown>
  /**
   * Contesto di un'operazione di dominio diversa dalla creazione (R3 Task 4):
   * quale formulario, quale operazione, quale corpo. Popolato da
   * `registraOperazioneAsincrona` in `formulari.ts` per `accettazione` e
   * `acquisizione-firma` (NON per `hash`, che non ha alcun effetto di dominio
   * da applicare). Usato da {@link Archivio.completaTransazione} per
   * decidere se e quale transizione di stato applicare al completamento.
   */
  contestoOperazione?: {
    numeroFir: string
    operazione:
      | 'Accettazione'
      | 'AcquisizioneFirma'
      | 'Annulla'
      | 'NoteAnnullamento'
      | 'Allegato'
      | 'RimuoviAllegato'
      | 'Quantita'
      | 'Trasporto'
      | 'Annotazione'
      | 'SostaTecnica'
      | 'TrasbordoTotale'
      | 'TrasbordoParziale'
      | 'NuovoDestinatario'
      | 'Reset'
      | 'RollbackFirma'
    corpo?: Record<string, unknown>
    /**
     * `allegato_id` da rimuovere (R3 Task 6, `DELETE /{numero_fir}/allegato/{allegato_id}`):
     * viene dal PATH della richiesta, non da un corpo (il contratto non ne
     * documenta uno per questa operazione) — per questo è un campo separato,
     * non un valore dentro `corpo`.
     */
    allegatoId?: number
  }
}

/**
 * Credenziale di firma remota REGISTRATA dal canale di controllo (C1: una per
 * persona). Senza registrazione la fake usa il materiale unico di sempre.
 */
export interface CredenzialeFirma {
  credentialsId: string
  /** Codice fiscale dell'utilizzatore (`user_name` dello status); `null` se abbinata solo al soggetto. */
  userName: string | null
  nomeCognome: string
  /** Valori dell'enum `Stato` di ca-rentri.yaml. */
  stato: string
  siti: Array<{
    num_iscr_sito?: string
    nome?: string
    indirizzo?: string
    civico?: string
    comune_id?: string
    provincia_id?: string
  }>
  abbinataSoloSoggetto: boolean
}

/** Una firma apposta da `sign-hash`: serve ai test per vedere QUALE credenziale ha firmato. */
export interface FirmaRegistrata {
  credentialsId: string
  handle: string
}

/** Stato di una sessione di autorizzazione alla firma remota (`ca-rentri`). */
export type StatoSessioneFirma = 'IN_ATTESA' | 'AUTORIZZATA' | 'RIFIUTATA'

/**
 * Sessione di autorizzazione creata da `POST /ca-rentri/v1.0/credentials/authorize`
 * e interrogata da `GET /credentials/authorize-check/{handle}`.
 *
 * La fake NON passa da sola a `AUTORIZZATA`: la conferma dell'utente avviene
 * sul dispositivo con l'app ufficiale RENTRI, un gesto che il nostro backend
 * non compie mai. Nella fake lo compie il canale di controllo
 * (`POST /__controllo/ca-rentri/autorizza/{handle}`) — se la fake si
 * autorizzasse da sola, nessun test potrebbe distinguere «l'utente ha
 * confermato» da «l'utente non ha ancora confermato», cioè esattamente la
 * distinzione che questo ciclo esiste per gestire.
 */
export interface SessioneFirma {
  handle: string
  sad: string
  credentialsId: string
  hashes: string[]
  stato: StatoSessioneFirma
  /** Istante (ms epoch) oltre il quale l'autorizzazione non è più valida. */
  scadenzaMs: number
}

/**
 * Durata di default (secondi) della sessione di autorizzazione. NON è più
 * restituita da `POST /credentials/authorize` (che per contratto risponde col
 * solo `handle`): serve a dimensionare il timer della sessione. Il tempo reale
 * concesso da RENTRI non è documentato da alcuna fonte (v. ADR, «Lacune ancora
 * aperte»): è una scelta della fake, non un dato dell'ente.
 *
 * Fedeltà: la fake usa UN solo timer. L'`expires_in` di `authorize-check`
 * è il tempo residuo di quel timer, non una durata nuova del SAD come farebbe
 * l'ente.
 */
export const EXPIRES_IN_DEFAULT_SECONDI = 120

/**
 * Trasmissione dati di un FIR digitale (`POST /trasmissioni/operatore/{num_iscr_sito}`,
 * formulari.yaml righe 5278-5365, R6): a differenza del `Formulario`, questa
 * operazione è **sincrona** (201 immediato, mai un ciclo NONBLOCK_PULL) — il
 * contratto non dichiara alcun `TransazioneModel` per questo path.
 *
 * **Divergenza dichiarata**: `sito_oggetto_trasmissione`/
 * `sito_trasportatore_per_conto_produttore` (`TrasmissioneDatiSitoResult`)
 * espongono qui solo `num_iscr_sito` — la fake non incrocia questo valore con
 * `fixture-anagrafiche.ts` per risolvere denominazione/comune/indirizzo:
 * quel catalogo usa un formato di `num_iscr_sito` diverso da quello richiesto
 * dal pattern del path (`^OP[0-9]{4}[A-Z0-9]{3}[0-9]{6}-[A-Z]{2}[0-9]{4}$`,
 * es. `OP1234ABC000001-AB0001`), quindi nessun sito di fixture vi
 * corrisponderebbe mai. Risolvere l'anagrafica qui richiederebbe allineare
 * due cataloghi indipendenti, fuori dall'ambito di questo task.
 */
export interface TrasmissioneDatiFake {
  identificativo: string
  /** Unità locale del path (`num_iscr_sito`): a chi appartiene la trasmissione. */
  numIscrSito: string
  /** `num_iscr_sito_produttore` (query, invio per conto del produttore), se indicato. */
  numIscrSitoTrasportatorePerContoProduttore?: string
  numeroFir: string
  userName: string
  /** ISO 8601 UTC, valorizzata dalla fake al momento dell'invio. */
  dataTrasmissione: string
  dataEmissione?: string
  codiceEer?: string
  tipo: 'Api' | 'Supporto' | 'AppMobileRentri'
  stato: 'Attivo' | 'Annullato'
  /** Corpo originale `DatiTrasmissioneFormularioModel`, per `TrasmissioneDatiResult.formulario`. */
  formulario: Record<string, unknown>
}

/**
 * Stato in memoria della fake. Volutamente non persistente: ogni avvio
 * riparte pulito, così i test non dipendono dall'ordine di esecuzione.
 */
export class Archivio {
  private formulari = new Map<string, Formulario>()
  private transazioni = new Map<string, Transazione>()
  private guasto: Guasto | null = null
  private statiApi = new Map<string, StatoApi>()
  private sessioniFirma = new Map<string, SessioneFirma>()
  private trasmissioniDati = new Map<string, TrasmissioneDatiFake>()

  /**
   * Materiale crittografico di test della "CA RENTRI" simulata: il
   * certificato restituito da `GET /credentials/info` e la chiave con cui
   * `POST /signatures/sign-hash` firma DAVVERO.
   *
   * Generato una volta sola per istanza di `Archivio` (pigro: la generazione
   * di una coppia RSA 2048 costa ~centinaia di ms, e la maggior parte dei
   * test non tocca la firma remota). NON viene azzerato da {@link azzera}:
   * è materiale di infrastruttura, non stato di scenario, e rigenerarlo a
   * ogni test renderebbe la suite molto più lenta senza alcun guadagno di
   * isolamento.
   */
  private materialeFirmaRemota: { certificatoBase64Der: string; chiavePrivataPem: string } | null =
    null

  /** Credenziali di firma registrate dal controllo (C1), per `credentials_id`. */
  private credenzialiFirma = new Map<string, CredenzialeFirma>()
  /**
   * Materiale proprio di ogni credenziale registrata, chiave `credentials_id|user_name|nome`.
   * Come `materialeFirmaRemota` NON si azzera: la generazione RSA costa e il
   * materiale e' infrastruttura, non stato di scenario.
   */
  private materialePerCredenziale = new Map<
    string,
    { certificatoBase64Der: string; chiavePrivataPem: string }
  >()
  private firmeRegistrate: FirmaRegistrata[] = []

  /**
   * Copia per-istanza del catalogo `codici-eer`, `null` finché nessun test
   * la richiede (in quel caso `codiciEer()` serve ancora l'array statico
   * condiviso `fixture-codifiche.codiciEer`, invariato). Popolata solo da
   * {@link rimuoviCodiceEer} — simula l'ente che smette di confermare un
   * codice tra due allineamenti (R4 Task 8), senza mutare l'array statico
   * condiviso tra tutte le istanze di `Archivio` del processo.
   */
  private codiciEerOverride: LookupItem[] | null = null

  /**
   * Registro anti-replay dei `jti` gia' visti (FEDELTA.md §5.2 punto 3):
   * condiviso da tutte le rotte autenticate tramite `verificaJwt`, azzerato
   * insieme al resto dello stato da `__controllo/azzera`.
   */
  readonly registroReplay = new RegistroReplayMemoria()

  /** Registri aperti con l'API `anagrafiche` (`/operatore/registri`), azzerati con il resto dello stato. */
  readonly registriOperatore = new RegistriOperatore()

  azzera(): void {
    this.formulari.clear()
    this.transazioni.clear()
    this.guasto = null
    this.statiApi.clear()
    this.creazioniAutomatiche = false
    this.codiciEerOverride = null
    this.sessioniFirma.clear()
    this.credenzialiFirma.clear()
    this.firmeRegistrate = []
    this.trasmissioniDati.clear()
    this.registroReplay.azzera()
    this.registriOperatore.azzera()
    // `materialeFirmaRemota` NON si azzera: v. il commento del campo.
  }

  // --- Firma remota (`ca-rentri`, R3 Task 3) --------------------------------

  /**
   * Certificato X.509 (base64 DER) della credenziale di firma remota
   * simulata, servito da `GET /credentials/info?cert_info=true`. È lo stesso
   * certificato la cui chiave privata firma in {@link firmaHash}: un test può
   * quindi verificare DAVVERO la firma con la chiave pubblica estratta da qui.
   */
  certificatoFirmaRemota(credentialsId?: string): string {
    return this.materiale(credentialsId).certificatoBase64Der
  }

  /** Registra (o sostituisce) una credenziale di firma: da quel momento ha materiale proprio. */
  registraCredenzialeFirma(credenziale: CredenzialeFirma): void {
    this.credenzialiFirma.set(credenziale.credentialsId, credenziale)
  }

  leggiCredenzialeFirma(credentialsId: string): CredenzialeFirma | undefined {
    return this.credenzialiFirma.get(credentialsId)
  }

  /** Annota la firma apposta da `sign-hash` (canale di controllo `GET /__controllo/ca-rentri/firme`). */
  registraFirma(firma: FirmaRegistrata): void {
    this.firmeRegistrate.push(firma)
  }

  elencaFirmeRegistrate(): FirmaRegistrata[] {
    return [...this.firmeRegistrate]
  }

  private materiale(credentialsId?: string): {
    certificatoBase64Der: string
    chiavePrivataPem: string
  } {
    const registrata = credentialsId ? this.credenzialiFirma.get(credentialsId) : undefined
    if (registrata) {
      const chiave = `${registrata.credentialsId}|${registrata.userName ?? ''}|${registrata.nomeCognome}`
      let materiale = this.materialePerCredenziale.get(chiave)
      if (!materiale) {
        materiale = emettiCertificatoAccreditato(registrata.nomeCognome, {
          serialNumberSoggetto: registrata.userName ? `TINIT-${registrata.userName}` : undefined,
        })
        this.materialePerCredenziale.set(chiave, materiale)
      }
      return materiale
    }
    if (!this.materialeFirmaRemota) {
      this.materialeFirmaRemota = emettiCertificatoAccreditato('CREDENZIALE-FIRMA-REMOTA-TEST')
    }
    return this.materialeFirmaRemota
  }

  /**
   * `POST /ca-rentri/v1.0/credentials/authorize`: crea una sessione in stato
   * `IN_ATTESA`. Restituisce la sessione creata (`sad`, `handle`, scadenza).
   */
  creaSessioneFirma(
    credentialsId: string,
    hashes: string[],
    expiresInSecondi: number
  ): SessioneFirma {
    const sessione: SessioneFirma = {
      handle: randomUUID(),
      sad: randomUUID(),
      credentialsId,
      hashes,
      stato: this.autorizzazioneAutomatica ? 'AUTORIZZATA' : 'IN_ATTESA',
      scadenzaMs: Date.now() + expiresInSecondi * 1000,
    }
    this.sessioniFirma.set(sessione.handle, sessione)
    return sessione
  }

  leggiSessioneFirma(handle: string): SessioneFirma | undefined {
    return this.sessioniFirma.get(handle)
  }

  /** Tutte le sessioni note: serve a `sign-hash` per risalire dalla `sad` alla sessione. */
  elencaSessioniFirma(): SessioneFirma[] {
    return [...this.sessioniFirma.values()]
  }

  /**
   * Canale di controllo: simula la conferma dell'utente sul proprio
   * dispositivo (che nella realtà chiama `PUT /credentials/authorize-confirmation`
   * — mai il nostro backend). `false` se la sessione non esiste.
   */
  autorizzaSessioneFirma(handle: string): boolean {
    const sessione = this.sessioniFirma.get(handle)
    if (!sessione) return false
    sessione.stato = 'AUTORIZZATA'
    return true
  }

  /**
   * Canale di controllo: simula l'utente che RIFIUTA la firma sul proprio
   * dispositivo. Senza di questo lo stato `RIFIUTATA` sarebbe irraggiungibile
   * e il ramo corrispondente di `authorize-check` resterebbe codice morto —
   * la stessa categoria di difetto (un comportamento dichiarato che nulla può
   * esercitare) che questa fake esiste per evitare.
   */
  rifiutaSessioneFirma(handle: string): boolean {
    const sessione = this.sessioniFirma.get(handle)
    if (!sessione) return false
    sessione.stato = 'RIFIUTATA'
    return true
  }

  /**
   * Canale di controllo: porta la scadenza nel passato, così un test può
   * verificare il ramo «scaduta» senza attendere `expires_in` reale (che
   * renderebbe la suite oracolo lunga minuti per nessun guadagno di fedeltà).
   */
  scadiSessioneFirma(handle: string): boolean {
    const sessione = this.sessioniFirma.get(handle)
    if (!sessione) return false
    sessione.scadenzaMs = Date.now() - 1
    return true
  }

  /** `true` se la sessione è oltre la propria scadenza (calcolata dal tempo, non da un contatore). */
  sessioneFirmaScaduta(sessione: SessioneFirma): boolean {
    return Date.now() > sessione.scadenzaMs
  }

  /**
   * `POST /ca-rentri/v1.0/signatures/sign-hash`: firma DAVVERO il digest con
   * la chiave privata di test.
   *
   * **Divergenza dichiarata dall'ente reale**: RENTRI dichiara `sign_algo`
   * ECDSA-SHA256 su un digest già calcolato (firma «prehash»). Qui si firma
   * con RSA-SHA256 sui byte del digest (`createSign('sha256')`), perché è la
   * combinazione che il verificatore lato backend
   * (`rentri-firma-verifica.util.ts`) può effettivamente verificare con la
   * sola API pubblica di Node — v. il commento di quella funzione per il
   * perché la verifica prehash EC non è realizzabile senza dipendenze nuove.
   * La fake resta quindi utile a provare il CICLO (202 → 200 → firma →
   * acquisizione) e a far passare la verifica locale nel caso positivo, NON a
   * dimostrare la conformità crittografica all'algoritmo dell'ente.
   */
  firmaHash(digestBase64: string, credentialsId?: string): string {
    const firmatore = createSign('sha256')
    firmatore.update(Buffer.from(digestBase64, 'base64'))
    firmatore.end()
    return firmatore.sign(this.materiale(credentialsId).chiavePrivataPem, 'base64')
  }

  /**
   * Firma RSA-SHA256 di un testo con la chiave della credenziale di test
   * (stessa di {@link firmaHash}). Serve a `SignatureValue` dell'eREGI di
   * prova: la firma e' vera ma calcolata sui byte di `SignedInfo` cosi' come
   * scritti, non su una canonicalizzazione C14N (v. `vidimazione-registro-xml.ts`).
   */
  firmaTesto(testo: string): string {
    const firmatore = createSign('sha256')
    firmatore.update(testo, 'utf8')
    firmatore.end()
    return firmatore.sign(this.materiale().chiavePrivataPem, 'base64')
  }

  impostaGuasto(guasto: Guasto | null): void {
    this.guasto = guasto
  }

  /**
   * Restituisce il guasto se ancora attivo per il percorso dato e ne consuma
   * un'occorrenza (con `volte: -1` non se ne consuma nessuna). Senza percorso
   * il filtro per servizio non si applica.
   */
  guastoAttivo(percorso?: string, adesso: number = Date.now()): Guasto | null {
    const guasto = this.guasto
    if (!guasto) {
      return null
    }
    if (guasto.scadeAlMs !== undefined && adesso >= guasto.scadeAlMs) {
      this.guasto = null
      return null
    }
    if (guasto.volte === 0 || guasto.volte < -1) {
      return null
    }
    if (guasto.servizio && percorso !== undefined) {
      const radice = `/${guasto.servizio}`
      if (
        percorso !== radice &&
        !percorso.startsWith(`${radice}/`) &&
        !percorso.startsWith(`${radice}?`)
      ) {
        return null
      }
    }

    if (guasto.volte > 0) {
      guasto.volte -= 1
    }
    return guasto
  }

  impostaStatoApi(servizio: string, stato: StatoApi | null): void {
    if (stato) {
      this.statiApi.set(servizio, stato)
    } else {
      this.statiApi.delete(servizio)
    }
  }

  /** Stato del `GET /status` del servizio: quello impostato, altrimenti `Ok`. */
  statoApi(servizio: string): StatoApi {
    return this.statiApi.get(servizio) ?? { status: 'Ok', warnings: [], planned_notices: [] }
  }

  salvaFormulario(formulario: Formulario): void {
    this.formulari.set(formulario.numero_fir, formulario)
  }

  leggiFormulario(numeroFir: string): Formulario | undefined {
    return this.formulari.get(numeroFir)
  }

  /**
   * Elenca i formulari secondo `GET /` (formulari.yaml righe 15-172).
   * Senza filtro restituisce tutto (uso interno/di test); con
   * `identificativoSoggetto` filtra sul soggetto coinvolto; con
   * `numIscrSito` restituisce i FIR creati in quell'unità locale O per cui
   * quell'unità ha acquisito la visibilità (coerente con la descrizione del
   * parametro, righe 22-33).
   */
  elencaFormulari(filtro?: {
    identificativoSoggetto?: string
    numIscrSito?: string
  }): Formulario[] {
    const tutti = [...this.formulari.values()]

    if (!filtro) {
      return tutti
    }
    if (filtro.identificativoSoggetto) {
      return tutti.filter(f => f.identificativo_soggetto === filtro.identificativoSoggetto)
    }
    if (filtro.numIscrSito) {
      return tutti.filter(
        f =>
          f.num_iscr_sito === filtro.numIscrSito ||
          (f.sitiConVisibilita ?? []).includes(filtro.numIscrSito as string)
      )
    }
    return tutti
  }

  /**
   * `POST /{numero_fir}/acquisizione-visibilita/{num_iscr_sito}`
   * (formulari.yaml riga 657): registra l'unità locale tra quelle con
   * visibilità sul formulario. Restituisce `false` se il formulario non
   * esiste (404 per il chiamante della rotta).
   */
  acquisisciVisibilita(numeroFir: string, numIscrSito: string): boolean {
    const formulario = this.formulari.get(numeroFir)
    if (!formulario) return false

    formulario.sitiConVisibilita = formulario.sitiConVisibilita ?? []
    if (!formulario.sitiConVisibilita.includes(numIscrSito)) {
      formulario.sitiConVisibilita.push(numIscrSito)
    }
    return true
  }

  /**
   * `POST /{numero_fir}/rilascio-visibilita/{num_iscr_sito}` (formulari.yaml
   * riga 2030): operazione inversa di {@link acquisisciVisibilita}. `false`
   * se il formulario non esiste (404 per il chiamante della rotta) — non è
   * un errore se l'unità indicata non aveva comunque la visibilità
   * (idempotente, coerente col contratto che non dichiara un caso distinto
   * per questo).
   */
  rilasciaVisibilita(numeroFir: string, numIscrSito: string): boolean {
    const formulario = this.formulari.get(numeroFir)
    if (!formulario) return false

    formulario.sitiConVisibilita = (formulario.sitiConVisibilita ?? []).filter(
      sito => sito !== numIscrSito
    )
    return true
  }

  /**
   * NONBLOCK_PULL: crea una transazione in stato `in_elaborazione` con
   * identificativo in formato uuid — `TransazioneModel.transazione_id` è
   * `format: uuid` (formulari.yaml righe 10276-10278), non un contatore
   * `TRX-000001` come nella fake precedente. La fake non la completa da
   * sola: il completamento arriva solo dal canale di controllo.
   *
   * `richiestaCreazione`, se indicato, è il corpo di `POST /` (creazione):
   * conservato per collegare l'esito di completamento a un `Formulario`
   * ricercabile (v. {@link completaTransazione}).
   *
   * `contestoOperazione`, se indicato (R3 Task 4), collega la transazione a
   * un'operazione di dominio su un formulario ESISTENTE (`accettazione`,
   * `acquisizione-firma`): {@link completaTransazione} lo usa per applicare
   * la transizione di stato corrispondente. Parametro opzionale in coda per
   * compatibilità con le chiamate esistenti che non lo passano (creazione).
   */
  creaTransazione(
    richiestaCreazione?: Record<string, unknown>,
    contestoOperazione?: Transazione['contestoOperazione'],
    esitoAutomatico?: unknown
  ): string {
    const id = randomUUID()
    this.transazioni.set(id, {
      id,
      stato: 'in_elaborazione',
      richiestaCreazione,
      contestoOperazione,
    })
    // «Ente automatico»: solo per la CI end-to-end, dove nessun test conclude a mano le transazioni.
    // Le CREAZIONI (`richiestaCreazione`) restano sempre manuali: il loro esito porta il numero del FIR.
    if (this.completamentoAutomatico && !richiestaCreazione) {
      this.completaTransazione(id, {
        esito: esitoAutomatico ?? {},
        validazione: [],
        errore: false,
      })
    } else if (this.completamentoAutomatico && this.creazioniAutomatiche && richiestaCreazione) {
      // Opt-in (es. il trasbordo parziale, che crea un formulario figlio e ne aspetta l'esito): l'ente attribuisce il
      // numero richiesto, come da contratto.
      const verifica = applicaNumeroRichiesto(richiestaCreazione, {})
      this.completaTransazione(id, {
        esito: verifica.conforme ? verifica.esito : {},
        validazione: [],
        errore: false,
      })
    }
    return id
  }

  /**
   * Se attivo, le transazioni delle OPERAZIONI su un formulario esistente (hash, firma, quantita',
   * trasporto, annullamento, ...) si concludono da sole con esito positivo, come farebbe l'ente senza
   * guasti. Default spento: la fake non decide da sola l'esito di una scrittura (i test di conformita'
   * lo concludono dal canale di controllo). Lo accende la CI e2e (`RENTRI_FAKE_COMPLETAMENTO_AUTOMATICO=1`
   * all'avvio, oppure `POST /__controllo/completamento-automatico`).
   */
  completamentoAutomatico = process.env.RENTRI_FAKE_COMPLETAMENTO_AUTOMATICO === '1'

  /**
   * Opt-in, solo con `completamentoAutomatico` acceso: anche le CREAZIONI si concludono da sole. Spento di default
   * (le spec che completano a mano l'esito di una creazione lo trovano com'e'); lo accende, per la sua durata, la
   * spec che ne ha bisogno, da `POST /__controllo/completamento-automatico` con `creazioni: true`.
   */
  creazioniAutomatiche = false

  /**
   * Se attivo, ogni richiesta di autorizzazione alla firma remota nasce gia' `AUTORIZZATA`: simula l'utente che
   * conferma subito sul telefono. Senza, il backend aspetta la conferma fino a `ATTESA_MASSIMA_INVOCAZIONE_MS`
   * (20 s) prima di rispondere `IN_ATTESA`: e' il tempo che le operazioni con firma impiegavano nella CI e2e.
   * Default spento (la conferma e' un gesto fuori dal backend e i test di conformita' devono poter vedere
   * `IN_ATTESA`); lo accende `RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA=1` o
   * `POST /__controllo/autorizzazione-automatica`. Le spec che provano proprio l'attesa lo spengono.
   */
  autorizzazioneAutomatica = process.env.RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA === '1'

  private contatoreAllegatiAutomatici = 0

  /** Identificativo intero dell'allegato per l'ente automatico (progressivo di processo). */
  prossimoAllegatoIdAutomatico(): number {
    this.contatoreAllegatiAutomatici += 1
    return this.contatoreAllegatiAutomatici
  }

  leggiTransazione(id: string): Transazione | undefined {
    return this.transazioni.get(id)
  }

  /**
   * Completa la transazione e, se l'esito è quello di una creazione riuscita
   * (`EsitoNuovoFormularioModel` con `numero_fir` valorizzato, `errore:
   * false`), registra il formulario risultante in archivio: senza questo
   * collegamento nessun formulario creato tramite il ciclo NONBLOCK_PULL
   * sarebbe mai trovabile da `GET /` o `GET /{numero_fir}` — un gap della
   * fake precedente, che gestiva transazione ed esito senza mai produrre un
   * `Formulario` cercabile.
   */
  completaTransazione(id: string, esito: EsitoTransazione): void {
    const transazione = this.transazioni.get(id)
    if (!transazione) return
    transazione.stato = 'completata'
    transazione.esito = esito

    const numeroFir = this.estraiNumeroFirDaEsito(esito)
    if (numeroFir && !esito.errore) {
      const richiesta = transazione.richiestaCreazione ?? {}
      this.salvaFormulario({
        numero_fir: numeroFir,
        stato: typeof richiesta.stato === 'string' ? richiesta.stato : statoInizialeDa(richiesta),
        produttore: denominazioneProduttore(richiesta),
        identificativo_soggetto: identificativoSoggettoDa(richiesta),
        soggetti_cf: soggettiCfDa(richiesta),
        codice_eer: codiceEerDa(richiesta),
        data_emissione: new Date().toISOString(),
        num_iscr_sito:
          typeof richiesta.num_iscr_sito === 'string' ? richiesta.num_iscr_sito : undefined,
      })
    }

    if (!esito.errore && transazione.contestoOperazione) {
      this.applicaEffettoOperazione(transazione.contestoOperazione, esito)
    }
  }

  /**
   * Macchina a stati MINIMA per il ciclo scrivi→firma→esito (R3 Task 4),
   * volutamente non una replica della macchina reale dell'ente (v. commento
   * di testata di `operazione.ts`):
   *
   * - `accettazione` completata con successo → il formulario passa a
   *   `FirmaAccettazione` e memorizza `tipo_accettazione` come operazione
   *   pendente (non applica ancora l'esito finale: manca ancora la firma).
   * - `acquisizione-firma` completata con successo E un'operazione pendente
   *   di tipo `Accettazione` presente → il formulario transita allo stato
   *   terminale (`A` → `Accettato`; `P`/`R` → `RespintoAccettatoParzialmente`)
   *   e l'operazione pendente viene svuotata.
   * - `annulla-fir` completata con successo (R3 Task 5) → il formulario
   *   passa a `FirmaAnnullamento` e memorizza un'operazione pendente di tipo
   *   `Annulla` (nessun corpo rilevante: il contratto non ne ha uno).
   * - `acquisizione-firma` completata con successo E un'operazione pendente
   *   di tipo `Annulla` presente → il formulario transita a `Annullato`.
   * - `note-annullamento` completata con successo (R3 Task 5) → **nessuna
   *   firma successiva** (a differenza di `annulla-fir`, v. `operazione.ts`):
   *   l'effetto (`formulario.note`) si applica subito al completamento della
   *   transazione, non c'è un `pendingOperazione` da attendere.
   *
   * **Non regressivo per costruzione**: le suite che seminano il formulario
   * direttamente in `FirmaAccettazione`/`FirmaAnnullamento` via
   * `/__controllo/formulario` (es. `rentri-firma-operazione.oracolo.spec.ts`)
   * non passano mai da `accettazione`/`annulla-fir`, quindi il formulario non
   * ha mai `pendingOperazione` — il ramo sotto per `acquisizione-firma` non
   * scatta e lo stato resta quello seminato dal test, esattamente come prima
   * di questo task.
   *
   * - `allegato` completata con successo (R3 Task 6) → **nessuno stato
   *   cambia** (il contratto dichiara che l'allegato non necessita di firma,
   *   v. `operazione.ts`): la fake registra l'allegato in
   *   `formulario.allegati` usando l'`allegato_id` dichiarato dal TEST in
   *   `esito.esito.allegato_id` — è l'ente (qui il test) ad assegnarlo, non
   *   la fake, esattamente come per `numero_fir` in `estraiNumeroFirDaEsito`.
   *   Senza un `allegato_id` leggibile nell'esito, nessun allegato viene
   *   registrato (coerente col client, che nello stesso caso non crea la
   *   riga locale — v. `GestisciAllegatiFIRUseCase`).
   * - `rimuovi-allegato` completata con successo → rimuove dall'array
   *   l'allegato il cui id è quello del PATH della `DELETE` originale
   *   (`contesto.allegatoId`), non un valore letto dall'esito.
   */
  private applicaEffettoOperazione(
    contesto: NonNullable<Transazione['contestoOperazione']>,
    esito: EsitoTransazione
  ): void {
    const formulario = this.formulari.get(contesto.numeroFir)
    if (!formulario) return

    if (contesto.operazione === 'Accettazione') {
      formulario.pendingOperazione = {
        tipo: 'Accettazione',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      // Dopo un nuovo destinatario FIRMATO l'accettazione e' quella del destinatario successivo.
      formulario.stato = (formulario.dati_destinazioni_successive ?? []).some(
        x => x.dati_firma !== null
      )
        ? 'FirmaAccettazioneSuccessiva'
        : 'FirmaAccettazione'
      return
    }

    if (contesto.operazione === 'Annulla') {
      formulario.pendingOperazione = {
        tipo: 'Annulla',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaAnnullamento'
      return
    }

    // Annotazione (FIR in viaggio, P4): il formulario passa a `FirmaAnnotazione` e, firmata, torna allo stato
    // di prima (viaggio o esito). Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.3, da verificare sulla demo).
    if (contesto.operazione === 'Annotazione') {
      formulario.pendingOperazione = {
        tipo: 'Annotazione',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaAnnotazione'
      formulario.dati_annotazioni = [
        ...(formulario.dati_annotazioni ?? []),
        {
          annotazione: String(contesto.corpo?.annotazione ?? ''),
          identificativo_soggetto: String(contesto.corpo?.identificativo_soggetto ?? ''),
          dati_firma: null,
        },
      ]
      return
    }

    // Sosta tecnica (FIR in viaggio, P5): stessa macchina dell'annotazione, con la firma del trasportatore
    // (`FirmaSostaTecnica`). Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.4, da verificare sulla demo).
    if (contesto.operazione === 'SostaTecnica') {
      formulario.pendingOperazione = {
        tipo: 'SostaTecnica',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaSostaTecnica'
      formulario.dati_soste_tecniche = [
        ...(formulario.dati_soste_tecniche ?? []),
        {
          luogo_stazionamento: String(contesto.corpo?.luogo_stazionamento ?? ''),
          data_ora_sospensione: String(contesto.corpo?.data_ora_sospensione ?? ''),
          data_ora_ripresa: String(contesto.corpo?.data_ora_ripresa ?? ''),
          dati_firma: null,
        },
      ]
      return
    }

    // Trasbordo totale (FIR in viaggio, P6): il nuovo trasportatore, con i dati di trasporto, e' firmato dal
    // NUOVO trasportatore (`FirmaTrasbordoTotale`). Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.5).
    if (contesto.operazione === 'TrasbordoTotale') {
      formulario.pendingOperazione = {
        tipo: 'TrasbordoTotale',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaTrasbordoTotale'
      formulario.dati_trasbordo_totale = {
        trasportatore: { ...((contesto.corpo?.trasportatore as Record<string, unknown>) ?? {}) },
        presa_in_carico: {
          ...((contesto.corpo?.presa_in_carico as Record<string, unknown>) ?? {}),
          dati_firma_trasportatore: null,
        },
      }
      return
    }

    // Trasbordo parziale (FIR in viaggio, P7): stessa macchina della sosta tecnica, la firma e' del trasportatore
    // che effettua il trasbordo (`FirmaTrasbordoParziale`). Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.6).
    if (contesto.operazione === 'TrasbordoParziale') {
      formulario.pendingOperazione = {
        tipo: 'TrasbordoParziale',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaTrasbordoParziale'
      formulario.dati_trasbordi_parziali = [
        ...(formulario.dati_trasbordi_parziali ?? []),
        { ...(contesto.corpo ?? {}), dati_firma: null },
      ]
      return
    }

    // Nuovo destinatario (FIR in viaggio, P8): dopo un respingimento i dati del nuovo destinatario attendono la
    // firma (`FirmaDestinatarioSuccessivo`); firmati, il nuovo destinatario puo' accettare (`InserimentoAccettazione`).
    // Ipotesi dedotta dai nomi degli stati (FEDELTA.md §8.7, da verificare sulla demo).
    if (contesto.operazione === 'NuovoDestinatario') {
      formulario.pendingOperazione = {
        tipo: 'NuovoDestinatario',
        corpo: contesto.corpo ?? {},
        statoPrecedente: formulario.stato,
      }
      formulario.stato = 'FirmaDestinatarioSuccessivo'
      formulario.dati_destinazioni_successive = [
        ...(formulario.dati_destinazioni_successive ?? []),
        { destinatario: { ...(contesto.corpo ?? {}) }, accettazione: null, dati_firma: null },
      ]
      return
    }

    if (contesto.operazione === 'NoteAnnullamento') {
      const note = contesto.corpo?.note
      if (typeof note === 'string') {
        formulario.note = note
      }
      return
    }

    if (contesto.operazione === 'AcquisizioneFirma') {
      const pendente = formulario.pendingOperazione
      if (!pendente) {
        const successivo = TRANSIZIONE_FIRMA_PARTENZA[formulario.stato]
        if (successivo) {
          formulario.ultimaFirma = { statoPrecedente: formulario.stato }
          formulario.stato = successivo
        }
        return
      }

      if (pendente.tipo === 'Accettazione') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        const tipoAccettazione = pendente.corpo.tipo_accettazione
        if (formulario.stato === 'FirmaAccettazioneSuccessiva') {
          const ultima = ultimaDestinazioneFirmata(formulario)
          if (ultima) ultima.accettazione = { ...pendente.corpo }
        }
        formulario.stato = tipoAccettazione === 'A' ? 'Accettato' : 'RespintoAccettatoParzialmente'
        formulario.pendingOperazione = undefined
        return
      }

      if (pendente.tipo === 'NuovoDestinatario') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        formulario.stato = 'InserimentoAccettazione'
        formulario.pendingOperazione = undefined
        const daFirmare = ultimaDestinazioneNonFirmata(formulario)
        if (daFirmare) daFirmare.dati_firma = { data_firma: new Date().toISOString() }
        return
      }

      if (pendente.tipo === 'Annulla') {
        formulario.stato = 'Annullato'
        formulario.pendingOperazione = undefined
        return
      }

      if (pendente.tipo === 'Annotazione') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        formulario.stato = pendente.statoPrecedente
        formulario.pendingOperazione = undefined
        const daFirmare = ultimaAnnotazioneNonFirmata(formulario)
        if (daFirmare) daFirmare.dati_firma = { data_firma: new Date().toISOString() }
        return
      }

      if (pendente.tipo === 'SostaTecnica') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        formulario.stato = pendente.statoPrecedente
        formulario.pendingOperazione = undefined
        const daFirmare = ultimaSostaNonFirmata(formulario)
        if (daFirmare) daFirmare.dati_firma = { data_firma: new Date().toISOString() }
        return
      }

      if (pendente.tipo === 'TrasbordoParziale') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        formulario.stato = pendente.statoPrecedente
        formulario.pendingOperazione = undefined
        const daFirmare = ultimoTrasbordoParzialeNonFirmato(formulario)
        if (daFirmare) daFirmare.dati_firma = { data_firma: new Date().toISOString() }
        return
      }

      if (pendente.tipo === 'TrasbordoTotale') {
        formulario.ultimaFirma = { statoPrecedente: formulario.stato, pending: pendente }
        formulario.stato = pendente.statoPrecedente
        formulario.pendingOperazione = undefined
        if (formulario.dati_trasbordo_totale) {
          formulario.dati_trasbordo_totale.presa_in_carico.dati_firma_trasportatore = {
            data_firma: new Date().toISOString(),
          }
        }
        return
      }
    }

    // `reset`: cancella i dati inseriti e non ancora firmati, tornando allo
    // stato precedente (formulari.yaml riga 1888). Senza nulla in attesa di
    // firma non c'e' niente da annullare.
    if (contesto.operazione === 'Reset') {
      const pendente = formulario.pendingOperazione
      if (!pendente) return
      formulario.stato = pendente.statoPrecedente
      formulario.pendingOperazione = undefined
      if (pendente.tipo === 'Annotazione') {
        const daTogliere = ultimaAnnotazioneNonFirmata(formulario)
        formulario.dati_annotazioni = formulario.dati_annotazioni?.filter(a => a !== daTogliere)
      }
      if (pendente.tipo === 'SostaTecnica') {
        const daTogliere = ultimaSostaNonFirmata(formulario)
        formulario.dati_soste_tecniche = formulario.dati_soste_tecniche?.filter(
          x => x !== daTogliere
        )
      }
      if (pendente.tipo === 'TrasbordoTotale') {
        formulario.dati_trasbordo_totale = undefined
      }
      if (pendente.tipo === 'NuovoDestinatario') {
        const daTogliere = ultimaDestinazioneNonFirmata(formulario)
        formulario.dati_destinazioni_successive = formulario.dati_destinazioni_successive?.filter(
          x => x !== daTogliere
        )
      }
      if (pendente.tipo === 'TrasbordoParziale') {
        const daTogliere = ultimoTrasbordoParzialeNonFirmato(formulario)
        formulario.dati_trasbordi_parziali = formulario.dati_trasbordi_parziali?.filter(
          x => x !== daTogliere
        )
      }
      return
    }

    // `rollback-firma`: riporta all'attesa di firma precedente all'ultima
    // firma (riga 2079). La firma di annullamento non e' reversibile.
    if (contesto.operazione === 'RollbackFirma') {
      const ultima = formulario.ultimaFirma
      if (!ultima) return
      formulario.stato = ultima.statoPrecedente
      formulario.pendingOperazione = ultima.pending
      formulario.ultimaFirma = undefined
      if (ultima.pending?.tipo === 'Annotazione') {
        const firmate = (formulario.dati_annotazioni ?? []).filter(a => a.dati_firma !== null)
        const ultimaFirmata = firmate[firmate.length - 1]
        if (ultimaFirmata) ultimaFirmata.dati_firma = null
      }
      if (ultima.pending?.tipo === 'SostaTecnica') {
        const firmate = (formulario.dati_soste_tecniche ?? []).filter(x => x.dati_firma !== null)
        const ultimaFirmata = firmate[firmate.length - 1]
        if (ultimaFirmata) ultimaFirmata.dati_firma = null
      }
      if (ultima.pending?.tipo === 'TrasbordoParziale') {
        const firmati = (formulario.dati_trasbordi_parziali ?? []).filter(
          x => x.dati_firma !== null
        )
        const ultimoFirmato = firmati[firmati.length - 1]
        if (ultimoFirmato) ultimoFirmato.dati_firma = null
      }
      if (ultima.pending?.tipo === 'TrasbordoTotale' && formulario.dati_trasbordo_totale) {
        formulario.dati_trasbordo_totale.presa_in_carico.dati_firma_trasportatore = null
      }
      if (ultima.pending?.tipo === 'NuovoDestinatario') {
        const firmata = ultimaDestinazioneFirmata(formulario)
        if (firmata) firmata.dati_firma = null
      }
      if (
        ultima.pending?.tipo === 'Accettazione' &&
        ultima.statoPrecedente === 'FirmaAccettazioneSuccessiva'
      ) {
        const conAccettazione = [...(formulario.dati_destinazioni_successive ?? [])]
          .reverse()
          .find(x => x.accettazione !== null)
        if (conAccettazione) conAccettazione.accettazione = null
      }
      return
    }

    // `quantita` e `trasporto` (FIR in viaggio, P2): chiudono la fase iniziale. Il contratto da' i nomi
    // degli stati `Inserimento*`/`Firma*` ma non la macchina (v. FEDELTA.md): questa e' la deduzione piu'
    // semplice. Negli stati di correzione (`...Update`) lo stato non cambia.
    if (contesto.operazione === 'Quantita') {
      formulario.stato = TRANSIZIONE_QUANTITA[formulario.stato] ?? formulario.stato
      return
    }
    if (contesto.operazione === 'Trasporto') {
      formulario.stato = TRANSIZIONE_TRASPORTO[formulario.stato] ?? formulario.stato
      return
    }

    if (contesto.operazione === 'Allegato') {
      const payload = esito.esito
      const allegatoId =
        payload && typeof payload === 'object' && 'allegato_id' in payload
          ? Number((payload as { allegato_id?: unknown }).allegato_id)
          : undefined
      if (allegatoId === undefined || !Number.isFinite(allegatoId)) return

      const corpo = contesto.corpo ?? {}
      formulario.allegati = [
        ...(formulario.allegati ?? []),
        {
          id: allegatoId,
          nome_file: typeof corpo.nome_file === 'string' ? corpo.nome_file : '',
          content_type: typeof corpo.content_type === 'string' ? corpo.content_type : '',
          contenuto: typeof corpo.contenuto === 'string' ? corpo.contenuto : '',
        },
      ]
      return
    }

    if (contesto.operazione === 'RimuoviAllegato') {
      if (contesto.allegatoId !== undefined) {
        formulario.allegati = (formulario.allegati ?? []).filter(
          allegato => allegato.id !== contesto.allegatoId
        )
      }
      return
    }
  }

  /** Legge un allegato registrato (`GET /{numero_fir}/allegato/{allegato_id}`, R3 Task 6). */
  leggiAllegato(numeroFir: string, allegatoId: number): AllegatoFake | undefined {
    return this.formulari.get(numeroFir)?.allegati?.find(allegato => allegato.id === allegatoId)
  }

  /** V. `RENTRIApiClient.estraiNumeroFirDaEsito`: stessa forma, stessa cautela sul `oneOf`. */
  private estraiNumeroFirDaEsito(esito: EsitoTransazione): string | undefined {
    const payload = esito.esito
    if (!payload || typeof payload !== 'object' || !('numero_fir' in payload)) {
      return undefined
    }
    const numeroFir = (payload as { numero_fir?: unknown }).numero_fir
    return typeof numeroFir === 'string' && numeroFir.trim() !== '' ? numeroFir : undefined
  }

  // --- Servizio `codifiche` (docs/contracts/rentri/codifiche.yaml) -------
  //
  // Tutte e 25 le tabelle sono in sola lettura e statiche: nessun metodo di
  // scrittura, coerente col fatto che il contratto non offre alcuna rotta
  // di aggiornamento su questo servizio.

  codiciEer(): LookupItem[] {
    return this.codiciEerOverride ?? codifiche.codiciEer
  }

  /**
   * Rimuove un codice EER dal catalogo restituito da `GET /lookup/codici-eer`
   * per QUESTA istanza di `Archivio` (canale di controllo
   * `/__controllo/rimuovi-codice-eer`, R4 Task 8): simula l'ente che smette
   * di confermare un codice tra due cicli di allineamento, senza mutare
   * l'array statico condiviso `fixture-codifiche.codiciEer` (copiato al
   * primo utilizzo). Restituisce `true` se il codice era presente ed è stato
   * rimosso, `false` se non era (mai) nel catalogo — idempotente, azzerato
   * da {@link azzera}.
   */
  rimuoviCodiceEer(code: string): boolean {
    const base = this.codiciEerOverride ?? codifiche.codiciEer
    const rimane = base.filter(v => v.code !== code)
    const rimosso = rimane.length !== base.length
    if (!rimosso) {
      // Nessun elemento rimosso: non materializzare una copia per-istanza
      // identica all'array statico condiviso — l'override esiste solo
      // quando serve davvero (v. commento del campo `codiciEerOverride`).
      return false
    }
    this.codiciEerOverride = rimane
    return rimosso
  }

  attivitaRs(): LookupItem[] {
    return codifiche.attivitaRs
  }

  statiFisici(): LookupItem[] {
    return codifiche.statiFisici
  }

  caratteristichePericolo(): LookupItem[] {
    return codifiche.caratteristichePericolo
  }

  adrClassi(): LookupItem[] {
    return codifiche.adrClassi
  }

  categorieRaee(): LookupItem[] {
    return codifiche.categorieRaee
  }

  materiali(): LookupItem[] {
    return codifiche.materiali
  }

  provenienza(): LookupItem[] {
    return codifiche.provenienza
  }

  unitaMisura(): LookupItem[] {
    return codifiche.unitaMisura
  }

  attivita(): LookupItem[] {
    return codifiche.attivita
  }

  statiFormulario(): LookupItem[] {
    return codifiche.statiFormulario
  }

  tipiAccettazione(): LookupItem[] {
    return codifiche.tipiAccettazione
  }

  tipiAutorizzazione(): LookupItem[] {
    return codifiche.tipiAutorizzazione
  }

  tipiRespingimento(): LookupItem[] {
    return codifiche.tipiRespingimento
  }

  causaliOperazione(): LookupItem[] {
    return codifiche.causaliOperazione
  }

  causaliRespingimento(): LookupItem[] {
    return codifiche.causaliRespingimento
  }

  tipiTratte(): LookupItem[] {
    return codifiche.tipiTratte
  }

  tipiTrasportoTransfrontaliero(): LookupItem[] {
    return codifiche.tipiTrasportoTransfrontaliero
  }

  codiciErrore(): LookupItem[] {
    return codifiche.codiciErrore
  }

  regioni(): LookupItem[] {
    return codifiche.regioni
  }

  nazioni(): LookupItem[] {
    return codifiche.nazioni
  }

  province(): LookupItem[] {
    return codifiche.province.map(codifiche.provinciaALookupItem)
  }

  /**
   * Comuni, con filtro opzionale per provincia (path `/lookup/comuni/{provincia_id}`)
   * e per stato attivo (query `attivi`, default true su quella rotta —
   * `/lookup/comuni` senza filtro provincia non lo dichiara e restituisce
   * tutto il catalogo, inclusi i comuni non più attivi).
   */
  comuni(filtro?: { provinciaId?: string; comuneId?: string; soloAttivi?: boolean }): LookupItem[] {
    let elenco = codifiche.comuni
    if (filtro?.provinciaId) {
      elenco = elenco.filter(c => c.provinciaId === filtro.provinciaId)
    }
    if (filtro?.comuneId) {
      elenco = elenco.filter(c => c.id === filtro.comuneId)
    }
    if (filtro?.soloAttivi) {
      elenco = elenco.filter(c => c.attivo)
    }
    return elenco.map(codifiche.comuneALookupItem)
  }

  // --- Servizio `anagrafiche` (docs/contracts/rentri/anagrafiche.yaml) ---
  //
  // Path di lettura su Operatore/Soggetto delegato. I registri dell'operatore
  // (`/operatore/registri`) usano `registriOperatore` (pezzo E1 eREGI).

  elencaOperatori(numIscrAss?: string): anagrafiche.OperatoreFixture[] {
    if (!numIscrAss) return anagrafiche.operatori
    // num_iscr_ass filtra gli operatori delegati dal soggetto delegato
    // indicato: nella fixture l'unico legame delega->operatore è espresso
    // dai siti (`delegatoDaNumIscrAss`), quindi risaliamo da lì.
    const numIscrOperatoriDelegati = new Set(
      anagrafiche.siti
        .filter(s => s.delegatoDaNumIscrAss.includes(numIscrAss))
        .map(s => s.numIscrOperatore)
    )
    return anagrafiche.operatori.filter(o => numIscrOperatoriDelegati.has(o.numIscr))
  }

  operatorePerNumIscr(numIscr: string): anagrafiche.OperatoreFixture | undefined {
    return anagrafiche.trovaOperatorePerNumIscr(numIscr)
  }

  operatorePerIdentificativo(identificativo: string): anagrafiche.OperatoreFixture | undefined {
    return anagrafiche.trovaOperatorePerIdentificativo(identificativo)
  }

  elencaSoggettiDelegati(): anagrafiche.SoggettoDelegatoFixture[] {
    return anagrafiche.soggettiDelegati
  }

  soggettoDelegato(numIscrAss: string): anagrafiche.SoggettoDelegatoFixture | undefined {
    return anagrafiche.trovaSoggettoDelegato(numIscrAss)
  }

  sitiDiOperatore(numIscr: string): anagrafiche.SitoFixture[] {
    return anagrafiche.sitiDiOperatore(numIscr)
  }

  sitoDiOperatore(numIscr: string, numIscrSito: string): anagrafiche.SitoFixture | undefined {
    return anagrafiche.sitoDiOperatore(numIscr, numIscrSito)
  }

  sitiDelegatiA(numIscrAss: string): anagrafiche.SitoFixture[] {
    return anagrafiche.sitiDelegatiA(numIscrAss)
  }

  sitoDelegatoA(numIscrAss: string, numIscrSito: string): anagrafiche.SitoFixture | undefined {
    return anagrafiche.sitoDelegatoA(numIscrAss, numIscrSito)
  }

  // --- Trasmissione dati operatore (formulari.yaml righe 5149-5577, R6) ---

  /**
   * `POST /trasmissioni/operatore/{num_iscr_sito}`: registra la trasmissione,
   * SINCRONA (nessuna transazione NONBLOCK_PULL). `identificativo` è un uuid
   * generato dalla fake — il contratto non ne vincola il formato
   * (`TrasmissioneFormularioResponse.identificativo` è `type: string`, senza
   * `format`).
   */
  creaTrasmissioneDati(
    numIscrSito: string,
    corpo: Record<string, unknown>,
    opzioni: { numIscrSitoProduttore?: string; userName: string }
  ): TrasmissioneDatiFake {
    const partenza = (corpo.dati_partenza ?? {}) as Record<string, unknown>
    const rifiuto = partenza.rifiuto as Record<string, unknown> | undefined

    const trasmissione: TrasmissioneDatiFake = {
      identificativo: randomUUID(),
      numIscrSito,
      numIscrSitoTrasportatorePerContoProduttore: opzioni.numIscrSitoProduttore,
      numeroFir: typeof partenza.numero_fir === 'string' ? partenza.numero_fir : '',
      userName: opzioni.userName,
      dataTrasmissione: new Date().toISOString(),
      dataEmissione:
        typeof partenza.data_emissione === 'string' ? partenza.data_emissione : undefined,
      codiceEer: typeof rifiuto?.codice_eer === 'string' ? rifiuto.codice_eer : undefined,
      tipo: 'Api',
      stato: 'Attivo',
      formulario: corpo,
    }
    // «In caso di trasmissioni ripetute per numero FIR e unita' locale, l'ultima ... annulla e sostituisce le
    // precedenti» (formulari.yaml r. 5302): le precedenti ancora attive diventano `Annullato` (FIR in viaggio P12).
    for (const precedente of this.trasmissioniDati.values()) {
      if (
        precedente.numIscrSito === numIscrSito &&
        precedente.numeroFir === trasmissione.numeroFir &&
        precedente.stato === 'Attivo'
      ) {
        precedente.stato = 'Annullato'
      }
    }
    this.trasmissioniDati.set(trasmissione.identificativo, trasmissione)
    return trasmissione
  }

  /**
   * `GET /trasmissioni/operatore/{num_iscr_sito}/{identificativo}`: visibile
   * solo al sito destinatario della trasmissione (`num_iscr_sito` del path
   * con cui è stata creata) — a differenza di {@link elencaTrasmissioniDati},
   * qui non si applica la visibilità estesa al trasportatore per conto del
   * produttore, che il contratto dichiara solo per l'elenco.
   */
  leggiTrasmissioneDati(
    numIscrSito: string,
    identificativo: string
  ): TrasmissioneDatiFake | undefined {
    const trasmissione = this.trasmissioniDati.get(identificativo)
    if (!trasmissione || trasmissione.numIscrSito !== numIscrSito) return undefined
    return trasmissione
  }

  /**
   * `GET /trasmissioni/operatore/{num_iscr_sito}`: filtro per
   * `numero_fir`/`stato`/`tipo`/`codice_eer` ed eventuale inclusione delle
   * trasmissioni effettuate per conto del produttore
   * (`includi_trasportatore_per_conto_produttore`).
   *
   * **Divergenza dichiarata**: `data_trasmissione_da`/`data_trasmissione_a`
   * (intervallo ISO 8601) non sono applicati — nessun test di questo
   * programma esercita il filtro per data, e implementarlo fedelmente
   * (confronto di intervalli UTC) senza un caso che lo verifichi
   * rischierebbe di introdurre una regola mai controllata.
   */
  elencaTrasmissioniDati(
    numIscrSito: string,
    filtro?: {
      numeroFir?: string
      stato?: string
      tipo?: string
      codiceEer?: string
      includiTrasportatorePerContoProduttore?: boolean
    }
  ): TrasmissioneDatiFake[] {
    return [...this.trasmissioniDati.values()].filter(t => {
      const appartiene =
        t.numIscrSito === numIscrSito ||
        (!!filtro?.includiTrasportatorePerContoProduttore &&
          t.numIscrSitoTrasportatorePerContoProduttore === numIscrSito)
      if (!appartiene) return false
      if (filtro?.numeroFir && t.numeroFir !== filtro.numeroFir) return false
      if (filtro?.stato && t.stato !== filtro.stato) return false
      if (filtro?.tipo && t.tipo !== filtro.tipo) return false
      if (filtro?.codiceEer && t.codiceEer !== filtro.codiceEer) return false
      return true
    })
  }

  /**
   * `DELETE /trasmissioni/operatore/{num_iscr_sito}/{identificativo}/annulla`:
   * `'non-trovata'` se l'identificativo non esiste per QUESTO `num_iscr_sito`
   * (stesso confine di visibilità di {@link leggiTrasmissioneDati} — la fake
   * risponde 404, mai rivelando l'esistenza della trasmissione a un sito
   * diverso da quello che l'ha inviata). `'gia-annullata'` se lo stato è già
   * `Annullato`: l'operazione non è reversibile (formulari.yaml riga 5423),
   * quindi ripeterla è un errore del chiamante, non un'operazione idempotente
   * — da cui il 400 dichiarato dal contratto per questo path (unico, tra
   * `GET`/`DELETE` di questo gruppo, a documentarlo).
   */
  annullaTrasmissioneDati(
    numIscrSito: string,
    identificativo: string
  ): 'ok' | 'non-trovata' | 'gia-annullata' {
    const trasmissione = this.leggiTrasmissioneDati(numIscrSito, identificativo)
    if (!trasmissione) return 'non-trovata'
    if (trasmissione.stato === 'Annullato') return 'gia-annullata'
    trasmissione.stato = 'Annullato'
    return 'ok'
  }
}

/**
 * Denominazione del produttore, letta da dove il contratto la mette davvero.
 *
 * Prima veniva letta da un campo `produttore` alla radice del corpo, che il
 * contratto non definisce: funzionava solo perche' la fake accettava
 * qualunque cosa. Ora che il modello dati e' validato quel campo verrebbe
 * rifiutato, e la denominazione si prende da `dati_partenza.produttore`.
 */
function denominazioneProduttore(richiesta: Record<string, unknown>): string {
  const partenza = richiesta.dati_partenza as Record<string, unknown> | undefined
  const produttore = partenza?.produttore as Record<string, unknown> | undefined
  return typeof produttore?.denominazione === 'string' ? produttore.denominazione : ''
}

/**
 * Identificativo del soggetto per cui il formulario e' cercabile
 * (`GET /?identificativo_soggetto=`).
 *
 * Anche questo era un campo inventato alla radice del corpo, con una nota che
 * ammetteva la semplificazione. RENTRI vero indicizza il formulario per i
 * soggetti che vi compaiono: qui si prende il codice fiscale del produttore,
 * poi del destinatario, poi del primo trasportatore — il primo che c'e'. Cosi'
 * la ricerca si prova con un corpo conforme al contratto invece che con una
 * scorciatoia della fake.
 */
function identificativoSoggettoDa(richiesta: Record<string, unknown>): string | undefined {
  const partenza = richiesta.dati_partenza as Record<string, unknown> | undefined
  if (!partenza) return undefined

  const trasportatori = (partenza.trasportatori as Record<string, unknown>[] | undefined) ?? []
  const candidati = [partenza.produttore, partenza.destinatario, trasportatori[0]]

  for (const parte of candidati) {
    const soggetto = parte as Record<string, unknown> | undefined
    if (typeof soggetto?.codice_fiscale === 'string') return soggetto.codice_fiscale
    if (typeof soggetto?.num_iscr_sito === 'string') return soggetto.num_iscr_sito
  }
  return undefined
}

/** Codici fiscali di produttore, trasportatori e intermediari di `dati_partenza` (P10: a chi va la copia digitale). */
function soggettiCfDa(richiesta: Record<string, unknown>): Formulario['soggetti_cf'] {
  const partenza = richiesta.dati_partenza as Record<string, unknown> | undefined
  if (!partenza) return undefined
  const cf = (soggetto: unknown): string | undefined => {
    const v = (soggetto as Record<string, unknown> | undefined)?.codice_fiscale
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const elenco = (valore: unknown): string[] =>
    (Array.isArray(valore) ? valore : []).map(cf).filter((v): v is string => !!v)
  return {
    produttore: cf(partenza.produttore),
    destinatario: cf(partenza.destinatario),
    trasportatori: elenco(partenza.trasportatori),
    intermediari: elenco(partenza.intermediari),
  }
}

/** Codice EER del rifiuto di `dati_partenza`, se indicato. */
function codiceEerDa(richiesta: Record<string, unknown>): string | undefined {
  const partenza = richiesta.dati_partenza as Record<string, unknown> | undefined
  const rifiuto = partenza?.rifiuto as Record<string, unknown> | undefined
  return typeof rifiuto?.codice_eer === 'string' ? rifiuto.codice_eer : undefined
}

/** L'ultima annotazione ancora senza firma (al massimo una: `FirmaAnnotazione` blocca le successive). */
function ultimaAnnotazioneNonFirmata(
  formulario: Formulario
): NonNullable<Formulario['dati_annotazioni']>[number] | undefined {
  return [...(formulario.dati_annotazioni ?? [])].reverse().find(a => a.dati_firma === null)
}

/** L'ultimo trasbordo parziale ancora senza firma (al massimo uno: `FirmaTrasbordoParziale` blocca i successivi). */
function ultimoTrasbordoParzialeNonFirmato(
  formulario: Formulario
): NonNullable<Formulario['dati_trasbordi_parziali']>[number] | undefined {
  return [...(formulario.dati_trasbordi_parziali ?? [])].reverse().find(x => x.dati_firma === null)
}

/** L'ultima sosta tecnica ancora senza firma (al massimo una: `FirmaSostaTecnica` blocca le successive). */
function ultimaSostaNonFirmata(
  formulario: Formulario
): NonNullable<Formulario['dati_soste_tecniche']>[number] | undefined {
  return [...(formulario.dati_soste_tecniche ?? [])].reverse().find(x => x.dati_firma === null)
}

function ultimaDestinazioneNonFirmata(
  formulario: Formulario
): NonNullable<Formulario['dati_destinazioni_successive']>[number] | undefined {
  return [...(formulario.dati_destinazioni_successive ?? [])]
    .reverse()
    .find(x => x.dati_firma === null)
}

function ultimaDestinazioneFirmata(
  formulario: Formulario
): NonNullable<Formulario['dati_destinazioni_successive']>[number] | undefined {
  return [...(formulario.dati_destinazioni_successive ?? [])]
    .reverse()
    .find(x => x.dati_firma !== null)
}
