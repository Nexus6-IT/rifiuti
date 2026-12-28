import { Injectable } from '@angular/core'
import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http'
import { Observable, of } from 'rxjs'
import { catchError, map } from 'rxjs/operators'
import { FIR, PaginatedFIRResponse, FIRStato } from '../../shared/models/fir.model'
import { environment } from '../../../environments/environment'

/** Esattamente uno: il peso verificato a mano oppure l'accesso di pesa da cui prenderlo. */
export type DatiConsegnaFIR = { pesoEffettivo: number } | { accessoId: string }

/** Parte di un FIR collegabile alla anagrafica (G9). */
export type RuoloParteFir = 'PRODUTTORE' | 'TRASPORTATORE' | 'DESTINATARIO'

/** Riga di anagrafica con gli stessi identificativi fiscali della parte nel FIR. */
export interface CandidatoParteFir {
  id: string
  ragioneSociale: string
  partitaIva: string | null
  codiceFiscale: string | null
}

export type TipoTratta = 'TERRESTRE' | 'FERROVIARIA' | 'MARITTIMA'

/** Provenienza del rifiuto — richiesta dal contratto RENTRI (Campo 1 FIR). */
export type ProvenienzaRifiuto = 'URBANO' | 'SPECIALE'

export interface TrasportatoreAggiuntivoDto {
  trasportatoreId: string
  tipoTratta: TipoTratta
  ordine: number
}

export interface CreateFIRDto {
  produttoreId: string
  trasportatoreId: string
  destinatarioId: string
  /** Sede del produttore: solo se l'utente l'ha cambiata (altrimenti vale la predefinita del ruolo o quella del FIR). */
  produttoreSedeId?: string
  /** Sede del destinatario: solo se l'utente l'ha cambiata. */
  destinatarioSedeId?: string
  /** Provenienza del rifiuto (Urbano/Speciale) — obbligatoria per la trasmissione RENTRI. */
  provenienza?: ProvenienzaRifiuto
  /** Modalità di trasporto della tratta principale — obbligatoria per la trasmissione RENTRI. */
  tipoTrattaPrincipale?: TipoTratta
  trasportatoriAggiuntivi?: TrasportatoreAggiuntivoDto[]
  rifiuto: {
    cerCode: string
    quantita: number
    unitaMisura: string
    /** Campo 2 FIR: stato fisico del rifiuto (DM 59/2023). */
    statoFisico?: string
    /** Campo 2 FIR: caratteristiche HP (Reg. UE 1357/2014), comma-separated. */
    caratteristichePericolo?: string
    /** Campo 2 FIR: numero di colli. */
    numeroColli?: number
    /** Campo 3 FIR: codice operazione R/D specifico (es. "R13", "D1"). */
    codiceOperazione?: string
    /** Rifiuto alla rinfusa (non partizionato in colli): i colli non si inviano a RENTRI. */
    rinfusa?: boolean
    /** Quantita' verificata in partenza (contratto RENTRI). */
    verificatoInPartenza?: boolean
  }
  /**
   * Dati del trasporto terrestre noti alla creazione (FIR in viaggio, P2). Con conducente (nome e cognome)
   * e almeno una targa il formulario nasce su RENTRI col trasporto di partenza. In modifica, se presente
   * (anche con campi vuoti) sostituisce i dati di trasporto.
   */
  datiTrasporto?: DatiTrasportoDto
  /** Campo 17 FIR (DM 59/2023): annotazioni libere. */
  annotazioni?: string
}

export interface DatiTrasportoDto {
  targaAutomezzo?: string
  conducenteNome?: string
  conducenteCognome?: string
  targaRimorchio?: string
  percorso?: string
}

/**
 * Corpo di `PUT /fir/:id`: tutti i campi della creazione più la `versione` letta
 * (controllo ottimistico). Qui `rifiuto.unitaMisura` è obbligatoria: il backend non
 * applica il predefinito della creazione, per non cambiare l'unità senza che l'utente lo sappia.
 */
export interface ModificaFIRDto extends Omit<CreateFIRDto, 'rifiuto'> {
  rifiuto: CreateFIRDto['rifiuto'] & { unitaMisura: string }
  versione: number
}

@Injectable({
  providedIn: 'root',
})
export class FirService {
  private readonly API_URL = `${environment.apiUrl}/fir`

  constructor(private http: HttpClient) {}

  /**
   * Ottiene lista paginata di FIR
   */
  getFIRList(
    page = 1,
    limit = 10,
    stato?: FIRStato,
    numero?: string
  ): Observable<PaginatedFIRResponse> {
    let params = new HttpParams().set('page', page.toString()).set('limit', limit.toString())

    if (stato) {
      params = params.set('stato', stato)
    }
    if (numero) {
      params = params.set('numero', numero)
    }

    return this.http.get<PaginatedFIRResponse>(this.API_URL, { params })
  }

  /**
   * Ottiene un FIR per ID
   */
  getFIRById(id: string): Observable<FIR> {
    return this.http.get<FIR>(`${this.API_URL}/${id}`)
  }

  /**
   * Crea nuovo FIR (stato BOZZA)
   */
  createFIR(dto: CreateFIRDto): Observable<FIR> {
    return this.http.post<FIR>(this.API_URL, dto)
  }

  /**
   * Modifica una bozza (PUT). 409 `FIR_MODIFICATO_NEL_FRATTEMPO` se la versione è superata,
   * 409 `FIR_NON_MODIFICABILE` se nel frattempo non è più una bozza modificabile.
   */
  modificaFIR(id: string, dto: ModificaFIRDto): Observable<FIR> {
    return this.http.put<FIR>(`${this.API_URL}/${id}`, dto)
  }

  /**
   * Emette un FIR: BOZZA → EMESSO (assegna il numero progressivo).
   * La firma del produttore NON è costruita dal frontend: il backend la
   * produce invocando il sottosistema crittografico e la persiste (task 4,
   * pipeline P3). Il frontend chiede solo di firmare, non firma da sé.
   */
  emettiFIR(id: string, opzioni: { firmaRentri?: boolean } = {}): Observable<FIR> {
    // `firmaRentri`: se il FIR e' legato a RENTRI, dopo l'emissione il backend propone la firma di
    // partenza (un suo fallimento non annulla l'emissione: v. `FIR.firmaRentri`).
    return this.http.post<FIR>(`${this.API_URL}/${id}/emetti`, opzioni)
  }

  /**
   * Presa in carico (trasportatore): EMESSO → IN_TRANSITO.
   * La firma del trasportatore è prodotta dal backend (vedi emettiFIR).
   */
  presaInCarico(id: string): Observable<FIR> {
    return this.http.post<FIR>(`${this.API_URL}/${id}/presa-in-carico`, {})
  }

  /**
   * Conferma consegna (destinatario): IN_TRANSITO → CONSEGNATO.
   * Richiede il peso effettivo rilevato a destinazione, nell'unità di misura del FIR, oppure
   * (feature `pese`) l'accesso di pesa da cui il backend prende il netto: esattamente uno dei due.
   * La firma del destinatario è prodotta dal backend (vedi emettiFIR).
   */
  confermaConsegna(id: string, dati: DatiConsegnaFIR): Observable<FIR> {
    return this.http.post<FIR>(`${this.API_URL}/${id}/conferma-consegna`, dati)
  }

  /**
   * Annulla un FIR: qualsiasi stato tranne CONSEGNATO → ANNULLATO.
   */
  annullaFIR(id: string, motivo: string): Observable<FIR> {
    return this.http.post<FIR>(`${this.API_URL}/${id}/annulla`, { motivo })
  }

  /**
   * Anagrafiche del ruolo con la stessa partita IVA o lo stesso codice fiscale della parte nel FIR.
   * Il backend risponde 409 se la parte e' gia' collegata o il FIR e' una bozza o annullato.
   */
  candidatiParteFir(id: string, ruolo: RuoloParteFir): Observable<CandidatoParteFir[]> {
    return this.http
      .get<{ candidati: CandidatoParteFir[] }>(`${this.API_URL}/${id}/parti/${ruolo}/candidati`)
      .pipe(map(r => r.candidati))
  }

  /**
   * Collega una parte del FIR a una riga di anagrafica. Imposta SOLO il riferimento: lo snapshot
   * firmato del FIR non cambia. Risponde col FIR aggiornato.
   */
  collegaParteFir(id: string, ruolo: RuoloParteFir, registroId: string): Observable<FIR> {
    return this.http.post<FIR>(`${this.API_URL}/${id}/collega-parte`, { ruolo, registroId })
  }

  /**
   * Ottiene FIR per produttore
   */
  getFIRByProduttore(produttoreId: string, page = 1, limit = 10): Observable<PaginatedFIRResponse> {
    const params = new HttpParams()
      .set('produttoreId', produttoreId)
      .set('page', page.toString())
      .set('limit', limit.toString())

    return this.http.get<PaginatedFIRResponse>(this.API_URL, { params })
  }

  /**
   * Ottiene FIR per trasportatore
   */
  getFIRByTrasportatore(
    trasportatoreId: string,
    page = 1,
    limit = 10
  ): Observable<PaginatedFIRResponse> {
    const params = new HttpParams()
      .set('trasportatoreId', trasportatoreId)
      .set('page', page.toString())
      .set('limit', limit.toString())

    return this.http.get<PaginatedFIRResponse>(this.API_URL, { params })
  }

  /**
   * Ottiene FIR per destinatario
   */
  getFIRByDestinatario(
    destinatarioId: string,
    page = 1,
    limit = 10
  ): Observable<PaginatedFIRResponse> {
    const params = new HttpParams()
      .set('destinatarioId', destinatarioId)
      .set('page', page.toString())
      .set('limit', limit.toString())

    return this.http.get<PaginatedFIRResponse>(this.API_URL, { params })
  }

  /**
   * L'azienda e' in continuita' RENTRI adesso? (`GET /rentri/continuita`, periodo aperto). Un errore (modulo
   * spento, ruolo, rete) vale «no»: serve solo a spiegare perche' un'azione digitale e' sospesa, e il backend
   * resta comunque l'ultima parola (409 `RENTRI_IN_CONTINUITA`).
   */
  inContinuita(): Observable<boolean> {
    return this.http
      .get<{ periodoAperto: unknown | null }>(`${environment.apiUrl}/rentri/continuita`)
      .pipe(
        map(r => !!r?.periodoAperto),
        catchError(() => of(false))
      )
  }

  /** PDF del FIR com'e' in WasteFlow (`GET /pdf/fir/:id`), sul modello indicato o su quello predefinito. */
  scaricaPdfLocale(id: string, modelloId?: string): Observable<HttpResponse<Blob>> {
    let params = new HttpParams()
    if (modelloId) params = params.set('modelloId', modelloId)
    return this.http.get(`${environment.apiUrl}/pdf/fir/${id}`, {
      params,
      responseType: 'blob',
      observe: 'response',
    })
  }
}
