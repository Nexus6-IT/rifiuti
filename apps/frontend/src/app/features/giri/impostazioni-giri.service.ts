import { HttpClient, HttpParams } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

export type FiltroCoordinate = 'da-sistemare' | 'tutte'
export type OrigineCoordinate = 'GEOCODIFICA' | 'CENTRO_COMUNE' | 'MANUALE'

export interface SedeCoordinate {
  sedeId: string
  dittaId: string
  ragioneSociale: string
  denominazione: string | null
  indirizzo: string
  comune: string
  provincia: string
  latitudine: number | null
  longitudine: number | null
  origine: OrigineCoordinate | null
  daConfermare: boolean
  personaFisica: boolean
}

export interface Zona {
  id: string
  nome: string
  /** 1 = lunedì … 7 = domenica. */
  giorni: number[]
  comuni: { codiceIstat: string; nome: string; provincia: string }[]
  automezziPreferiti: { id: string; targa: string }[]
  versione: number
}

export interface DatiZona {
  nome: string
  giorni: number[]
  codiciIstat: string[]
  automezziIds: string[]
}

export interface Deposito {
  trasportatoreId: string
  ragioneSociale: string
  sedeId: string
  indirizzo: string
  /** Nessuna scelta: si usa la sede principale. */
  predefinito: boolean
  sediDisponibili: { id: string; etichetta: string }[]
}

/** I campi della ricerca comuni (dati di riferimento ISTAT) che qui servono. */
export interface ComuneIstat {
  code: string
  name: string
  provinciaSigla: string
}

/** Client di coordinate, zone e depositi dei giri. */
@Injectable({ providedIn: 'root' })
export class ImpostazioniGiriService {
  private readonly http = inject(HttpClient)
  private readonly base = `${environment.apiUrl}/giri`

  coordinate(filtro: FiltroCoordinate): Observable<{ sedi: SedeCoordinate[] }> {
    const params = new HttpParams().set('filtro', filtro)
    return this.http.get<{ sedi: SedeCoordinate[] }>(`${this.base}/coordinate`, { params })
  }

  salvaPunto(sedeId: string, latitudine: number, longitudine: number): Observable<SedeCoordinate> {
    return this.http.put<SedeCoordinate>(`${this.base}/coordinate/${sedeId}`, {
      latitudine,
      longitudine,
    })
  }

  ricalcola(sedeId: string): Observable<SedeCoordinate> {
    return this.http.post<SedeCoordinate>(`${this.base}/coordinate/${sedeId}/ricalcola`, {})
  }

  zone(): Observable<{ zone: Zona[] }> {
    return this.http.get<{ zone: Zona[] }>(`${this.base}/zone`)
  }

  creaZona(dati: DatiZona): Observable<Zona> {
    return this.http.post<Zona>(`${this.base}/zone`, dati)
  }

  modificaZona(id: string, dati: DatiZona & { versione: number }): Observable<Zona> {
    return this.http.put<Zona>(`${this.base}/zone/${id}`, dati)
  }

  eliminaZona(id: string): Observable<void> {
    return this.http.delete<void>(`${this.base}/zone/${id}`)
  }

  depositi(): Observable<{ depositi: Deposito[] }> {
    return this.http.get<{ depositi: Deposito[] }>(`${this.base}/depositi`)
  }

  /** `sedeId: null` torna alla sede principale. */
  salvaDeposito(trasportatoreId: string, sedeId: string | null): Observable<Deposito> {
    return this.http.put<Deposito>(`${this.base}/depositi/${trasportatoreId}`, { sedeId })
  }

  cercaComuni(q: string): Observable<ComuneIstat[]> {
    const params = new HttpParams().set('q', q)
    return this.http.get<ComuneIstat[]>(`${environment.apiUrl}/reference-data/comuni`, { params })
  }
}
