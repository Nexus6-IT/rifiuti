import { Injectable } from '@angular/core'
import { HttpClient, HttpResponse } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Un'operazione RENTRI disponibile ORA su un formulario (v. backend `AzioneTradotta`). */
export interface AzioneRentri {
  operazione: string
  verbo: string
}

export interface AzioniDisponibiliResult {
  stato: string
  versione: number | null
  azioni: AzioneRentri[]
}

/** Payload di `POST /rentri/fir/:id/accettazione` (v. backend `AccettaFirRentriDto`). */
export interface AccettaFirRentriPayload {
  tipoAccettazione: 'A' | 'P' | 'R'
  dataOraArrivo?: string
  quantitaAccettataKg?: number
  causaleRespingimento?: 'NC' | 'IR' | 'A'
  motivoRespingimento?: string
  attesaVerificaAnalitica?: boolean
  correlationId?: string
}

/** Esito della firma remota (unione discriminata, v. backend `EsitoCompletamentoFirma`). */
export type EsitoFirmaRemota =
  | { esito: 'COMPLETATA'; statoFormulario: string }
  | { esito: 'IN_ATTESA'; handle: string; sessioneId?: string; scadenzaAutorizzazione: string }
  | {
      esito: 'SCADUTA'
      handle: string
      sessioneId?: string
      rilevataDa: 'ente' | 'orologio-locale'
      dettaglioEnte?: string
    }
  | { esito: 'RIFIUTATA'; handle: string; sessioneId?: string; dettaglioEnte?: string }

/**
 * Sessione di firma in attesa di conferma sul dispositivo (FIR in viaggio, P1): mai token, digest o
 * handle, solo quanto serve al banner.
 */
export interface SessioneFirmaInAttesa {
  id: string
  tipoOperazione: string
  scadenza: string
  /** IN_ATTESA = da confermare; SCADUTA/RIFIUTATA = chiusa ma ancora visibile per riprovare o annullare. */
  stato: 'IN_ATTESA' | 'SCADUTA' | 'RIFIUTATA'
  /** Non si puo' riprendere (chiusa o limite passato): si chiede una nuova firma. */
  scaduta: boolean
  /** Chi deve confermare sul telefono (C1): la persona con la sua credenziale, oppure l'azienda. Mai il codice. */
  firmatario?: { origine: 'PERSONA' | 'AZIENDA'; nome: string | null }
}

/** Esito di `POST /rentri/fir/:id/firma-partenza` (FIR in viaggio, P3). */
export interface EsitoFirmaPartenza {
  /** L'operazione che l'ente ha proposto e che si e' firmata (produttore, trasportatore o entrambi). */
  operazione:
    | 'AcquisizioneFirmaProduttoreTrasportatore'
    | 'AcquisizioneFirmaProduttore'
    | 'AcquisizioneFirmaTrasportatore'
  firma: EsitoFirmaRemota
}

/** Le operazioni di `/azioni` che sono una firma di partenza. */
export const OPERAZIONI_FIRMA_PARTENZA: readonly string[] = [
  'AcquisizioneFirmaProduttoreTrasportatore',
  'AcquisizioneFirmaProduttore',
  'AcquisizioneFirmaTrasportatore',
]

/** Esito della firma proposta subito dopo l'annotazione: quelli del ciclo comune, piu' «da completare». */
export type EsitoFirmaAnnotazione =
  | EsitoFirmaRemota
  | { esito: 'DA_COMPLETARE'; codice?: string; avviso: string }

/** Esito di `POST /rentri/fir/:id/annotazione` (FIR in viaggio, P4). */
export interface EsitoAnnotazione {
  operazione: 'Annotazione'
  /** Stato riletto dall'ente dopo l'invio (`FirmaAnnotazione`); null se la rilettura non e' riuscita. */
  statoFormulario: string | null
  firma: EsitoFirmaAnnotazione
}

/** Limite del contratto RENTRI per il testo di un'annotazione (caratteri). */
export const ANNOTAZIONE_RENTRI_MAX = 10000

/** Esito della firma proposta subito dopo la sosta tecnica: quelli del ciclo comune, piu' «da completare». */
export type EsitoFirmaSostaTecnica = EsitoFirmaAnnotazione

/** Esito di `POST /rentri/fir/:id/sosta-tecnica` (FIR in viaggio, P5). */
export interface EsitoSostaTecnica {
  operazione: 'SostaTecnica'
  /** Stato riletto dall'ente dopo l'invio (`FirmaSostaTecnica`); null se la rilettura non e' riuscita. */
  statoFormulario: string | null
  firma: EsitoFirmaSostaTecnica
}

/**
 * `details.conferma` di un 409 `*_REINVIO_DA_CONFERMARE`: il tentativo senza esito e cio' che l'ente mostrava.
 * Si rimanda com'e' nel campo `reinvioConfermato`.
 */
export interface ConfermaReinvio {
  tentativo: string
  pressoEnte: string
}

/** Corpo di `POST /rentri/fir/:id/sosta-tecnica`: istanti ISO 8601 in UTC (`Z`). */
export interface DatiSostaTecnica {
  luogoStazionamento: string
  dataOraSospensione: string
  dataOraRipresa: string
  reinvioConfermato?: ConfermaReinvio
}

/** Limite del contratto RENTRI per il luogo di stazionamento (caratteri). */
export const LUOGO_SOSTA_RENTRI_MAX = 1000

/** Esito di `POST /rentri/fir/:id/sosta-tecnica/verifica`: stessa forma della verifica del trasbordo totale. */
export interface EsitoVerificaSostaTecnica {
  operazione: 'SostaTecnica'
  /** Oltre a questi, un valore `ALTRO…` dice che l'ente mostra solo soste diverse da quella inviata. */
  esito: 'PRESENTE' | 'ASSENTE' | 'ALTRA_SOSTA' | 'NIENTE_DA_VERIFICARE'
  /** Solo con `ASSENTE`: `false` se l'ente ha rifiutato l'invio e si puo' ripetere senza conferma. */
  richiedeConferma?: boolean
}

/** Corpo di `POST /rentri/fir/:id/trasbordo-totale` (FIR in viaggio, P6): inizio in UTC (`Z`). */
export interface DatiTrasbordoTotale {
  /** Il NUOVO trasportatore, dall'anagrafica dell'azienda. */
  trasportatoreId: string
  conducenteNome: string
  conducenteCognome: string
  targaAutomezzo?: string
  targaRimorchio?: string
  percorso?: string
  dataOraInizioTrasporto: string
  presaInCaricoRimorchioPrecedente?: boolean
  reinvioConfermato?: ConfermaReinvio
}

/**
 * Esito di `POST /rentri/fir/:id/trasbordo-totale`. La firma NON e' di chi invia ma del nuovo trasportatore:
 * da qui non parte nessuna richiesta di firma.
 */
export interface EsitoTrasbordoTotale {
  operazione: 'TrasbordoTotale'
  /** Stato riletto dall'ente dopo l'invio (`FirmaTrasbordoTotale`); null se la rilettura non e' riuscita. */
  statoFormulario: string | null
  /** `false` se l'ente ha accettato ma la nuova tratta del FIR non si e' potuta salvare qui. */
  trattaLocaleCreata: boolean
  firma: { esito: 'DA_FIRMARE_DAL_NUOVO_TRASPORTATORE'; avviso: string }
}

/** Esito di `POST /rentri/fir/:id/trasbordo-totale/verifica` («Verifica con l'ente»). */
export interface EsitoVerificaTrasbordoTotale {
  operazione: 'TrasbordoTotale'
  /** `PRESENTE`: l'ente ha il trasbordo; `ASSENTE`: non risulta e l'invio e' chiuso; altrimenti nulla da verificare. */
  esito: 'PRESENTE' | 'ASSENTE' | 'ALTRO_TRASBORDO' | 'NIENTE_DA_VERIFICARE'
  /** Solo con `PRESENTE`: `false` se la tratta locale non si e' potuta salvare. */
  trattaLocaleCreata?: boolean
  /** Solo con `ASSENTE`: `false` se l'ente ha rifiutato l'invio e si puo' ripetere senza conferma. */
  richiedeConferma?: boolean
}

/** Corpo di `POST /rentri/fir/:id/destinatario-successivo` (FIR in viaggio, P8): il nuovo destinatario dal registro. */
export interface DatiNuovoDestinatario {
  destinatarioId: string
  /** Sede del destinatario, se diversa da quella predefinita del registro. */
  sedeId?: string
  reinvioConfermato?: ConfermaReinvio
}

/** Esito di `POST /rentri/fir/:id/destinatario-successivo`: la firma si chiede a parte (banner o pulsante). */
export interface EsitoNuovoDestinatario {
  operazione: 'NuovoDestinatario'
  /** Stato riletto dall'ente dopo l'invio (`FirmaDestinatarioSuccessivo`); null se la rilettura non e' riuscita. */
  statoFormulario: string | null
  /** `false` se l'ente ha accettato ma la copia locale del destinatario non si e' potuta salvare qui. */
  destinatarioLocaleCreato: boolean
  destinatario: { denominazione: string; codiceFiscale: string }
}

/** Esito di `POST /rentri/fir/:id/destinatario-successivo/verifica` («Verifica con l'ente»). */
export interface EsitoVerificaNuovoDestinatario {
  operazione: 'NuovoDestinatario'
  /** `PRESENTE`: l'ente ha il destinatario; `ASSENTE`: non risulta e l'invio e' chiuso; altrimenti nulla da verificare. */
  esito: 'PRESENTE' | 'ASSENTE' | 'ALTRO_DESTINATARIO' | 'NIENTE_DA_VERIFICARE'
  /** Solo con `PRESENTE`: `false` se la copia locale non si e' potuta salvare. */
  destinatarioLocaleCreato?: boolean
  /** Solo con `ASSENTE`: `false` se l'ente ha rifiutato l'invio e si puo' ripetere senza conferma. */
  richiedeConferma?: boolean
}

/** Un destinatario successivo del FIR (il destinatario di partenza non e' qui). */
export interface DestinatarioSuccessivoFir {
  ordine: number
  denominazione: string
  codiceFiscale: string | null
  numIscrSito: string | null
  indirizzo: string | null
  /** Tolto dall'ente prima della firma: resta come traccia. */
  annullato: boolean
  creatoIl: string
}

/** Messaggio di validazione dell'ente su un xFIR (forma del contratto). */
export interface MessaggioValidazioneXfir {
  campo?: string
  tipo?: string
  codice_messaggio?: string
}

/** Una versione dell'xFIR archiviata (FIR in viaggio, P9): mai il contenuto, quello si scarica a parte. */
export interface XfirVersione {
  id: string
  numeroFir: string
  sha256: string
  dimensione: number
  nomeFile: string | null
  /** Stato del formulario presso l'ente all'ultimo download di questa versione. */
  statoFormulario: string | null
  scaricatoIl: string
  origine: 'AUTOMATICO' | 'MANUALE'
  /** `null` se l'ente non l'ha ancora validata. */
  validazione: {
    valido: boolean
    messaggi: MessaggioValidazioneXfir[]
    validatoIl: string | null
  } | null
}

/** Esito di `POST /rentri/fir/:id/xfir/valida`. */
export interface EsitoValidazioneXfir {
  valido: boolean
  messaggi: MessaggioValidazioneXfir[]
  /** L'xFIR non era in archivio ed e' stato scaricato prima di validarlo. */
  scaricatoOra: boolean
  xfir: XfirVersione
}

/** Ruolo in cui l'azienda compare rispetto alla copia digitale (FIR in viaggio, P10). */
export type RuoloCopiaFir = 'DESTINATARIO' | 'PRODUTTORE' | 'TRASPORTATORE' | 'INTERMEDIARIO'

/** Una copia digitale del FIR presso l'ente, per ruolo (mai gli identificativi interni dell'ente). */
export interface CopiaFir {
  id: string
  numeroFir: string
  ruolo: RuoloCopiaFir
  /** `CARICATA` (restituita da noi), `DA_CONFERMARE` o `CONFERMATA` (presa visione). */
  stato: 'CARICATA' | 'DA_CONFERMARE' | 'CONFERMATA'
  caricataIl: string | null
  confermataIl: string | null
  rilevataIl: string
}

/** Le copie di un FIR e che cosa puo' farne l'azienda (`GET /rentri/fir/:id/copie`). */
export interface CopieFir {
  copie: CopiaFir[]
  /** Il destinatario puo' restituire la copia (FIR chiuso, copia non ancora restituita). */
  puoRestituire: boolean
  /** I ruoli in cui la copia attende la conferma dell'azienda. */
  ruoliDaConfermare: RuoloCopiaFir[]
}

/**
 * Corpo di `POST /rentri/fir/:id/trasbordo-parziale` (FIR in viaggio, P7). Il soggetto che invia e' sempre l'azienda
 * selezionata. I dati di trasporto e di colli del FIGLIO sono facoltativi: con tutti nasce pronto per la firma.
 */
export interface DatiTrasbordoParziale {
  /** Il trasportatore che prende in carico la parte trasbordata, dall'anagrafica dell'azienda. */
  trasportatoreId: string
  /** Quantita' che passa al figlio, nell'unita' del FIR d'origine (al massimo 2 decimali). */
  quantitaTrasbordata: number
  causale: string
  rinfusa?: boolean
  numeroColli?: number
  verificatoInPartenza?: boolean
  targaAutomezzo?: string
  conducenteNome?: string
  conducenteCognome?: string
  targaRimorchio?: string
  percorso?: string
  reinvioConfermato?: ConfermaReinvio
}

/** Esito di `POST /rentri/fir/:id/trasbordo-parziale` e della ripresa («Riprova») del figlio. */
export interface EsitoTrasbordoParziale {
  operazione: 'TrasbordoParziale'
  /** Il formulario figlio nato dal trasbordo, con il numero che l'ente gli ha dato. */
  figlio: { firId: string; numeroFir: string }
  /** Stato dell'ORIGINE riletto dall'ente (`FirmaTrasbordoParziale`); null se la rilettura non e' riuscita. */
  statoFormulario: string | null
  /** La firma e' del trasportatore che dichiara il trasbordo: parte da qui, o resta `DA_COMPLETARE`. */
  firma: EsitoFirmaRemota | { esito: 'DA_COMPLETARE'; codice?: string; avviso: string }
}

/** Legami di un FIR con i trasbordi parziali (`GET /rentri/fir/:id/trasbordi-parziali`). */
export interface LegamiTrasbordoParziale {
  /** Se il FIR e' il figlio di un trasbordo parziale: il FIR d'origine e la causale. */
  origine: { firId: string; numeroFir: string; causale: string } | null
  /** Se il FIR e' un'origine: i suoi figli, con il segno di quelli ancora non dichiarati all'ente. */
  figli: {
    firId: string
    numeroProgressivo: string | null
    numeroFir: string | null
    quantita: number
    unitaMisura: string
    causale: string
    dichiarato: boolean | null
  }[]
}

/** Esito di `POST /rentri/fir/:id/reset` e `/rollback-firma`. */
export interface EsitoRollbackOReset {
  operazione: 'RollbackFirma' | 'Reset'
  statoFormulario: string
  sessioneAnnullataId?: string
}

/** Payload di `POST /rentri/fir/:id/quantita` (v. backend `InviaQuantitaFirRentriDto`). */
export interface InviaQuantitaFirRentriPayload {
  quantita: number
  unitaMisura: string
  numeroColli?: number
  rinfusa?: boolean
  verificatoInPartenza?: boolean
  correlationId?: string
}

/** Payload di `POST /rentri/fir/:id/trasporto` (v. backend `InviaTrasportoFirRentriDto`). */
export interface InviaTrasportoFirRentriPayload {
  conducenteNome: string
  conducenteCognome: string
  targaAutomezzo?: string
  targaRimorchio?: string
  percorso?: string
  /** ISO 8601; se assente vale la data indicata sul FIR. */
  dataOraInizioTrasporto?: string
  annotazioni?: string
  correlationId?: string
}

/** Esito di `quantita` e `trasporto`: operazione usata e stato riletto dall'ente (null se la rilettura e' fallita). */
export interface EsitoInviaDatiViaggio {
  operazione: string
  statoFormulario: string | null
  /** false: l'ente ha accettato ma il dichiarato a RENTRI non e' stato salvato qui. */
  copiaLocaleAggiornata?: boolean
}

/** Una riga dello storico delle operazioni inviate all'ente (v. backend `EventoFirRentri`). */
export interface EventoFirRentri {
  id: string
  operazione: string
  esito: 'INVIATA' | 'ACCETTATA' | 'RIFIUTATA' | 'INCERTA'
  /** Corpo di dominio inviato all'ente (per l'annotazione: testo e CF del soggetto). */
  payload?: unknown
  dettaglioEnte: string | null
  statoFormularioDopo: string | null
  utenteId: string | null
  createdAt: string
}

/** Conducente e rimorchio dell'ultimo trasporto con una targa (precompila il form). */
export interface UltimoTrasportoAutomezzo {
  conducenteNome: string
  conducenteCognome: string
  targaRimorchio: string | null
}

export interface EsitoAccettaFirRentri {
  tipoAccettazione: 'A' | 'P' | 'R'
  esitoFirma: EsitoFirmaRemota
}

/** Payload di `POST /rentri/fir/:id/annullamento` (v. backend `AnnullaFirRentriDto`). */
export interface AnnullaFirRentriPayload {
  motivo: string
  correlationId?: string
}

export interface EsitoAnnullaFirRentri {
  esitoFirma: EsitoFirmaRemota
  noteInviate: boolean
}

/**
 * Payload di `POST /rentri/fir/:id/allegati` (v. backend
 * `CaricaAllegatoFirRentriDto`). NON porta `identificativoSoggetto`: il
 * backend lo risolve dal codice fiscale del tenant (v.
 * `GestisciAllegatiFIRUseCase`), non un valore che il frontend deve conoscere.
 */
export interface CaricaAllegatoFirRentriPayload {
  nomeFile: string
  contentType: string
  contenutoBase64: string
  correlationId?: string
}

/** Riga locale di un allegato (v. backend `AllegatoFIR`). */
export interface AllegatoFirRentri {
  id: string
  rentriAllegatoId: number
  filename: string
  mimeType: string
  sizeBytes: number
  caricatoDa: string
  caricatoAlle: string
}

/** `details.conferma` del 409 `COPIA_SEDE_DA_CONFERMARE`, rimandato com'è. */
export interface ConfermaSedeCopia {
  nonVerificate: string[]
  principale: string
}

/** Le risposte gia' date alle domande di «Restituisci la copia»: si rimandano tutte insieme. */
export interface ConfermeCopia {
  sedeConfermata?: ConfermaSedeCopia
  /** `details.conferma.tentativo` del 409 `COPIA_INVIO_PRECEDENTE_DA_CONFERMARE`. */
  tentativoConfermato?: string
}

/**
 * Client del ciclo di vita del formulario digitale RENTRI (R3): azioni
 * disponibili e accettazione/respingimento del carico. Backend:
 * `rentri-fir-lifecycle.controller.ts`.
 */
@Injectable({ providedIn: 'root' })
export class RentriFirLifecycleService {
  private readonly API_URL = `${environment.apiUrl}/rentri/fir`

  constructor(private http: HttpClient) {}

  azioniDisponibili(firId: string): Observable<AzioniDisponibiliResult> {
    return this.http.get<AzioniDisponibiliResult>(`${this.API_URL}/${firId}/azioni`)
  }

  accettaORespingi(
    firId: string,
    payload: AccettaFirRentriPayload
  ): Observable<EsitoAccettaFirRentri> {
    return this.http.post<EsitoAccettaFirRentri>(`${this.API_URL}/${firId}/accettazione`, payload)
  }

  annullaFIR(firId: string, payload: AnnullaFirRentriPayload): Observable<EsitoAnnullaFirRentri> {
    return this.http.post<EsitoAnnullaFirRentri>(`${this.API_URL}/${firId}/annullamento`, payload)
  }

  /** Indica o correggi la quantita' (FIR in viaggio, P2): la copia locale segue l'ente solo a esito positivo. */
  inviaQuantita(
    firId: string,
    payload: InviaQuantitaFirRentriPayload
  ): Observable<EsitoInviaDatiViaggio> {
    return this.http.post<EsitoInviaDatiViaggio>(`${this.API_URL}/${firId}/quantita`, payload)
  }

  /** Indica o correggi i dati del trasporto terrestre (FIR in viaggio, P2). */
  inviaTrasporto(
    firId: string,
    payload: InviaTrasportoFirRentriPayload
  ): Observable<EsitoInviaDatiViaggio> {
    return this.http.post<EsitoInviaDatiViaggio>(`${this.API_URL}/${firId}/trasporto`, payload)
  }

  /** Storico delle operazioni inviate all'ente, dal piu' recente (sola lettura). */
  eventi(firId: string): Observable<{ eventi: EventoFirRentri[] }> {
    return this.http.get<{ eventi: EventoFirRentri[] }>(`${this.API_URL}/${firId}/eventi`)
  }

  /** Conducente e rimorchio dell'ultimo trasporto fatto con quella targa (null se non c'e'). */
  ultimoTrasporto(targa: string): Observable<{ trasporto: UltimoTrasportoAutomezzo | null }> {
    return this.http.get<{ trasporto: UltimoTrasportoAutomezzo | null }>(
      `${this.API_URL}/ultimo-trasporto`,
      { params: { targa } }
    )
  }

  /**
   * «Firma la partenza su RENTRI»: l'operazione la sceglie l'ente (`/azioni`), la richiesta di firma e' una sola
   * (una sessione aperta viene ripresa). Con `nuovaSessione` (solo dopo scadenza o rifiuto) se ne chiede una nuova.
   */
  firmaPartenza(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaPartenza> {
    return this.http.post<EsitoFirmaPartenza>(`${this.API_URL}/${firId}/firma-partenza`, payload)
  }

  /**
   * «Aggiungi un'annotazione» (FIR in viaggio, P4): il testo si firma subito con la firma remota. Il codice
   * fiscale del soggetto e' sempre quello dell'azienda selezionata (lo mette il backend).
   */
  aggiungiAnnotazione(
    firId: string,
    testo: string,
    reinvioConfermato?: ConfermaReinvio
  ): Observable<EsitoAnnotazione> {
    return this.http.post<EsitoAnnotazione>(`${this.API_URL}/${firId}/annotazione`, {
      testo,
      reinvioConfermato,
    })
  }

  /** «Firma l'annotazione»: ripresa della firma di un'annotazione gia' registrata presso l'ente. */
  firmaAnnotazione(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(`${this.API_URL}/${firId}/firma-annotazione`, payload)
  }

  /**
   * «Dichiara una sosta tecnica» (FIR in viaggio, P5): luogo e istanti in UTC, firmati subito con la firma
   * remota del trasportatore. Il soggetto e' sempre l'azienda selezionata (lo mette il backend).
   */
  dichiaraSostaTecnica(firId: string, dati: DatiSostaTecnica): Observable<EsitoSostaTecnica> {
    return this.http.post<EsitoSostaTecnica>(`${this.API_URL}/${firId}/sosta-tecnica`, dati)
  }

  /** «Verifica con l'ente»: chiude un invio di sosta rimasto senza esito. Nessun nuovo invio, nessuna firma. */
  verificaSostaTecnica(
    firId: string,
    payload: { correlationId?: string } = {}
  ): Observable<EsitoVerificaSostaTecnica> {
    return this.http.post<EsitoVerificaSostaTecnica>(
      `${this.API_URL}/${firId}/sosta-tecnica/verifica`,
      payload
    )
  }

  /** «Firma la sosta tecnica»: ripresa della firma di una sosta gia' registrata presso l'ente. */
  firmaSostaTecnica(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(`${this.API_URL}/${firId}/firma-sosta-tecnica`, payload)
  }

  /**
   * «Trasbordo totale» (FIR in viaggio, P6): passa il rifiuto a un nuovo trasportatore dell'anagrafica con i
   * suoi dati di trasporto. Il soggetto che invia e' sempre l'azienda selezionata (lo mette il backend).
   */
  dichiaraTrasbordoTotale(
    firId: string,
    dati: DatiTrasbordoTotale
  ): Observable<EsitoTrasbordoTotale> {
    return this.http.post<EsitoTrasbordoTotale>(`${this.API_URL}/${firId}/trasbordo-totale`, dati)
  }

  /**
   * «Verifica con l'ente»: chiude un invio di trasbordo totale rimasto senza esito. Solo lettura presso l'ente e
   * tratta locale se il trasbordo c'e': nessun nuovo invio, nessuna firma.
   */
  verificaTrasbordoTotale(
    firId: string,
    payload: { correlationId?: string } = {}
  ): Observable<EsitoVerificaTrasbordoTotale> {
    return this.http.post<EsitoVerificaTrasbordoTotale>(
      `${this.API_URL}/${firId}/trasbordo-totale/verifica`,
      payload
    )
  }

  /** «Firma il trasbordo totale»: solo il NUOVO trasportatore (lo verifica il backend prima della richiesta). */
  firmaTrasbordoTotale(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(
      `${this.API_URL}/${firId}/firma-trasbordo-totale`,
      payload
    )
  }

  /**
   * «Trasbordo parziale» (FIR in viaggio, P7): crea il formulario figlio (con un numero vidimato dalla scorta), lo
   * trasmette e solo poi lo dichiara sull'origine; poi chiede la firma del trasportatore.
   */
  dichiaraTrasbordoParziale(
    firId: string,
    dati: DatiTrasbordoParziale
  ): Observable<EsitoTrasbordoParziale> {
    return this.http.post<EsitoTrasbordoParziale>(
      `${this.API_URL}/${firId}/trasbordo-parziale`,
      dati
    )
  }

  /** «Riprova» su un figlio rimasto a meta': porta avanti LO STESSO figlio, mai un secondo. */
  riprendiTrasbordoParziale(
    firId: string,
    figlioId: string,
    payload: { correlationId?: string; reinvioConfermato?: ConfermaReinvio } = {}
  ): Observable<EsitoTrasbordoParziale> {
    return this.http.post<EsitoTrasbordoParziale>(
      `${this.API_URL}/${firId}/trasbordo-parziale/${figlioId}/riprendi`,
      payload
    )
  }

  /** «Firma il trasbordo parziale»: del trasportatore che lo ha dichiarato (lo verifica il backend). */
  firmaTrasbordoParziale(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(
      `${this.API_URL}/${firId}/firma-trasbordo-parziale`,
      payload
    )
  }

  /**
   * «Nuovo destinatario» (FIR in viaggio, P8): dopo un respingimento il produttore o il trasportatore che ha in
   * carico il rifiuto indica un nuovo destinatario dal registro. Il soggetto che invia e' sempre l'azienda
   * selezionata (lo mette il backend).
   */
  indicaNuovoDestinatario(
    firId: string,
    dati: DatiNuovoDestinatario
  ): Observable<EsitoNuovoDestinatario> {
    return this.http.post<EsitoNuovoDestinatario>(
      `${this.API_URL}/${firId}/destinatario-successivo`,
      dati
    )
  }

  /** «Verifica con l'ente»: chiude un invio di nuovo destinatario rimasto senza esito. Nessun nuovo invio, nessuna firma. */
  verificaNuovoDestinatario(
    firId: string,
    payload: { correlationId?: string } = {}
  ): Observable<EsitoVerificaNuovoDestinatario> {
    return this.http.post<EsitoVerificaNuovoDestinatario>(
      `${this.API_URL}/${firId}/destinatario-successivo/verifica`,
      payload
    )
  }

  /** «Firma il nuovo destinatario»: lo decide l'ente con `/azioni` (lo verifica il backend prima della richiesta). */
  firmaNuovoDestinatario(
    firId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(
      `${this.API_URL}/${firId}/firma-destinatario-successivo`,
      payload
    )
  }

  /** Destinatari successivi del FIR (il destinatario di partenza resta quello del FIR): sola lettura. */
  destinatariSuccessivi(firId: string): Observable<{ destinatari: DestinatarioSuccessivoFir[] }> {
    return this.http.get<{ destinatari: DestinatarioSuccessivoFir[] }>(
      `${this.API_URL}/${firId}/destinatari-successivi`
    )
  }

  /** Origine e figli di trasbordo parziale del FIR: sola lettura, nessuna chiamata all'ente. */
  legamiTrasbordoParziale(firId: string): Observable<LegamiTrasbordoParziale> {
    return this.http.get<LegamiTrasbordoParziale>(`${this.API_URL}/${firId}/trasbordi-parziali`)
  }

  /** Sessione di firma in attesa (banner): sola lettura, nessuna chiamata all'ente. */
  firmaInAttesa(firId: string): Observable<{ sessione: SessioneFirmaInAttesa | null }> {
    return this.http.get<{ sessione: SessioneFirmaInAttesa | null }>(
      `${this.API_URL}/${firId}/firme/in-attesa`
    )
  }

  /**
   * «Ho confermato, controlla»: riprende il polling della stessa richiesta di firma. Con
   * `nuovaSessione` (solo dopo scadenza o rifiuto) chiede esplicitamente una nuova richiesta.
   */
  riprendiFirma(
    firId: string,
    sessioneId: string,
    payload: { nuovaSessione?: boolean } = {}
  ): Observable<EsitoFirmaRemota> {
    return this.http.post<EsitoFirmaRemota>(
      `${this.API_URL}/${firId}/firme/${sessioneId}/riprendi`,
      payload
    )
  }

  /** «Annulla la richiesta»: cancella i dati non ancora firmati e chiude la sessione in attesa. */
  resetStato(firId: string): Observable<EsitoRollbackOReset> {
    return this.http.post<EsitoRollbackOReset>(`${this.API_URL}/${firId}/reset`, {})
  }

  /** Annulla l'ultima firma apposta (solo se l'ente lo consente: `/azioni`). */
  rollbackFirma(firId: string): Observable<EsitoRollbackOReset> {
    return this.http.post<EsitoRollbackOReset>(`${this.API_URL}/${firId}/rollback-firma`, {})
  }

  /** Elenco locale (mai una chiamata a RENTRI, v. backend). */
  elencaAllegati(firId: string): Observable<AllegatoFirRentri[]> {
    return this.http.get<AllegatoFirRentri[]>(`${this.API_URL}/${firId}/allegati`)
  }

  caricaAllegato(
    firId: string,
    payload: CaricaAllegatoFirRentriPayload
  ): Observable<AllegatoFirRentri> {
    return this.http.post<AllegatoFirRentri>(`${this.API_URL}/${firId}/allegati`, payload)
  }

  eliminaAllegato(firId: string, allegatoId: string): Observable<{ eliminato: true }> {
    return this.http.delete<{ eliminato: true }>(`${this.API_URL}/${firId}/allegati/${allegatoId}`)
  }

  /**
   * Scarica il PDF del formulario (R3 Task 7): il backend fa da TRAMITE
   * (scarica da RENTRI e trasmette lo stream), mai un redirect al portale —
   * per questo la risposta è `blob`, non un URL da aprire in una nuova
   * scheda. `observe: 'response'` per leggere `Content-Disposition` (nome
   * file suggerito dall'ente) invece di indovinarlo lato client.
   */
  scaricaPdf(firId: string): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.API_URL}/${firId}/pdf`, {
      responseType: 'blob',
      observe: 'response',
    })
  }

  /**
   * Scarica l'xFIR dall'ente (il backend lo archivia e fa da tramite: nessun redirect al portale RENTRI). Risposta
   * come `Blob` + intestazioni, per il nome del file.
   */
  scaricaXfir(firId: string): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.API_URL}/${firId}/xfir`, {
      responseType: 'blob',
      observe: 'response',
    })
  }

  /** Versioni dell'xFIR archiviate (dalla piu' recente): sola lettura locale, nessuna chiamata all'ente. */
  xfirVersioni(firId: string): Observable<XfirVersione[]> {
    return this.http.get<XfirVersione[]>(`${this.API_URL}/${firId}/xfir/versioni`)
  }

  /**
   * Scarica una versione dell'xFIR dall'ARCHIVIO LOCALE (nessuna chiamata all'ente: funziona anche con l'ente giu'
   * e per il VIEWER). Senza `xfirId`, l'ultima.
   */
  scaricaXfirArchiviato(firId: string, xfirId?: string): Observable<HttpResponse<Blob>> {
    return this.http.get(`${this.API_URL}/${firId}/xfir/versioni/${xfirId ?? 'ultima'}/contenuto`, {
      responseType: 'blob',
      observe: 'response',
    })
  }

  /** Fa validare all'ente l'ultimo xFIR archiviato (lo scarica prima se manca). */
  validaXfir(firId: string): Observable<EsitoValidazioneXfir> {
    return this.http.post<EsitoValidazioneXfir>(`${this.API_URL}/${firId}/xfir/valida`, {})
  }

  /** Le copie digitali del FIR e le azioni possibili (solo dati locali). */
  copieFir(firId: string): Observable<CopieFir> {
    return this.http.get<CopieFir>(`${this.API_URL}/${firId}/copie`)
  }

  /** Rilegge dall'ente le copie rese disponibili all'azienda per il FIR. */
  aggiornaCopie(firId: string): Observable<CopieFir> {
    return this.http.post<CopieFir>(`${this.API_URL}/${firId}/copie/aggiorna`, {})
  }

  /** «Restituisci la copia»: il destinatario carica l'ultimo xFIR presso l'ente. */
  restituisciCopia(
    firId: string,
    note?: string,
    conferme?: ConfermeCopia
  ): Observable<{ copia: CopiaFir; giaPresente: boolean }> {
    return this.http.post<{ copia: CopiaFir; giaPresente: boolean }>(
      `${this.API_URL}/${firId}/copia-digitale`,
      {
        ...(note ? { note } : {}),
        ...conferme,
      }
    )
  }

  /** «Conferma la copia ricevuta»: la presa visione per UN ruolo. */
  confermaCopia(
    firId: string,
    ruolo: Exclude<RuoloCopiaFir, 'DESTINATARIO'>
  ): Observable<{ copia: CopiaFir; giaConfermata: boolean }> {
    return this.http.post<{ copia: CopiaFir; giaConfermata: boolean }>(
      `${this.API_URL}/${firId}/copia-digitale/conferma`,
      { ruolo }
    )
  }
}
