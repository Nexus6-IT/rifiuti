export enum FIRStato {
  BOZZA = 'BOZZA',
  EMESSO = 'EMESSO',
  IN_TRANSITO = 'IN_TRANSITO',
  CONSEGNATO = 'CONSEGNATO',
  ANNULLATO = 'ANNULLATO',
}

/**
 * Firma applicativa (NON qualificata) allegata alle transizioni di stato del FIR.
 * Deriva dall'utente loggato; non sostituisce la firma digitale qualificata.
 */
export interface FirmaApplicativa {
  firmatario: string
  certificato: string
}

/**
 * Scostamento fra quantità dichiarata e verificata a destino (F2-7), nell'unità del FIR.
 * Calcolato dal backend; `oltreSoglia` è l'avviso (soglia 10%), mai un blocco.
 */
export interface ScostamentoPeso {
  differenza: number
  /** Percentuale a 1 decimale; null con quantità dichiarata <= 0. */
  percentuale: number | null
  unita: string
  /** null con quantità dichiarata <= 0. */
  oltreSoglia: boolean | null
}

/**
 * Snapshot anagrafico immutabile di una parte del FIR (produttore, trasportatore
 * o destinatario), "congelato" alla creazione a partire dai registri. NON è un
 * riferimento vivo: conserva i dati così com'erano (documento legale).
 */
export interface ParteFIR {
  registroId?: string
  ragioneSociale: string
  /** Stringa vuota per un privato (solo codice fiscale). */
  partitaIva: string
  codiceFiscale?: string | null
  /** Sede della ditta da cui è stato preso l'indirizzo (produttore e destinatario; assente sui FIR precedenti). */
  sedeId?: string | null
  indirizzo?: string
  targaVeicolo?: string
  contatto?: string
}

/** Perché una bozza non è modificabile (ordine unico dei motivi: backend, `MotivoNonModificabile`). */
export type MotivoNonModificabile =
  | 'LEGATO_RENTRI'
  | 'NON_BOZZA'
  | 'FIRMATO'
  | 'IN_ATTESA_FIRMA_PRODUTTORE'

/** Tratta aggiuntiva (trasporto intermodale) come restituita dal backend. */
export interface TrasportatoreAggiuntivoFIR {
  /** Assente se il trasportatore non è nel registro: la tratta non si può precompilare. */
  trasportatoreId?: string
  tipoTratta: 'TERRESTRE' | 'FERROVIARIA' | 'MARITTIMA'
  ordine: number
}

/** Dati di viaggio della tratta principale (colonne dedicate del backend, `DatiViaggioFIR`). */
export interface DatiViaggioFIR {
  verificatoInPartenza: boolean | null
  rinfusa: boolean | null
  conducenteNome: string | null
  conducenteCognome: string | null
  targaRimorchio: string | null
  percorso: string | null
  /**
   * Cio' che l'ente ha accettato con quantita' e trasporto: copia SEPARATA, accanto ai dati firmati
   * all'emissione (che dopo non cambiano).
   */
  dichiarato?: {
    quantita?: { valore: number; unitaMisura: string; numeroColli: number | null }
    trasporto?: { targaAutomezzo: string | null }
  } | null
}

export interface FIR {
  id: string
  /** Versione per il controllo ottimistico: va rinviata tale e quale nella modifica. */
  versione?: number
  /** Se true la bozza si può modificare ora (`motivoNonModificabile` è null). */
  modificabile?: boolean
  /** Perché il FIR non è modificabile; null se lo è. */
  motivoNonModificabile?: MotivoNonModificabile | null
  /** Motivo dell'annullamento (locale o note trasmesse a RENTRI); null se il FIR non è annullato. */
  motivoAnnullamento?: string | null
  /** Provenienza del rifiuto (Campo 1 FIR). */
  provenienza?: 'URBANO' | 'SPECIALE' | null
  /** Modalità di trasporto della tratta principale. */
  tipoTrattaPrincipale?: 'TERRESTRE' | 'FERROVIARIA' | 'MARITTIMA' | null
  /** Trasportatori aggiuntivi (tratte intermodali), ordinati per `ordine`. */
  trasportatoriAggiuntivi?: TrasportatoreAggiuntivoFIR[]
  /** FIR in viaggio P2: rinfusa e verifica in partenza, conducente, rimorchio e percorso della tratta principale. */
  datiViaggio?: DatiViaggioFIR | null
  numeroProgressivo?: string | null
  /** Anno di riferimento (campo client; non restituito dalla risposta backend). */
  anno: number
  stato: FIRStato
  produttoreId: string
  trasportatoreId: string
  destinatarioId: string
  /** Snapshot anagrafico del produttore (congelato alla creazione). */
  produttore?: ParteFIR | null
  /** Snapshot anagrafico del trasportatore (congelato alla creazione). */
  trasportatore?: ParteFIR | null
  /** Snapshot anagrafico del destinatario (congelato alla creazione). */
  destinatario?: ParteFIR | null
  rifiuto: {
    cerCode: string
    quantita: number
    unitaMisura: string
    /** Campo 2 FIR (DM 59/2023): stato fisico del rifiuto. */
    statoFisico?: string
    /** Campo 2 FIR: caratteristiche di pericolo HP (Reg. UE 1357/2014). */
    caratteristichePericolo?: string
    /** Campo 2 FIR: numero di colli. */
    numeroColli?: number
    descrizione?: string
    categoria?: string
    /** RECOVERY / DISPOSAL — categoria macro. */
    tipoOperazione?: string
    /** Campo 3 FIR: codice operazione R/D specifico (es. "R1", "D13"). */
    codiceOperazione?: string
  }
  /** Campo 17 FIR (DM 59/2023): annotazioni libere. */
  annotazioni?: string | null
  /**
   * Colonna `transport_date`: per un FIR non preso in carico in WasteFlow contiene il
   * ripiego del primo salvataggio. Come data dell'operazione usare `dataPresaCaricoEffettiva`.
   */
  dataPresaCarico?: string | null
  /** Data della presa in carico solo se registrata in WasteFlow (firma del trasportatore). */
  dataPresaCaricoEffettiva?: string | null
  dataConsegna?: string | null
  /** Quantità verificata a destinazione (4ª copia), nell'unità del FIR. */
  pesoEffettivo?: number | null
  /** Scostamento dalla quantità dichiarata (F2-7): solo un avviso, non blocca la consegna. */
  scostamentoPeso?: ScostamentoPeso | null
  /** 4ª copia: data restituzione dal destinatario al produttore. */
  fourthCopyReturnedAt?: string | null
  /** 4ª copia: note/esito del destinatario. */
  fourthCopyNotes?: string | null
  createdAt: string
  updatedAt?: string

  /**
   * Stato RENTRI (R1 Task 3): mostrato nella lista formulari, non in un
   * pannello separato — è il dato che l'operatore cerca senza cambiare
   * pagina. Valori reali: PENDING | SYNCING | SYNCED | FAILED |
   * PERMANENTLY_FAILED (v. backend RENTRISyncStatus).
   */
  rentriSyncStatus?: RENTRISyncStatusValue
  /** Numero FIR ufficiale RENTRI (legame confermato). */
  rentriNumeroFir?: string | null
  /** Stato del formulario all'ente RENTRI (ultimo noto), es. 'Annullato'. */
  rentriStatoFormulario?: string | null
  /**
   * Numero FIR proposto in modalità ibrida, in attesa di conferma esplicita
   * dell'operatore: NON è ancora il legame ufficiale (v. rentriNumeroFir).
   */
  rentriNumeroFirProposto?: string | null
  /** Come è nato il legame con rentriNumeroFir. */
  rentriOrigineLegame?: 'TRASMESSO_DA_NOI' | 'ACQUISITO_DA_TERZI' | 'AGGANCIO_MANUALE' | null
  /** Ultimo messaggio di errore dell'ultima trasmissione fallita (tecnico — v. rentriMessaggioErrore per l'utente). */
  rentriLastSyncError?: string | null
  /**
   * Messaggio azionabile dell'ultimo fallimento, già tradotto dal backend
   * (R1 Task 5): mai un codice o un ProblemDetails grezzo. `null`/assente se
   * non c'è un fallimento da mostrare.
   */
  rentriMessaggioErrore?: string | null
  /**
   * FIR in viaggio P3: esito della firma di partenza su RENTRI proposta da «Emetti» o «Presa in carico».
   * Presente solo per un FIR legato a RENTRI. L'azione locale e' riuscita comunque: con `DA_COMPLETARE`,
   * `SCADUTA` o `RIFIUTATA` la risposta porta un avviso e la firma si completa da «Firma la partenza su RENTRI».
   */
  firmaRentri?: EsitoFirmaPartenzaDopoAzione
  /**
   * Azione proposta per l'ultimo fallimento: RIPROVA abilita il pulsante
   * «Riprova», VEDI_CERTIFICATO rimanda alla pagina del certificato, NESSUNA
   * nasconde qualunque azione manuale, VERIFICA_SU_RENTRI chiede di controllare
   * il portale e propone «Ritrasmetti» solo dopo conferma, RILEGGI_ESITO
   * propone «Rileggi esito» (stessa transazione, nessun nuovo formulario) (v.
   * backend rentri-error-presentation.ts).
   */
  rentriAzioneErrore?:
    | 'RIPROVA'
    | 'VEDI_CERTIFICATO'
    | 'NESSUNA'
    | 'VERIFICA_SU_RENTRI'
    | 'RILEGGI_ESITO'
    | null
  /**
   * Continuita' RENTRI (K10): periodo in cui il FIR e' nato come cartaceo vidimato (id e istante di apertura,
   * ISO 8601). `null`/assente fuori continuita'.
   */
  continuita?: { periodoId: string; dal: string } | null
  /**
   * Numero vidimato della scorta consumato da questo FIR (cartaceo vidimato, anche fuori continuita'), o `null`.
   * Distinto da `rentriNumeroFir`, che e' il legame con il formulario dell'ente.
   */
  numeroVidimatoConsumato?: string | null
  /** Numero di tentativi di trasmissione effettuati. */
  rentriSyncAttempts?: number
  /** Se true, il FIR è trasmissibile ora a RENTRI (stato + non già legato + nessun fallimento permanente). */
  canSyncToRENTRI?: boolean
  /** Fase 3: FIR importato da un altro programma, bloccato all'invio a RENTRI fino alla riconciliazione. */
  bloccatoInvio?: boolean
  /** Motivo del blocco (tooltip). */
  motivoBloccoInvio?: string | null
}

/** Stati reali di sincronizzazione RENTRI (v. backend RENTRISyncStatus). */
export type RENTRISyncStatusValue =
  | 'PENDING'
  | 'SYNCING'
  | 'SYNCED'
  | 'FAILED'
  | 'PERMANENTLY_FAILED'

export interface PaginatedFIRResponse {
  items: FIR[]
  total: number
  page: number
  limit: number
  totalPages: number
  /** Formulari che il server non ha potuto leggere (K12). Assente nelle risposte vecchie: va validato. */
  nonLeggibili?: number
}

/** Esito della firma di partenza su RENTRI dopo un'azione locale (v. backend `EsitoFirmaPartenzaDopoAzione`). */
export type EsitoFirmaPartenzaDopoAzione =
  | { stato: 'NON_APPLICABILE' }
  | { stato: 'NON_ANCORA_LEGATO'; avviso: string }
  | { stato: 'COMPLETATA'; statoFormulario: string }
  | { stato: 'IN_ATTESA'; sessioneId?: string; scadenza: string }
  | { stato: 'SCADUTA' | 'RIFIUTATA'; sessioneId?: string; avviso: string }
  | { stato: 'DA_COMPLETARE'; codice?: string; avviso: string }
