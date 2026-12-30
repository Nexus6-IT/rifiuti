import { Injectable } from '@angular/core'
import { HttpClient, HttpParams } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Stato di una trasmissione dei dati di un FIR pericoloso (registro locale). */
export type StatoTrasmissione = 'ESTRATTA' | 'TRASMESSA' | 'ANNULLATA' | 'ERRORE'

export interface TrasmissionePericolosi {
  id: string
  firId: string
  numeroFir: string
  numIscrSito: string
  /** Unità locale del produttore se la trasmissione è per conto suo. */
  numIscrSitoProduttore: string | null
  identificativoEnte: string | null
  stato: StatoTrasmissione
  codiceEer: string | null
  sostituitaDaId: string | null
  errore: string | null
  trasmessaIl: string | null
  annullataIl: string | null
  creataIl: string
  /** `true` per un tentativo «Dati estratti» rimasto orfano da oltre 24 ore: da ritrasmettere. */
  interrotta: boolean
}

export interface ElencoTrasmissioni {
  righe: TrasmissionePericolosi[]
  totale: number
  pagina: number
  perPagina: number
}

export interface FirDaTrasmettere {
  firId: string
  numeroFir: string
  accettatoIl: string
  giorniDaAccettazione: number
  oltreTermine: boolean
}

export interface FirDaTrasmettereElenco {
  /** Termine indicativo in giorni: NON è un termine di legge confermato. */
  giorniTermineIndicativo: number
  fir: FirDaTrasmettere[]
}

export interface FiltriTrasmissioni {
  stato?: StatoTrasmissione | ''
  numeroFir?: string
  pagina?: number
  perPagina?: number
}

export interface RichiestaTrasmissione {
  /** Per conto del produttore: unità locale del produttore (solo il primo trasportatore). */
  numIscrSitoProduttore?: string
  /** Conferma di ritrasmettere un FIR già trasmesso (annulla e sostituisce la precedente). */
  sostituisci?: boolean
  /** Ciò che la domanda su un invio che può fare doppio ha mostrato: il sì vale solo per quello. */
  sedeConfermata?: ConfermaSedeTrasmissione
}

/** `details.conferma` del 409 `TRASMISSIONE_SEDE_DA_CONFERMARE`, rimandato com'è. */
export interface ConfermaSedeTrasmissione {
  principale: string
  tentativi: string[]
  nonVerificate: string[]
  presenti: string[]
}

export interface EsitoTrasmissione {
  trasmissione: TrasmissionePericolosi
  sostituita: TrasmissionePericolosi | null
}

export interface EsitoAnnullamentoTrasmissione {
  trasmissione: TrasmissionePericolosi
  giaAnnullataPressoEnte: boolean
}

/** Trasmissione dei dati dei FIR con rifiuti pericolosi all'ente (FIR in viaggio, P12). Sempre su richiesta dell'utente. */
@Injectable({ providedIn: 'root' })
export class RentriTrasmissioniService {
  private readonly API_URL = `${environment.apiUrl}/rentri`

  constructor(private http: HttpClient) {}

  /** Elenco del registro locale con filtri (nessuna chiamata all'ente). */
  elenco(filtri: FiltriTrasmissioni = {}): Observable<ElencoTrasmissioni> {
    let params = new HttpParams()
    if (filtri.stato) params = params.set('stato', filtri.stato)
    if (filtri.numeroFir?.trim()) params = params.set('numeroFir', filtri.numeroFir.trim())
    if (filtri.pagina) params = params.set('pagina', String(filtri.pagina))
    if (filtri.perPagina) params = params.set('perPagina', String(filtri.perPagina))
    return this.http.get<ElencoTrasmissioni>(`${this.API_URL}/trasmissioni`, { params })
  }

  /** I FIR pericolosi accettati dei quali non sono ancora stati trasmessi i dati. */
  daTrasmettere(): Observable<FirDaTrasmettereElenco> {
    return this.http.get<FirDaTrasmettereElenco>(`${this.API_URL}/trasmissioni/da-trasmettere`)
  }

  /** Estrae i dati dall'ultimo xFIR e li trasmette all'ente. */
  trasmetti(firId: string, richiesta: RichiestaTrasmissione = {}): Observable<EsitoTrasmissione> {
    return this.http.post<EsitoTrasmissione>(`${this.API_URL}/fir/${firId}/trasmissione`, richiesta)
  }

  /** Annulla una trasmissione presso l'ente (non reversibile). */
  annulla(id: string): Observable<EsitoAnnullamentoTrasmissione> {
    return this.http.delete<EsitoAnnullamentoTrasmissione>(`${this.API_URL}/trasmissioni/${id}`)
  }
}
