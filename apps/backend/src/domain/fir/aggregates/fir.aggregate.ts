/**
 * FIR Aggregate Root - Core Domain Model
 * Formulario Identificazione Rifiuti
 * Implements business rules and state transitions
 */

import { AggregateRoot, DomainEvent } from '../../../core/domain/aggregate-root'
import {
  DomainError,
  InvalidStateTransitionError,
  FIRNonLegatoRentriError,
  MetodoLocaleNonConsentitoSuFirLegatoError,
  FirLegameDaConfermareError,
  FirNonModificabileError,
  MotivoFirNonModificabile,
} from '../../../core/domain/errors'
import { Quantita, UnitaMisura } from '../value-objects/quantita'
import { RENTRISyncStatus } from '../rentri-sync-status.vo'
import { calcolaScostamentoPeso, ScostamentoPeso } from '../scostamento-peso'

/** Limite della colonna `effective_weight Decimal(10,2)`. */
export const PESO_EFFETTIVO_MASSIMO = 99999999.99

export enum FIRStato {
  BOZZA = 'BOZZA',
  EMESSO = 'EMESSO',
  IN_TRANSITO = 'IN_TRANSITO',
  CONSEGNATO = 'CONSEGNATO',
  ANNULLATO = 'ANNULLATO',
}

export type TipoOperazioneRifiuto = 'RECOVERY' | 'DISPOSAL'

/**
 * Origine del legame tra il FIR interno e il numero_fir RENTRI (v. Task 1,
 * `schema.prisma` — `RentriOrigineLegame`). Replicato qui come union/enum di
 * dominio perché l'aggregate del ciclo di vita non dipende dal client Prisma
 * generato.
 */
export enum RentriOrigineLegame {
  /** Il formulario è stato creato da una nostra trasmissione (questo aggregate, markRENTRISynced). */
  TRASMESSO_DA_NOI = 'TRASMESSO_DA_NOI',
  /** Il formulario esiste già su RENTRI (creato da un'altra controparte): legame da acquisizione di visibilità. */
  ACQUISITO_DA_TERZI = 'ACQUISITO_DA_TERZI',
  /** Legame impostato manualmente da un operatore (es. correzione/riconciliazione). */
  AGGANCIO_MANUALE = 'AGGANCIO_MANUALE',
}

/**
 * Stato del formulario secondo l'ente RENTRI (contratto OpenAPI,
 * `docs/contracts/rentri/formulari.yaml`, schema `StatoFormulario`). 21
 * valori ESATTI copiati dal contratto — non tradotti (sono già in italiano
 * nel contratto stesso), non un sottoinsieme.
 *
 * Distinto da `FIRStato` (il ciclo di vita interno WasteFlow): finché un FIR
 * non è legato a RENTRI (`rentriNumeroFir` null) comanda `FIRStato` come
 * oggi; da quando è legato, questo stato ente "vince" e viene rispecchiato
 * su `FIRStato` tramite `FIR.applyRentriStato` (v. Task 1, R3).
 */
export type StatoFormulario =
  | 'InserimentoQuantita'
  | 'InserimentoQuantitaTrasportoIniziale'
  | 'InserimentoTrasportoIniziale'
  | 'FirmaProduttoreTrasportatoreIniziale'
  | 'FirmaTrasportatoreIniziale'
  | 'FirmaProduttore'
  | 'InserimentoTrasportoSuccessivo'
  | 'FirmaTrasportatoreSuccessivo'
  | 'FirmaAnnotazione'
  | 'FirmaTrasbordoParziale'
  | 'FirmaTrasbordoTotale'
  | 'FirmaSostaTecnica'
  | 'FirmaAllegato'
  | 'InserimentoAccettazione'
  | 'FirmaAccettazione'
  | 'Accettato'
  | 'RespintoAccettatoParzialmente'
  | 'FirmaDestinatarioSuccessivo'
  | 'FirmaAccettazioneSuccessiva'
  | 'FirmaAnnullamento'
  | 'Annullato'
  | 'Indeterminato'

/**
 * Mappatura StatoFormulario (ente) → FIRStato (interno). Decisione presa nel
 * piano R3 (sezione "Il nodo architetturale"), non rinegoziabile qui:
 * - `Accettato` / `RespintoAccettatoParzialmente` → CONSEGNATO: l'operazione
 *   presso l'ente si è conclusa con un esito finale (accettato o respinto),
 *   il documento non ha più adempimenti pendenti lato ciclo di vita WasteFlow.
 *   Un respingimento resta CONSEGNATO solo finché nessuno indica un destinatario
 *   successivo: v. l'eccezione in `applyRentriStato` (FIR in viaggio, P8).
 * - `Annullato` → ANNULLATO.
 * - tutti gli altri 19 stati (compreso `Indeterminato`, incoerenza dati non
 *   ancora un esito) → IN_TRANSITO: il FIR è "in lavorazione presso l'ente",
 *   né bozza né concluso.
 */
function mapStatoFormularioToFIRStato(stato: StatoFormulario): FIRStato {
  switch (stato) {
    case 'Accettato':
    case 'RespintoAccettatoParzialmente':
      return FIRStato.CONSEGNATO
    case 'Annullato':
      return FIRStato.ANNULLATO
    default:
      return FIRStato.IN_TRANSITO
  }
}

export interface FIRRifiuto {
  cerCode: string
  quantita: Quantita
  /** Campo 2 FIR (DM 59/2023): stato fisico del rifiuto. */
  statoFisico?: string
  /** Campo 2 FIR: caratteristiche di pericolo HP (Reg. UE 1357/2014), multi-valore. */
  caratteristichePericolo?: string
  /** Campo 2 FIR: numero di colli dichiarato. */
  numeroColli?: number
  descrizione?: string
  categoria?: string
  /** RECOVERY / DISPOSAL — categoria macro (per aggregazioni MUD). */
  tipoOperazione?: TipoOperazioneRifiuto
  /** Campo 3 FIR: codice operazione R/D specifico (es. "R1", "D13"). */
  codiceOperazione?: string
}

/**
 * Snapshot anagrafico immutabile di una parte del FIR (produttore/
 * trasportatore/destinatario), "congelato" al momento della creazione a
 * partire dal registro. Il FIR è un documento legale: conserva i dati così
 * com'erano, non un riferimento vivo che potrebbe cambiare nel tempo.
 */
export interface ParteFIR {
  registroId?: string
  ragioneSociale: string
  /** P.IVA, oppure `''` per un privato che ha solo il codice fiscale (F2-10 D9.4). */
  partitaIva: string
  /** Codice fiscale della parte, se la ditta lo ha (F2-10). */
  codiceFiscale?: string
  /** Sede da cui e' stato preso l'indirizzo (produttore e destinatario; non il trasportatore). */
  sedeId?: string
  indirizzo?: string
  targaVeicolo?: string
  contatto?: string
}

/**
 * Dati di viaggio della tratta principale (FIR in viaggio, P2): `verificato_in_partenza` e `rinfusa` della
 * quantita', conducente, rimorchio e percorso del trasporto. Stanno su colonne dedicate di `firs`: l'aggregate
 * li porta SOLO in lettura (per il dettaglio e per precompilare il form), non li scrive mai nel suo `save`.
 */
export interface DatiViaggioFIR {
  verificatoInPartenza: boolean | null
  rinfusa: boolean | null
  conducenteNome: string | null
  conducenteCognome: string | null
  targaRimorchio: string | null
  percorso: string | null
  /**
   * Cio' che l'ente ha accettato con `/quantita` e `/trasporto`: copia SEPARATA, accanto ai dati firmati
   * all'emissione (che dopo non si riscrivono). `null` se da WasteFlow non e' stato inviato nulla.
   */
  dichiarato: {
    quantita?: { valore: number; unitaMisura: string; numeroColli: number | null }
    trasporto?: { targaAutomezzo: string | null }
  } | null
}

/**
 * Tipo di tratta di un trasporto intermodale (FIR multimodale):
 * trasporto su gomma (TERRESTRE), su rotaia (FERROVIARIA) o via mare (MARITTIMA).
 */
export enum TipoTratta {
  TERRESTRE = 'TERRESTRE',
  FERROVIARIA = 'FERROVIARIA',
  MARITTIMA = 'MARITTIMA',
}

/**
 * Provenienza del rifiuto (D.Lgs 152/2006): urbano o speciale. Valori
 * leggibili di dominio — il contratto RENTRI usa i codici 'U'/'S'
 * (`ProvenienzaRifiuto` del contratto ente): la traduzione a quei codici è
 * compito del mappatore RENTRI (`application/rentri/mappatura`), non di
 * questo enum.
 */
export enum ProvenienzaRifiuto {
  URBANO = 'URBANO',
  SPECIALE = 'SPECIALE',
}

/**
 * Snapshot anagrafico immutabile di un trasportatore aggiuntivo (tratta
 * intermodale), "congelato" alla creazione del FIR a partire dal registro
 * Trasportatore. Il trasportatore principale resta inline (vedi ParteFIR);
 * qui si modellano le N tratte successive, ordinate.
 */
export interface TrattaTrasportoFIR {
  /** Ordine della tratta nella sequenza del trasporto intermodale (1-based). */
  ordine: number
  tipoTratta: TipoTratta
  /** Riferimento al registro Trasportatore di provenienza dello snapshot. */
  trasportatoreId?: string
  denominazione: string
  partitaIva?: string
  codiceFiscale?: string
  numeroIscrizioneAlbo?: string
  /** Mezzo/identificativo: targa, numero treno o nome nave. */
  mezzo?: string
  dataPresaInCarico?: Date
}

/** Motivo per cui una bozza non si modifica (ordine unico: piano D1). */
export type MotivoNonModificabile = MotivoFirNonModificabile

/**
 * Contenuto di una bozza descritto dal DTO di modifica (piano D6): parti gia' risolte con il loro
 * snapshot (stesso id = snapshot esistente, id diverso = nuovo snapshot dal registro), rifiuto
 * senza `descrizione`/`categoria`/`tipoOperazione` (che la modifica conserva).
 */
export interface ContenutoBozzaFIR {
  produttoreId: string
  trasportatoreId: string
  destinatarioId: string
  produttore: ParteFIR
  trasportatore: ParteFIR
  destinatario: ParteFIR
  rifiuto: {
    cerCode: string
    quantita: number
    unitaMisura: UnitaMisura
    statoFisico?: string | null
    caratteristichePericolo?: string | null
    numeroColli?: number | null
    codiceOperazione?: string | null
  }
  trasportatoriAggiuntivi: TrattaTrasportoFIR[]
  annotazioni?: string | null
  provenienza: ProvenienzaRifiuto
  tipoTrattaPrincipale: TipoTratta
}

export interface FirmaDigitale {
  firmatario: string
  timestamp: Date
  certificato: string
  /**
   * Utente (operatore autenticato) che ha apposto la firma applicativa.
   * Opzionale per retrocompatibilità con i test che costruiscono FirmaDigitale
   * senza contesto di persistenza; necessario a runtime perché il repository
   * deve valorizzare la FK obbligatoria `fir_signatures.user_id`.
   */
  userId?: string
  /**
   * Campi del sottosistema crittografico (Task 4, pipeline P3): la firma del
   * ciclo di vita non è più una costante ('FIRMA-NON-QUALIFICATA') ma una
   * firma ECDSA reale prodotta da DigitalSignatureService sul documento
   * canonico del FIR (fir.aggregate.ts, toSignableDocument()). Opzionali per
   * retrocompatibilità con i test/fixture che costruiscono FirmaDigitale a
   * mano senza passare dal provider di firma.
   */
  documentHash?: string
  certificateHash?: string
  publicKey?: string
  timestampToken?: string
  /** Algoritmo crittografico effettivo (es. 'ECDSA-SHA256'), non il metodo legacy. */
  signatureMethod?: string
  /** false = sandbox/non qualificata (default finché non c'è un contratto QTSP). */
  isQualified?: boolean
}

export interface FirmeDigitali {
  produttore?: FirmaDigitale
  trasportatore?: FirmaDigitale
  destinatario?: FirmaDigitale
}

export interface CreateFIRProps {
  produttoreId: string
  rifiuto: {
    cerCode: string
    quantita: number
    unitaMisura?: UnitaMisura
    statoFisico?: string
    caratteristichePericolo?: string
    numeroColli?: number
    descrizione?: string
    categoria?: string
    tipoOperazione?: TipoOperazioneRifiuto
    codiceOperazione?: string
  }
  trasportatoreId: string
  destinatarioId: string
  /** Campo 17 FIR: annotazioni libere. */
  annotazioni?: string
  /** Tenant proprietario del FIR (isolamento multi-tenant). */
  tenantId?: string
  /** Utente (operatore) che crea il FIR — FK obbligatoria a User in persistenza. */
  creatoDaUserId?: string
  /** Snapshot anagrafici delle parti, presi dal registro al momento della creazione. */
  produttore?: ParteFIR
  trasportatore?: ParteFIR
  destinatario?: ParteFIR
  /** Trasportatori aggiuntivi (tratte intermodali), snapshot ordinati. */
  trasportatoriAggiuntivi?: TrattaTrasportoFIR[]
  /**
   * Provenienza del rifiuto (URBANO/SPECIALE), richiesta dal contratto RENTRI.
   * Opzionale qui solo per i FIR legacy ricostruiti dal repository: il DTO di
   * creazione (`CreateFIRDto`) la rende obbligatoria per i FIR nuovi.
   */
  provenienza?: ProvenienzaRifiuto
  /**
   * Modalità di trasporto della tratta principale (Campo 4), richiesta dal
   * contratto RENTRI. Stessa nota di opzionalità di `provenienza` sopra.
   */
  tipoTrattaPrincipale?: TipoTratta
  /** 4.7: ritiro programmato da cui nasce la bozza (campo C9). Immutabile. */
  ritiroId?: string
  /**
   * FIR in viaggio P7: il FIR nasce da un trasbordo parziale. Il legame con l'origine si scrive NELLA STESSA
   * transaction della creazione (solo `create` dell'upsert, mai in update) e non entra nel documento firmato.
   */
  trasbordoOrigine?: OrigineTrasbordoFIR
}

/** Origine di un FIR figlio di trasbordo parziale (colonne `rentri_trasbordo_origine_*`). */
export interface OrigineTrasbordoFIR {
  origineFirId: string
  /** Numero RENTRI del FIR d'origine (`numero_fir_origine` del corpo di creazione). */
  origineNumero: string
  causale: string
}

// Domain Events
/** Periodo di continuita' RENTRI in cui un FIR e' nato (K10): id e istante di apertura. */
export interface ContinuitaDelFir {
  periodoId: string
  dal: Date
}

export class FIREmessoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.emesso'
  constructor(
    public readonly firId: string,
    public readonly numeroProgressivo: string
  ) {}
}

export class FIRPresaInCaricoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.presa_in_carico'
  constructor(public readonly firId: string) {}
}

export class FIRConsegnatoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.consegnato'
  constructor(
    public readonly firId: string,
    public readonly pesoEffettivo: number
  ) {}
}

export class FIRAnnullatoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.annullato'
  constructor(
    public readonly firId: string,
    public readonly motivo: string
  ) {}
}

export class FIRRENTRISincronizzatoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_sincronizzato'
  constructor(
    public readonly firId: string,
    public readonly numeroFir: string,
    public readonly attempts: number,
    public readonly correlationId?: string
  ) {}
}

export class FIRRENTRISyncFallitoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_sync_fallito'
  constructor(
    public readonly firId: string,
    public readonly errorMessage: string,
    public readonly errorCode: string | undefined,
    public readonly attempts: number,
    public readonly willRetry: boolean,
    public readonly nextRetryAt: Date | undefined,
    public readonly correlationId?: string
  ) {}
}

/**
 * Emesso quando una trasmissione automatica (modalità IBRIDA) ottiene un
 * numero ufficiale RENTRI ma il legame resta in attesa di conferma esplicita
 * dell'utente (v. `proporreLegameRENTRI`/`confermaLegameRENTRI`).
 */
export class FIRRENTRILegameDaConfermareEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_legame_da_confermare'
  constructor(
    public readonly firId: string,
    public readonly numeroFirProposto: string,
    public readonly correlationId?: string
  ) {}
}

/**
 * Emesso quando il FIR viene legato a un formulario RENTRI nato altrove
 * (Task 3, R2): acquisizione di visibilità o aggancio manuale dell'operatore.
 * Distinto da FIRRENTRISincronizzatoEvent (che copre solo TRASMESSO_DA_NOI):
 * qui il formulario esisteva già presso l'ente prima che questo gestionale
 * se ne accorgesse.
 */
export class FIRRENTRIAgganciatoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_agganciato'
  constructor(
    public readonly firId: string,
    public readonly numeroFir: string,
    public readonly origine: RentriOrigineLegame,
    public readonly correlationId?: string
  ) {}
}

/**
 * Emesso dallo sgancio (`rilasciaLegameRENTRI`): il FIR locale resta, ma
 * perde il legame con il numero_fir RENTRI. Riporta anche l'origine che
 * aveva il legame appena rilasciato, utile per l'audit (v. Task 4,
 * `RilasciaFormularioRENTRIUseCase` → ActivityLog).
 */
export class FIRRENTRILegameRilasciatoEvent implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_legame_rilasciato'
  constructor(
    public readonly firId: string,
    public readonly numeroFirRilasciato: string,
    public readonly origineRilasciata: RentriOrigineLegame,
    public readonly correlationId?: string
  ) {}
}

/**
 * Emesso da `FIR.applyRentriStato` (Task 1, R3) ogni volta che si riconcilia
 * lo stato ente con il ciclo di vita interno. `statoRentriPrecedente` è
 * `null` alla prima riconciliazione (nessuno stato ente noto finora).
 * `statoInternoRisultante` è il `FIRStato` EFFETTIVO dopo l'applicazione
 * (può differire dal derivato "puro" della mappatura se una transizione
 * all'indietro è stata ignorata per protezione anti-regressione, v.
 * `FIR.applyRentriStato`).
 */
export class RentriStatoRiconciliato implements DomainEvent {
  readonly occurredOn = new Date()
  readonly eventName = 'fir.rentri_stato_riconciliato'
  constructor(
    public readonly numeroFir: string,
    public readonly statoRentriPrecedente: string | null,
    public readonly statoRentriNuovo: string,
    public readonly statoInternoRisultante: FIRStato,
    public readonly correlationId?: string
  ) {}
}

export class FIR extends AggregateRoot {
  private constructor(
    private readonly _id: string,
    private _stato: FIRStato,
    private _numeroProgressivo: string | null,
    private _produttoreId: string,
    private _rifiuto: FIRRifiuto,
    private _trasportatoreId: string,
    private _destinatarioId: string,
    private _dataPresaCarico: Date | null,
    private _dataConsegna: Date | null,
    private _pesoEffettivo: number | null,
    private _firme: FirmeDigitali,
    private readonly _createdAt: Date,
    private readonly _creatoDaUserId: string | null = null,
    private _produttore: ParteFIR | null = null,
    private _trasportatore: ParteFIR | null = null,
    private _destinatario: ParteFIR | null = null,
    private readonly _tenantId: string | null = null,
    private _trasportatoriAggiuntivi: TrattaTrasportoFIR[] = [],
    /** Campo 17 FIR: annotazioni libere (obbligatorie per alcune tipologie). */
    private _annotazioni: string | null = null,
    /** Data restituzione 4ª copia dal destinatario al produttore. */
    private _fourthCopyReturnedAt: Date | null = null,
    /** Note/esito del destinatario (4ª copia FIR). */
    private _fourthCopyNotes: string | null = null,
    /** Stato di sincronizzazione RENTRI (tentativi, backoff, ultimo errore). */
    private _rentriSyncStatus: RENTRISyncStatus = RENTRISyncStatus.pending(),
    /** Numero ufficiale RENTRI (numero_fir): chiave stabile del legame, valorizzata solo dopo l'aggancio. */
    private _rentriNumeroFir: string | null = null,
    /** Identificativo tecnico dell'ultima trasmissione REST (cambia ad ogni tentativo). */
    private _rentriTransazioneId: string | null = null,
    /** Come è nato il legame con rentriNumeroFir. */
    private _rentriOrigineLegame: RentriOrigineLegame | null = null,
    /**
     * Numero ufficiale RENTRI ricevuto ma NON ancora legame confermato
     * (modalità IBRIDA, v. `proporreLegameRENTRI`): valorizzato dall'esito
     * positivo di una trasmissione automatica in attesa che un operatore la
     * confermi esplicitamente. Finché è valorizzato, `rentriNumeroFir` resta
     * `null` — il FIR non è "legato" a tutti gli effetti.
     */
    private _rentriNumeroFirProposto: string | null = null,
    /**
     * Ultimo stato noto del formulario presso l'ente (StatoFormulario del
     * contratto RENTRI). A differenza di `_stato` (FIRStato interno, protetto
     * da regressione — v. `applyRentriStato`), questo campo è una copia in
     * sola lettura dell'ULTIMO valore ricevuto, senza alcuna monotonia: si
     * aggiorna sempre, anche quando il derivato su `_stato` viene ignorato.
     * `null` per un FIR mai riconciliato (non legato, o legato ma senza
     * ancora nessuna lettura dall'ente).
     */
    private _rentriStatoFormulario: StatoFormulario | null = null,
    /**
     * Motivo dell'annullamento del FIR: scritto da `annulla()` per un FIR
     * locale, da `registraNoteAnnullamentoRentri()` per un FIR legato (stesso
     * testo trasmesso all'ente con `POST /{numero_fir}/note-annullamento`).
     * `null` per un FIR mai annullato.
     */
    private _motivoAnnullamento: string | null = null,
    /** Provenienza del rifiuto (URBANO/SPECIALE). `null` per i FIR legacy privi del dato. */
    private _provenienza: ProvenienzaRifiuto | null = null,
    /** Modalità di trasporto della tratta principale (Campo 4). `null` per i FIR legacy privi del dato. */
    private _tipoTrattaPrincipale: TipoTratta | null = null,
    /**
     * Transazione REST di creazione accettata dall'ente ma di cui non si è
     * ancora letto l'esito: finché è valorizzata, un nuovo tentativo deve
     * riprendere il polling invece di creare un secondo formulario.
     */
    private _rentriTransazioneInAttesa: string | null = null,
    /** Istante di avvio dell'ultimo tentativo di trasmissione (rilevamento stalli). */
    private _rentriSyncAvviatoAt: Date | null = null,
    /**
     * Versione della riga letta dal database (lock ottimistico, piano D4-D5): 0 per un FIR
     * creato in memoria e mai salvato, >= 1 dopo il primo salvataggio.
     */
    private _versione: number = 0,
    /**
     * Esiste almeno una riga in `fir_signatures` (qualunque ruolo, ciclo di vita o QES): valorizzato
     * da `toDomain`, serve a `motivoNonModificabile` (piano D1/D12). Il repository resta l'arbitro
     * sotto lock.
     */
    private _firmePresenti: boolean = false,
    /** Stato DB AWAITING_PRODUCER (in attesa della firma del produttore): valorizzato da `toDomain`. */
    private _inAttesaFirmaProduttore: boolean = false,
    /** 4.7: ritiro di origine; non entra nel documento firmato (che lo costruisce il FIR crittografico). */
    private readonly _ritiroId: string | null = null,
    /** FIR in viaggio P7: origine del trasbordo parziale, valorizzata solo alla creazione del figlio. */
    private readonly _trasbordoOrigine: OrigineTrasbordoFIR | null = null
  ) {
    super()
  }

  /** Dato di sola lettura, riempito dal repository (`Object.assign` in `toDomain`). */
  private _continuita: ContinuitaDelFir | null = null
  private _numeroVidimatoConsumato: string | null = null

  /** Le tratte aggiuntive sono cambiate nell'ultima `modificaBozza` (lo legge il repository). */
  private _tratteModificate = false

  /**
   * Fase 3 (3.1): FIR bloccato all'invio a RENTRI (gli importati nascono bloccati; il database ne
   * vieta lo sblocco fino alla riconciliazione). Sola lettura: valorizzato da `toDomain`, mai
   * riscritto dal repository.
   */
  private _bloccatoInvio = false
  private _motivoBloccoInvio: string | null = null

  /**
   * K6b: periodo di continuita' RENTRI in cui il FIR e' stato emesso (sola lettura, lo scrive l'emissione). Un FIR
   * emesso in continuita' resta cartaceo per sempre: mai un formulario digitale presso l'ente.
   */
  private _continuitaPeriodoId: string | null = null

  /** Dati di viaggio in sola lettura (FIR in viaggio, P2): valorizzati da `toDomain` o dal caso d'uso di creazione. */
  private _datiViaggio: DatiViaggioFIR | null = null

  static create(props: CreateFIRProps): FIR {
    const rifiuto: FIRRifiuto = {
      cerCode: props.rifiuto.cerCode,
      quantita: Quantita.create(
        props.rifiuto.quantita,
        props.rifiuto.unitaMisura || UnitaMisura.KG
      ),
      statoFisico: props.rifiuto.statoFisico,
      caratteristichePericolo: props.rifiuto.caratteristichePericolo,
      numeroColli: props.rifiuto.numeroColli,
      descrizione: props.rifiuto.descrizione,
      categoria: props.rifiuto.categoria,
      tipoOperazione: props.rifiuto.tipoOperazione,
      codiceOperazione: props.rifiuto.codiceOperazione,
    }

    return new FIR(
      this.generateId(),
      FIRStato.BOZZA,
      null, // numeroProgressivo assegnato all'emissione
      props.produttoreId,
      rifiuto,
      props.trasportatoreId,
      props.destinatarioId,
      null,
      null,
      null,
      {},
      new Date(),
      props.creatoDaUserId ?? null,
      props.produttore ?? null,
      props.trasportatore ?? null,
      props.destinatario ?? null,
      props.tenantId ?? null,
      props.trasportatoriAggiuntivi ?? [],
      props.annotazioni ?? null,
      null, // fourthCopyReturnedAt
      null, // fourthCopyNotes
      undefined, // rentriSyncStatus (default RENTRISyncStatus.pending())
      null, // rentriNumeroFir
      null, // rentriTransazioneId
      null, // rentriOrigineLegame
      null, // rentriNumeroFirProposto
      null, // rentriStatoFormulario
      null, // motivoAnnullamento
      props.provenienza ?? null,
      props.tipoTrattaPrincipale ?? null,
      null, // rentriTransazioneInAttesa
      null, // rentriSyncAvviatoAt
      0, // versione
      false, // firmePresenti
      false, // inAttesaFirmaProduttore
      props.ritiroId ?? null,
      props.trasbordoOrigine ?? null
    )
  }

  // Business Methods

  /**
   * Perche' la bozza non si puo' modificare, o `null` se si puo'. UN SOLO ordine dei motivi, identico
   * a quello del repository sotto lock (piano D1): legata a RENTRI, non in bozza, firmata, in
   * attesa della firma del produttore.
   */
  motivoNonModificabile(): MotivoNonModificabile | null {
    if (this._rentriNumeroFir) return 'LEGATO_RENTRI'
    if (this._stato !== FIRStato.BOZZA) return 'NON_BOZZA'
    if (this._firmePresenti) return 'FIRMATO'
    if (this._inAttesaFirmaProduttore) return 'IN_ATTESA_FIRMA_PRODUTTORE'
    return null
  }

  /**
   * Sostituisce il contenuto di una bozza (piano D6/D7/D9). Cambia SOLO i campi che il DTO descrive:
   * `descrizione`, `categoria` e `tipoOperazione` del rifiuto si conservano; stato, numero, firme,
   * campi RENTRI, tenant e creatore non si toccano. I facoltativi vuoti (`''`/`undefined`) valgono
   * `null` e si normalizzano PRIMA del confronto. Atomico: se un controllo fallisce non cambia nulla.
   *
   * @returns i nomi dei campi cambiati (`[]` = nessun cambiamento, niente da salvare).
   */
  modificaBozza(contenuto: ContenutoBozzaFIR): string[] {
    this.assertNessunLegameProposto('modificaBozza')
    if (this._rentriNumeroFir) {
      throw new MetodoLocaleNonConsentitoSuFirLegatoError(
        'modificaBozza',
        'la modifica del formulario su RENTRI'
      )
    }
    const motivo = this.motivoNonModificabile()
    if (motivo) {
      throw new FirNonModificabileError(motivo)
    }

    const r = contenuto.rifiuto
    if (typeof r.quantita !== 'number' || !Number.isFinite(r.quantita)) {
      throw new DomainError('La quantità del rifiuto deve essere un numero')
    }
    // Errore di dominio se <= 0; creata prima di scrivere qualunque campo.
    const quantita = Quantita.create(r.quantita, r.unitaMisura)

    const vuotoANull = <T>(v: T | null | undefined): T | null =>
      v === undefined || v === null || (v as unknown) === '' ? null : v
    const nuovoCerCode = r.cerCode
    const nuovoStatoFisico = vuotoANull(r.statoFisico)
    const nuoveHp = vuotoANull(r.caratteristichePericolo)
    const nuoviColli = vuotoANull(r.numeroColli)
    const nuovoCodiceOperazione = vuotoANull(r.codiceOperazione)
    const nuoveAnnotazioni = vuotoANull(contenuto.annotazioni)

    const attuale = this._rifiuto
    const cambiati: string[] = []
    const diverso = (campo: string, a: unknown, b: unknown): void => {
      if (a !== b) cambiati.push(campo)
    }
    diverso('cerCode', attuale.cerCode, nuovoCerCode)
    diverso('quantita', attuale.quantita.valore, quantita.valore)
    diverso('unitaMisura', attuale.quantita.unitaMisura, quantita.unitaMisura)
    diverso('statoFisico', vuotoANull(attuale.statoFisico), nuovoStatoFisico)
    diverso('caratteristichePericolo', vuotoANull(attuale.caratteristichePericolo), nuoveHp)
    diverso('numeroColli', vuotoANull(attuale.numeroColli), nuoviColli)
    diverso('codiceOperazione', vuotoANull(attuale.codiceOperazione), nuovoCodiceOperazione)

    if (
      this._produttoreId !== contenuto.produttoreId ||
      !FIR.stessaParte(this._produttore, contenuto.produttore)
    ) {
      cambiati.push('produttore')
    }
    if (
      this._trasportatoreId !== contenuto.trasportatoreId ||
      !FIR.stessaParte(this._trasportatore, contenuto.trasportatore)
    ) {
      cambiati.push('trasportatore')
    }
    if (
      this._destinatarioId !== contenuto.destinatarioId ||
      !FIR.stessaParte(this._destinatario, contenuto.destinatario)
    ) {
      cambiati.push('destinatario')
    }

    // Tratte: identiche se coincidono (trasportatoreId, tipoTratta, ordine) nello stesso ordine;
    // in quel caso restano le righe esistenti (con mezzo e data eventuali).
    const chiaveTratte = (t: TrattaTrasportoFIR[]): string =>
      [...t]
        .sort((x, y) => x.ordine - y.ordine)
        .map(x => `${x.trasportatoreId ?? ''}|${x.tipoTratta}|${x.ordine}`)
        .join(';')
    const tratteCambiate =
      chiaveTratte(this._trasportatoriAggiuntivi) !==
      chiaveTratte(contenuto.trasportatoriAggiuntivi)
    if (tratteCambiate) cambiati.push('trasportatoriAggiuntivi')

    diverso('annotazioni', this._annotazioni, nuoveAnnotazioni)
    diverso('provenienza', this._provenienza, contenuto.provenienza ?? null)
    diverso(
      'tipoTrattaPrincipale',
      this._tipoTrattaPrincipale,
      contenuto.tipoTrattaPrincipale ?? null
    )

    this._tratteModificate = tratteCambiate
    if (cambiati.length === 0) return []

    // Scrittura: solo i campi descritti dal DTO; descrizione/categoria/tipoOperazione restano.
    this._rifiuto = {
      ...attuale,
      cerCode: nuovoCerCode,
      quantita,
      statoFisico: nuovoStatoFisico ?? undefined,
      caratteristichePericolo: nuoveHp ?? undefined,
      numeroColli: nuoviColli ?? undefined,
      codiceOperazione: nuovoCodiceOperazione ?? undefined,
    }
    this._produttoreId = contenuto.produttoreId
    this._trasportatoreId = contenuto.trasportatoreId
    this._destinatarioId = contenuto.destinatarioId
    this._produttore = contenuto.produttore
    this._trasportatore = contenuto.trasportatore
    this._destinatario = contenuto.destinatario
    if (tratteCambiate) {
      this._trasportatoriAggiuntivi = [...contenuto.trasportatoriAggiuntivi]
    }
    this._annotazioni = nuoveAnnotazioni
    this._provenienza = contenuto.provenienza ?? null
    this._tipoTrattaPrincipale = contenuto.tipoTrattaPrincipale ?? null
    return cambiati
  }

  /** Confronto di due snapshot di una parte, con i facoltativi vuoti equivalenti a `null`. */
  private static stessaParte(a: ParteFIR | null, b: ParteFIR | null): boolean {
    if (!a || !b) return a === b
    const n = (v: string | undefined): string | null => (v ? v : null)
    return (
      n(a.registroId) === n(b.registroId) &&
      a.ragioneSociale === b.ragioneSociale &&
      a.partitaIva === b.partitaIva &&
      n(a.codiceFiscale) === n(b.codiceFiscale) &&
      n(a.sedeId) === n(b.sedeId) &&
      n(a.indirizzo) === n(b.indirizzo) &&
      n(a.targaVeicolo) === n(b.targaVeicolo) &&
      n(a.contatto) === n(b.contatto)
    )
  }

  emetti(numeroProgressivo: string, firmaProduttore: FirmaDigitale): void {
    if (this._stato !== FIRStato.BOZZA) {
      throw new InvalidStateTransitionError(this._stato, FIRStato.EMESSO)
    }

    if (!firmaProduttore) {
      throw new DomainError('FIR requires produttore signature before emission')
    }

    this._stato = FIRStato.EMESSO
    this._numeroProgressivo = numeroProgressivo
    this._firme.produttore = firmaProduttore

    this.addDomainEvent(new FIREmessoEvent(this._id, numeroProgressivo))
  }

  presaInCarico(data: Date, firmaTrasportatore: FirmaDigitale): void {
    this.assertNessunLegameProposto('presaInCarico')
    if (this._rentriNumeroFir) {
      throw new MetodoLocaleNonConsentitoSuFirLegatoError(
        'presaInCarico',
        "l'operazione di trasporto su RENTRI"
      )
    }

    if (this._stato !== FIRStato.EMESSO) {
      throw new InvalidStateTransitionError(this._stato, FIRStato.IN_TRANSITO)
    }

    this._stato = FIRStato.IN_TRANSITO
    this._dataPresaCarico = data
    this._firme.trasportatore = firmaTrasportatore

    this.addDomainEvent(new FIRPresaInCaricoEvent(this._id))
  }

  confermaConsegna(
    pesoEffettivo: number,
    firmaDestinatario: FirmaDigitale,
    noteDestinatario?: string
  ): void {
    this.assertNessunLegameProposto('confermaConsegna')
    if (this._rentriNumeroFir) {
      throw new MetodoLocaleNonConsentitoSuFirLegatoError(
        'confermaConsegna',
        "l'operazione di accettazione/respingimento su RENTRI (Task 4)"
      )
    }

    if (this._stato !== FIRStato.IN_TRANSITO) {
      throw new InvalidStateTransitionError(this._stato, FIRStato.CONSEGNATO)
    }

    // F2-7: nessuna tolleranza bloccante. Si accetta ogni quantità verificata valida
    // (finita, > 0, entro il limite della colonna Decimal(10,2)); lo scostamento
    // dalla dichiarata è un avviso calcolato (`scostamentoPeso`).
    if (
      !Number.isFinite(pesoEffettivo) ||
      pesoEffettivo <= 0 ||
      pesoEffettivo > PESO_EFFETTIVO_MASSIMO
    ) {
      throw new DomainError(
        `La quantità verificata a destino deve essere maggiore di zero e non superiore a ${PESO_EFFETTIVO_MASSIMO.toLocaleString('it-IT')}`
      )
    }

    this._stato = FIRStato.CONSEGNATO
    this._dataConsegna = new Date()
    this._pesoEffettivo = pesoEffettivo
    this._firme.destinatario = firmaDestinatario

    // 4ª copia: la firma/risposta del destinatario equivale alla restituzione
    // della 4ª copia al produttore (DM 59/2023). Si registra la data e le note.
    this._fourthCopyReturnedAt = new Date()
    if (noteDestinatario) {
      this._fourthCopyNotes = noteDestinatario
    }

    this.addDomainEvent(new FIRConsegnatoEvent(this._id, pesoEffettivo))
  }

  /**
   * Annulla un FIR NON legato a RENTRI, conservando il motivo (R3 Task 5:
   * il parametro era scartato, il motivo dell'annullamento andava perduto).
   */
  annulla(motivo: string): void {
    this.assertNessunLegameProposto('annulla')
    if (this._rentriNumeroFir) {
      throw new MetodoLocaleNonConsentitoSuFirLegatoError(
        'annulla',
        "l'operazione di annullamento su RENTRI (Task 5)"
      )
    }

    if (this._stato === FIRStato.CONSEGNATO) {
      throw new DomainError('Cannot annull a completed FIR')
    }

    if (!motivo || motivo.trim() === '') {
      throw new DomainError('Il motivo di annullamento è obbligatorio')
    }

    this._stato = FIRStato.ANNULLATO
    this._motivoAnnullamento = motivo
    this.addDomainEvent(new FIRAnnullatoEvent(this._id, motivo))
  }

  /**
   * Registra il testo delle note di annullamento RENTRI (R3 Task 5) su un FIR
   * GIÀ riconciliato ad ANNULLATO da `applyRentriStato` (l'ente ha già
   * confermato l'annullamento: qui si registra solo il testo trasmesso con
   * `POST /{numero_fir}/note-annullamento`). A differenza di `annulla()`,
   * questo metodo è ammesso SOLO per un FIR legato a RENTRI — è l'inverso
   * della stessa guardia.
   */
  registraNoteAnnullamentoRentri(note: string): void {
    if (!this._rentriNumeroFir) {
      throw new DomainError(
        "Questo FIR non è legato a RENTRI: usare annulla() per l'annullamento locale."
      )
    }
    if (this._stato !== FIRStato.ANNULLATO) {
      throw new DomainError(
        `Le note di annullamento richiedono che il FIR sia già ANNULLATO (stato attuale: ${this._stato}).`
      )
    }
    if (!note || note.trim() === '') {
      throw new DomainError('La nota di annullamento non può essere vuota.')
    }
    this._motivoAnnullamento = note
  }

  // RENTRI sync — business methods
  //
  // Regole di dominio (decise per questo task, v. report R0 Task 2):
  // 1. Trasmissibilità: solo un FIR emesso (EMESSO/IN_TRANSITO/CONSEGNATO)
  //    può essere trasmesso a RENTRI. Una BOZZA non è ancora un documento
  //    definitivo (l'operatore può ancora modificarla o scartarla), quindi
  //    non genera alcun adempimento verso l'ente. Un FIR ANNULLATO, per lo
  //    stesso motivo, non va notificato.
  // 2. Anti-duplicazione: un FIR già legato a un numero_fir RENTRI (in
  //    qualunque modo l'aggancio sia nato: nostra trasmissione, acquisizione
  //    da terzi, aggancio manuale) non è ritrasmissibile. Ritrasmettere
  //    creerebbe un secondo formulario duplicato presso l'ente — un
  //    problema normativo, non un semplice errore tecnico da poter
  //    ritentare.
  // 3. Tentativi e backoff: delegati a RENTRISyncStatus (già esistente),
  //    che implementa max 5 tentativi con backoff esponenziale 60s→60min.
  //    È deliberatamente più conservativo del backoff del client HTTP
  //    (1s→30s, per singola richiesta con Retry-After): qui si parla del
  //    ritentativo dell'INTERA operazione di sync (un nuovo job), non della
  //    singola chiamata REST. Un backoff troppo aggressivo a questo livello
  //    rischierebbe di martellare un ente che risponde 423 bandendo il
  //    chiamante per troppe richieste non valide.
  // 4. markRENTRISynced registra il numero ufficiale (rentriNumeroFir,
  //    chiave stabile del legame) e, se disponibile, l'identificativo
  //    tecnico dell'ultima trasmissione (rentriTransazioneId) separatamente:
  //    è il punto del Task 1 (i due campi hanno semantica diversa e non
  //    vanno confusi).

  /**
   * Verifica se il FIR può essere trasmesso a RENTRI ora (v. regole 1 e 2
   * sopra), incluso lo stato di sincronizzazione (RENTRISyncStatus.canRetry():
   * esclude un sync già in corso e un fallimento permanente).
   */
  canSyncToRENTRI(): boolean {
    return (
      !this._bloccatoInvio &&
      !this._continuitaPeriodoId &&
      this.emessoENonGiaLegatoARentri() &&
      this._rentriSyncStatus.canRetry()
    )
  }

  /**
   * Precondizioni comuni a `canSyncToRENTRI` e `avviaTentativoRentri`: il FIR e'
   * emesso (EMESSO, IN_TRANSITO o CONSEGNATO) e non ha ancora un numero
   * ufficiale RENTRI. Lo stato di sincronizzazione resta fuori: i due chiamanti
   * lo valutano diversamente (la ripresa dopo uno stallo ammette SYNCING).
   */
  private emessoENonGiaLegatoARentri(): boolean {
    const statoEmesso =
      this._stato === FIRStato.EMESSO ||
      this._stato === FIRStato.IN_TRANSITO ||
      this._stato === FIRStato.CONSEGNATO
    const nonGiaLegato = this._rentriNumeroFir === null
    return statoEmesso && nonGiaLegato
  }

  /**
   * Segna l'avvio di un tentativo di trasmissione a RENTRI. Accetta anche un
   * FIR già in SYNCING: è la ripresa dopo uno stallo (processo morto a metà),
   * che altrimenti resterebbe bloccato per sempre.
   */
  avviaTentativoRentri(ora: Date): void {
    const ripresaDaStallo = this._rentriSyncStatus.getStatus() === 'SYNCING'
    if (
      this._bloccatoInvio ||
      this._continuitaPeriodoId ||
      !this.emessoENonGiaLegatoARentri() ||
      !(ripresaDaStallo || this._rentriSyncStatus.canRetry())
    ) {
      throw new DomainError('FIR non trasmissibile a RENTRI nello stato corrente')
    }
    this._rentriSyncStatus = this._rentriSyncStatus.markAsSyncing()
    this._rentriSyncAvviatoAt = ora
  }

  /**
   * Registra la transazione di creazione accettata dall'ente, prima di
   * leggerne l'esito: se il processo muore da qui in poi, il tentativo
   * successivo la riprende invece di creare un doppione.
   */
  registraTransazioneInAttesa(transazioneId: string): void {
    this._rentriTransazioneInAttesa = transazioneId
    this._rentriTransazioneId = transazioneId
  }

  /** Chiude la transazione in attesa dopo aver letto un esito negativo. */
  chiudiTransazioneInAttesa(): void {
    this._rentriTransazioneInAttesa = null
  }

  /**
   * Esito della creazione incerto (timeout/rete dopo l'invio): il formulario
   * potrebbe esistere presso l'ente. Blocca i tentativi automatici finché un
   * operatore non verifica (v. `riapriTrasmissioneDopoVerifica`).
   */
  segnaTrasmissioneIncerta(motivo: string, correlationId?: string): void {
    this.markRENTRISyncFailed(motivo, 'RENTRI_TRASMISSIONE_INCERTA', correlationId)
    this._rentriTransazioneInAttesa = null
  }

  /** Riapre la trasmissione dopo verifica manuale; vietato su un FIR già legato. */
  riapriTrasmissioneDopoVerifica(): void {
    if (this._rentriNumeroFir !== null) {
      throw new DomainError('FIR già legato a RENTRI: nessuna trasmissione da riaprire')
    }
    this._rentriSyncStatus = this._rentriSyncStatus.riapriDopoVerificaManuale()
  }

  /**
   * Registra l'esito positivo della trasmissione. `numeroFir` è il numero
   * ufficiale assegnato dall'ente (obbligatorio, v. regola 4); `transazioneId`
   * è l'identificativo tecnico dell'ultima chiamata REST (opzionale, utile
   * per correlazione/supporto ma non è la chiave del legame). L'origine del
   * legame è sempre TRASMESSO_DA_NOI: questo metodo modella solo l'esito di
   * una trasmissione partita da qui.
   */
  markRENTRISynced(numeroFir: string, transazioneId?: string, correlationId?: string): void {
    if (!numeroFir || numeroFir.trim() === '') {
      throw new DomainError(
        'Numero FIR RENTRI mancante: impossibile registrare la sincronizzazione'
      )
    }

    this._rentriSyncStatus = this._rentriSyncStatus.markAsSynced(numeroFir)
    this._rentriNumeroFir = numeroFir
    this._rentriTransazioneInAttesa = null
    if (transazioneId) {
      this._rentriTransazioneId = transazioneId
    }
    this._rentriOrigineLegame = RentriOrigineLegame.TRASMESSO_DA_NOI

    this.addDomainEvent(
      new FIRRENTRISincronizzatoEvent(
        this._id,
        numeroFir,
        this._rentriSyncStatus.getAttempts(),
        correlationId
      )
    )
  }

  /**
   * Registra un fallimento di trasmissione (v. regola 3 per tentativi/backoff).
   */
  markRENTRISyncFailed(errorMessage: string, errorCode?: string, correlationId?: string): void {
    this._rentriSyncStatus = this._rentriSyncStatus.markAsFailed(errorMessage, errorCode)

    const willRetry = this._rentriSyncStatus.canRetry()

    this.addDomainEvent(
      new FIRRENTRISyncFallitoEvent(
        this._id,
        errorMessage,
        errorCode,
        this._rentriSyncStatus.getAttempts(),
        willRetry,
        willRetry ? this._rentriSyncStatus.getNextRetryAt() : undefined,
        correlationId
      )
    )
  }

  /**
   * Registra un esito POSITIVO di trasmissione che, a differenza di
   * `markRENTRISynced`, NON diventa subito il legame ufficiale: è il
   * comportamento della modalità IBRIDA (v. `TrasmettiFIRSecondoModalitaUseCase`),
   * dove la trasmissione parte da sola ma l'aggancio richiede una conferma
   * esplicita dell'utente prima di considerare il FIR legato.
   *
   * Perché riusare `RENTRISyncStatus.markAsSynced` invece di uno stato
   * dedicato: il VO passa a SYNCED (che blocca `canRetry()`), esattamente
   * l'effetto voluto — nessun nuovo tentativo automatico mentre una proposta
   * è in attesa — senza introdurre un sesto stato nell'enum persistito
   * (`rentri_sync_status`, colonna DB) solo per questa sfumatura. La
   * distinzione "tecnicamente riuscito ma non ancora legato" vive invece nel
   * nuovo campo `rentriNumeroFirProposto`: finché è valorizzato e
   * `rentriNumeroFir` resta `null`, il FIR è "in attesa di conferma".
   */
  proporreLegameRENTRI(numeroFir: string, transazioneId?: string, correlationId?: string): void {
    if (!numeroFir || numeroFir.trim() === '') {
      throw new DomainError('Numero FIR RENTRI mancante: impossibile proporre il legame')
    }

    this._rentriSyncStatus = this._rentriSyncStatus.markAsSynced(numeroFir)
    this._rentriNumeroFirProposto = numeroFir
    this._rentriTransazioneInAttesa = null
    if (transazioneId) {
      // rentriTransazioneId è solo l'identificativo tecnico dell'ultima
      // trasmissione (non la chiave di aggancio): può essere registrato da
      // subito, anche prima della conferma, senza implicare alcun legame.
      this._rentriTransazioneId = transazioneId
    }

    this.addDomainEvent(new FIRRENTRILegameDaConfermareEvent(this._id, numeroFir, correlationId))
  }

  /**
   * Conferma esplicita dell'utente: promuove la proposta in attesa
   * (`proporreLegameRENTRI`) al legame ufficiale, con la stessa semantica di
   * `markRENTRISynced` (origine TRASMESSO_DA_NOI, perché la trasmissione è
   * partita da qui).
   */
  confermaLegameRENTRI(correlationId?: string): void {
    if (!this._rentriNumeroFirProposto) {
      throw new DomainError('Nessun legame RENTRI in attesa di conferma per questo FIR')
    }

    if (this._rentriNumeroFir) {
      // Mai sovrascrivere in silenzio un legame diverso (o gia' uguale): va rilasciato prima.
      throw new DomainError(
        `FIR già legato al numero RENTRI ${this._rentriNumeroFir}: impossibile confermare la proposta ${this._rentriNumeroFirProposto}`
      )
    }

    const numeroFir = this._rentriNumeroFirProposto
    this._rentriNumeroFir = numeroFir
    this._rentriOrigineLegame = RentriOrigineLegame.TRASMESSO_DA_NOI
    this._rentriNumeroFirProposto = null

    this.addDomainEvent(
      new FIRRENTRISincronizzatoEvent(
        this._id,
        numeroFir,
        this._rentriSyncStatus.getAttempts(),
        correlationId
      )
    )
  }

  /**
   * Rifiuta la proposta di legame in attesa (es. l'operatore riconosce un
   * errore prima di confermare). Riporta lo stato di sync a PENDING: il FIR
   * torna trasmissibile per un nuovo tentativo (manuale o automatico).
   * Non ancora esposta da alcun endpoint (Task 2 di R1 copre solo l'avvio
   * automatico e la conferma): disponibile per l'interfaccia di conferma
   * esplicita che R1 Task 3/4 costruiranno lato utente.
   */
  rifiutaLegameRENTRI(): void {
    if (!this._rentriNumeroFirProposto) {
      throw new DomainError('Nessun legame RENTRI in attesa di conferma per questo FIR')
    }

    this._rentriNumeroFirProposto = null
    this._rentriSyncStatus = RENTRISyncStatus.pending()
  }

  // Aggancio a un formulario altrui (R2 Task 3) — due modi distinti di
  // legare questo FIR a un numero_fir che NON è nato da una nostra
  // trasmissione (v. markRENTRISynced/confermaLegameRENTRI, sopra):
  //
  // 1. agganciaFormularioAcquisito: il FIR locale nasce da zero a partire
  //    dal dettaglio RENTRI di un formulario di cui si è appena acquisita
  //    la visibilità (creato da un'altra controparte, es. il produttore).
  //    Si invoca subito dopo la creazione del FIR (Task 5), mai su un FIR
  //    preesistente — quello è il caso del metodo successivo.
  // 2. agganciaManualmente: un FIR locale preesistente (tipicamente una
  //    bozza o un record incompleto creato prima di conoscere il numero
  //    ufficiale) viene riconciliato a mano dall'operatore con un
  //    numero_fir che solo l'operatore può riconoscere come lo stesso
  //    movimento — non automatizzabile.
  //
  // Entrambi condividono la stessa precondizione: il FIR non deve avere già
  // un legame (in nessuna delle tre origini). Un formulario già legato non
  // si ri-lega direttamente a un numero diverso: bisogna prima rilasciare
  // il legame esistente (rilasciaLegameRENTRI). La ragione è di tracciabilità,
  // non solo tecnica — un secondo aggancio silenzioso su un FIR già legato
  // cancellerebbe, senza lasciarne evidenza, il fatto che era legato a
  // *un altro* formulario: un errore di questo tipo va reso visibile ed
  // esplicito (sgancio, poi nuovo aggancio), non nascosto da una sovrascrittura.

  /**
   * Lega questo FIR a un formulario RENTRI di cui si è acquisita la
   * visibilità (creato da un'altra controparte). Vedi nota sopra: si usa
   * solo sul FIR appena creato dal dettaglio RENTRI (Task 5), non per
   * riconciliare un FIR preesistente (v. agganciaManualmente).
   */
  agganciaFormularioAcquisito(numeroFir: string, correlationId?: string): void {
    this.assertNonGiaLegatoRENTRI()
    if (!numeroFir || numeroFir.trim() === '') {
      throw new DomainError(
        "Numero FIR RENTRI mancante: impossibile registrare l'acquisizione del formulario"
      )
    }

    this._rentriNumeroFir = numeroFir
    this._rentriOrigineLegame = RentriOrigineLegame.ACQUISITO_DA_TERZI

    this.addDomainEvent(
      new FIRRENTRIAgganciatoEvent(
        this._id,
        numeroFir,
        RentriOrigineLegame.ACQUISITO_DA_TERZI,
        correlationId
      )
    )
  }

  /**
   * Lega manualmente questo FIR (preesistente nel gestionale) a un
   * numero_fir che l'operatore riconosce essere lo stesso movimento. È una
   * riconciliazione a giudizio umano: nessuna validazione automatica può
   * sostituirla, quindi il metodo non verifica altro oltre alla
   * precondizione comune (nessun legame già presente).
   */
  agganciaManualmente(numeroFir: string, correlationId?: string): void {
    this.assertNonGiaLegatoRENTRI()
    if (!numeroFir || numeroFir.trim() === '') {
      throw new DomainError("Numero FIR RENTRI mancante: impossibile registrare l'aggancio manuale")
    }

    this._rentriNumeroFir = numeroFir
    this._rentriOrigineLegame = RentriOrigineLegame.AGGANCIO_MANUALE

    this.addDomainEvent(
      new FIRRENTRIAgganciatoEvent(
        this._id,
        numeroFir,
        RentriOrigineLegame.AGGANCIO_MANUALE,
        correlationId
      )
    )
  }

  /**
   * UN SOLO punto della regola: un FIR con un legame solo PROPOSTO (IBRIDA, `proporreLegameRENTRI`)
   * ha gia' un formulario vivo presso l'ente, quindi va confermato o rifiutato prima di ogni
   * operazione locale. Con un legame gia' confermato (`rentriNumeroFir`) valgono le guardie di
   * ciascun metodo.
   */
  private assertNessunLegameProposto(operazione: string): void {
    if (this._rentriNumeroFirProposto && !this._rentriNumeroFir) {
      throw new FirLegameDaConfermareError(this._rentriNumeroFirProposto, operazione)
    }
  }

  /**
   * Precondizione comune ai due metodi di aggancio sopra: rifiuta se il FIR
   * ha già un legame, citando l'origine esistente nel messaggio (utile
   * all'utente e al log) — un formulario legato non si ri-lega, va prima
   * rilasciato con `rilasciaLegameRENTRI`.
   */
  private assertNonGiaLegatoRENTRI(): void {
    this.assertNessunLegameProposto('aggancio')
    if (this._rentriNumeroFir) {
      throw new DomainError(
        `FIR già legato al numero RENTRI ${this._rentriNumeroFir} (origine: ${this._rentriOrigineLegame}): ` +
          'rilasciare il legame esistente prima di agganciarne un altro'
      )
    }
  }

  /**
   * Lo sgancio: operazione inversa dell'aggancio, corrispondente al
   * rilascio di visibilità verso RENTRI (POST /{numero_fir}/rilascio-
   * visibilita/{num_iscr_sito}). Riporta il FIR a "non legato"
   * (rentriNumeroFir/rentriOrigineLegame = null) — il FIR locale NON viene
   * cancellato, resta come record, coerente con la semantica del contratto
   * ("abbandona senza cancellare dall'ente": il formulario resta su RENTRI,
   * smette solo di comparire tra quelli visibili a questa unità locale).
   *
   * Consentito SOLO se l'origine corrente è ACQUISITO_DA_TERZI o
   * AGGANCIO_MANUALE — MAI su TRASMESSO_DA_NOI: un formulario che questo
   * gestionale ha creato non si "rilascia" (l'ente continuerebbe a
   * considerarlo nostro), si annullerebbe con gli endpoint del ciclo di
   * vita (R3). Impedire questa confusione qui, con un messaggio di dominio
   * esplicito, invece di lasciare che sia solo una convenzione della UI che
   * un futuro chiamante (script, altro endpoint) potrebbe ignorare.
   */
  rilasciaLegameRENTRI(correlationId?: string): void {
    if (!this._rentriNumeroFir || !this._rentriOrigineLegame) {
      throw new DomainError('Nessun legame RENTRI da rilasciare per questo FIR')
    }
    if (this._rentriOrigineLegame === RentriOrigineLegame.TRASMESSO_DA_NOI) {
      throw new DomainError(
        'Un formulario trasmesso da questo gestionale non si rilascia: ' +
          'per annullarlo usare gli endpoint del ciclo di vita RENTRI (R3)'
      )
    }

    const numeroFirRilasciato = this._rentriNumeroFir
    const origineRilasciata = this._rentriOrigineLegame

    this._rentriNumeroFir = null
    this._rentriOrigineLegame = null

    this.addDomainEvent(
      new FIRRENTRILegameRilasciatoEvent(
        this._id,
        numeroFirRilasciato,
        origineRilasciata,
        correlationId
      )
    )
  }

  // Riconciliazione ciclo di vita RENTRI (Task 1, R3) — v. StatoFormulario e
  // mapStatoFormularioToFIRStato sopra per la mappatura completa.
  //
  // Metodo deterministico e puro: nessuna chiamata di rete qui dentro (la fa
  // lo use case che lo invoca, Task 2-6 R3). Applica la mappatura al
  // FIRStato interno con UNA protezione: una volta che il FIR ha raggiunto
  // uno stato TERMINALE (CONSEGNATO/ANNULLATO), FIRStato non regredisce più
  // — anche se una lettura successiva (race fra polling, risposta obsoleta
  // arrivata in ordine sbagliato) mapperebbe a IN_TRANSITO. `rentriStatoFormulario`
  // invece riflette SEMPRE l'ultimo valore noto dell'ente: non è un derivato
  // monotono, è "l'ultimo stato che ci ha detto RENTRI".

  /**
   * Riconcilia lo stato ente (`nuovoStato`) con il FIR. Rifiuta se il FIR non
   * è legato a RENTRI (`rentriNumeroFir` assente): non ha senso riconciliare
   * uno stato ente su un FIR che l'ente non conosce.
   */
  applyRentriStato(nuovoStato: StatoFormulario, correlationId?: string): void {
    if (!this._rentriNumeroFir) {
      throw new FIRNonLegatoRentriError()
    }

    const statoRentriPrecedente = this._rentriStatoFormulario
    const statoDerivato = mapStatoFormularioToFIRStato(nuovoStato)
    const eTerminale = (s: FIRStato): boolean =>
      s === FIRStato.CONSEGNATO || s === FIRStato.ANNULLATO
    const statoInternoEraTerminale = eTerminale(this._stato)

    // rentriStatoFormulario si aggiorna sempre: è l'ultimo stato noto
    // dell'ente, non un derivato protetto da monotonia.
    this._rentriStatoFormulario = nuovoStato

    // La protezione vale SOLO contro una regressione verso uno stato NON
    // terminale (una risposta di polling obsoleta arrivata fuori ordine
    // farebbe tornare il FIR a IN_TRANSITO dopo un esito finale).
    //
    // NON vale fra due stati terminali: `Accettato` → `Annullato` non è una
    // race, è l'ente che annulla un formulario già accettato — un evento
    // legittimo del ciclo reale. Bloccarlo lascerebbe il gestionale su
    // CONSEGNATO mentre l'ente dice Annullato, cioè esattamente le due verità
    // divergenti che questo disegno esiste per impedire. Fra l'ipotesi "è una
    // risposta vecchia" e "l'ente ha davvero cambiato esito", su uno stato
    // terminale comanda l'ente.
    //
    // Eccezione voluta (FIR in viaggio, P8): un respingimento (`RespintoAccettatoParzialmente`) vale CONSEGNATO
    // solo finche' nessuno indica un nuovo destinatario. Quando l'ente passa ai suoi stati, il FIR e' di nuovo
    // in transito fino a un esito finale. Si riapre SOLO da CONSEGNATO e SOLO con stati che esistono unicamente
    // dopo un respingimento: una lettura obsoleta di un qualunque altro stato non lo riapre mai.
    // Si riapre solo se l'ultimo stato noto dell'ente e' proprio il respingimento: dopo un `Accettato` (o senza
    // respingimento noto) una lettura fuori ordine di uno di questi stati non riapre mai il FIR.
    const riapreConDestinatarioSuccessivo =
      this._stato === FIRStato.CONSEGNATO &&
      statoRentriPrecedente === 'RespintoAccettatoParzialmente' &&
      (nuovoStato === 'FirmaDestinatarioSuccessivo' ||
        nuovoStato === 'FirmaAccettazioneSuccessiva' ||
        nuovoStato === 'InserimentoAccettazione')
    if (!statoInternoEraTerminale || eTerminale(statoDerivato) || riapreConDestinatarioSuccessivo) {
      this._stato = statoDerivato
    }

    this.addDomainEvent(
      new RentriStatoRiconciliato(
        this._rentriNumeroFir,
        statoRentriPrecedente,
        nuovoStato,
        this._stato,
        correlationId
      )
    )
  }

  /**
   * Indica se il FIR è idoneo per un nuovo tentativo automatico dopo un
   * fallimento (delega a RENTRISyncStatus.canRetry()): tiene conto sia del
   * conteggio dei tentativi residui sia del codice dell'ultimo errore — un
   * errore non ritentabile (es. RENTRI_FORBIDDEN, 403) ferma il ciclo subito,
   * anche con tentativi ancora disponibili.
   */
  needsRENTRIRetry(): boolean {
    return this._rentriSyncStatus.canRetry()
  }

  /**
   * Prossimo istante utile per ritentare, secondo il backoff esponenziale di
   * RENTRISyncStatus.
   */
  getNextRENTRIRetryAt(): Date {
    return this._rentriSyncStatus.getNextRetryAt()
  }

  /**
   * Alias esplicito su AggregateRoot.domainEvents: alcuni chiamanti
   * applicativi (es. SyncFIRToRENTRIUseCase) invocano un metodo invece di
   * leggere la proprietà.
   */
  getDomainEvents(): DomainEvent[] {
    return this.domainEvents
  }

  // Getters
  get id(): string {
    return this._id
  }

  get stato(): FIRStato {
    return this._stato
  }

  /** Versione della riga alla lettura o all'ultimo salvataggio (0 = mai salvato). */
  get versione(): number {
    return this._versione
  }

  /**
   * Solo infrastruttura: lo chiama il repository dopo una scrittura riuscita, per allineare
   * l'aggregate alla versione appena scritta. Il dominio non deve invocarlo.
   */
  registraVersioneSalvata(versione: number): void {
    this._versione = versione
  }

  /** Le tratte aggiuntive sono cambiate nell'ultima `modificaBozza`: il repository le sostituisce. */
  get tratteModificate(): boolean {
    return this._tratteModificate
  }

  get numeroProgressivo(): string | null {
    return this._numeroProgressivo
  }

  get produttoreId(): string {
    return this._produttoreId
  }

  get rifiuto(): FIRRifiuto {
    return this._rifiuto
  }

  get trasportatoreId(): string {
    return this._trasportatoreId
  }

  get destinatarioId(): string {
    return this._destinatarioId
  }

  get dataPresaCarico(): Date | null {
    return this._dataPresaCarico
  }

  get dataConsegna(): Date | null {
    return this._dataConsegna
  }

  get pesoEffettivo(): number | null {
    return this._pesoEffettivo
  }

  /** Scostamento fra quantità dichiarata e verificata a destino (calcolato, non salvato). */
  get scostamentoPeso(): ScostamentoPeso | null {
    if (this._pesoEffettivo === null) return null
    return calcolaScostamentoPeso(
      this._rifiuto.quantita.valore,
      this._pesoEffettivo,
      this._rifiuto.quantita.unitaMisura
    )
  }

  get firme(): FirmeDigitali {
    return this._firme
  }

  get createdAt(): Date {
    return this._createdAt
  }

  /** Tenant proprietario del FIR (isolamento multi-tenant). */
  get tenantId(): string | null {
    return this._tenantId
  }

  /** Utente (operatore) che ha creato il FIR. */
  get creatoDaUserId(): string | null {
    return this._creatoDaUserId
  }

  /** Snapshot anagrafico del produttore al momento della creazione. */
  get produttore(): ParteFIR | null {
    return this._produttore
  }

  /** Snapshot anagrafico del trasportatore al momento della creazione. */
  get trasportatore(): ParteFIR | null {
    return this._trasportatore
  }

  /** Snapshot anagrafico del destinatario al momento della creazione. */
  get destinatario(): ParteFIR | null {
    return this._destinatario
  }

  /**
   * Trasportatori aggiuntivi (tratte intermodali), snapshot ordinati per
   * `ordine`. Vuoto per un FIR mono-trasportatore.
   */
  get trasportatoriAggiuntivi(): TrattaTrasportoFIR[] {
    return this._trasportatoriAggiuntivi
  }

  /** 4.7: ritiro programmato di origine, o `null`. */
  /** Origine del trasbordo parziale: solo per un figlio appena creato (la lettura dal database passa dal repository del legame). */
  get trasbordoOrigine(): OrigineTrasbordoFIR | null {
    return this._trasbordoOrigine
  }

  get ritiroId(): string | null {
    return this._ritiroId
  }

  /**
   * Continuita' RENTRI (K10, sola lettura): periodo in cui il FIR e' nato come cartaceo vidimato, o `null`.
   * Lo valorizza il repository alla lettura (`firs.continuita_periodo_id`); non entra nel documento firmato.
   */
  get continuita(): ContinuitaDelFir | null {
    return this._continuita
  }

  /**
   * Numero dell'ente della scorta consumato da questo FIR (cartaceo vidimato, anche fuori continuita'),
   * o `null`. Lo valorizza il repository alla lettura; distinto da `rentriNumeroFir` (legame con l'ente).
   */
  get numeroVidimatoConsumato(): string | null {
    return this._numeroVidimatoConsumato
  }

  /** Campo 17 FIR (DM 59/2023): annotazioni libere. */
  get annotazioni(): string | null {
    return this._annotazioni
  }

  /** Data restituzione 4ª copia dal destinatario al produttore. */
  get fourthCopyReturnedAt(): Date | null {
    return this._fourthCopyReturnedAt
  }

  /** Note/esito del destinatario (4ª copia FIR). */
  get fourthCopyNotes(): string | null {
    return this._fourthCopyNotes
  }

  /** Stato di sincronizzazione RENTRI (tentativi, backoff, ultimo errore). */
  get rentriSyncStatus(): RENTRISyncStatus {
    return this._rentriSyncStatus
  }

  /** Numero ufficiale RENTRI (numero_fir): chiave stabile del legame. */
  get rentriNumeroFir(): string | null {
    return this._rentriNumeroFir
  }

  /** Identificativo tecnico dell'ultima trasmissione REST verso RENTRI. */
  get rentriTransazioneId(): string | null {
    return this._rentriTransazioneId
  }

  /** Transazione di creazione accettata di cui non si è ancora letto l'esito. */
  get rentriTransazioneInAttesa(): string | null {
    return this._rentriTransazioneInAttesa
  }

  /** Istante di avvio dell'ultimo tentativo di trasmissione. */
  /** Fase 3: il FIR e' bloccato all'invio a RENTRI (importato, in attesa di riconciliazione). */
  get bloccatoInvio(): boolean {
    return this._bloccatoInvio
  }

  /** K6b: periodo di continuita' in cui e' nato il FIR (cartaceo per sempre), o null. */
  get continuitaPeriodoId(): string | null {
    return this._continuitaPeriodoId
  }

  get motivoBloccoInvio(): string | null {
    return this._motivoBloccoInvio
  }

  get rentriSyncAvviatoAt(): Date | null {
    return this._rentriSyncAvviatoAt
  }

  /** Come è nato il legame con rentriNumeroFir. */
  get rentriOrigineLegame(): RentriOrigineLegame | null {
    return this._rentriOrigineLegame
  }

  /**
   * Numero ufficiale RENTRI in attesa di conferma (modalità IBRIDA):
   * valorizzato da `proporreLegameRENTRI`, azzerato da
   * `confermaLegameRENTRI`/`rifiutaLegameRENTRI`. `null` se non c'è alcuna
   * proposta pendente (nessuna trasmissione IBRIDA in corso o già decisa).
   */
  get rentriNumeroFirProposto(): string | null {
    return this._rentriNumeroFirProposto
  }

  /**
   * Ultimo stato noto del formulario presso l'ente (v. `applyRentriStato`).
   * `null` se il FIR non è mai stato riconciliato.
   */
  get rentriStatoFormulario(): StatoFormulario | null {
    return this._rentriStatoFormulario
  }

  /**
   * Motivo dell'annullamento (locale o RENTRI). `null` se il FIR non è stato
   * annullato, o se è stato annullato presso l'ente senza che la nota sia
   * stata registrata.
   */
  get motivoAnnullamento(): string | null {
    return this._motivoAnnullamento
  }

  /** Dati di viaggio della tratta principale; `null` se non caricati (FIR creato in memoria e mai riletto). */
  get datiViaggio(): DatiViaggioFIR | null {
    return this._datiViaggio
  }

  /**
   * Imposta i dati di viaggio mostrati dall'aggregate. NON li persiste: la scrittura e' di
   * `IDatiViaggioFirRepository`, fuori dal `save` dell'aggregate.
   */
  impostaDatiViaggio(dati: DatiViaggioFIR | null): void {
    this._datiViaggio = dati
  }

  /**
   * Provenienza del rifiuto (URBANO/SPECIALE). `null` per i FIR creati prima
   * dell'introduzione del campo (colonna nullable, mai valorizzata a posteriori).
   */
  get provenienza(): ProvenienzaRifiuto | null {
    return this._provenienza
  }

  /**
   * Modalità di trasporto della tratta principale (Campo 4). `null` per i FIR
   * creati prima dell'introduzione del campo (colonna nullable, mai
   * valorizzata a posteriori).
   */
  get tipoTrattaPrincipale(): TipoTratta | null {
    return this._tipoTrattaPrincipale
  }

  private static generateId(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0
      const v = c === 'x' ? r : (r & 0x3) | 0x8
      return v.toString(16)
    })
  }
}
