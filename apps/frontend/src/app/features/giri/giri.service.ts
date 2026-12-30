import { HttpClient } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'
import {
  PropostaGiriVista,
  RichiestaConferma,
  RichiestaProposta,
  RichiestaValutazione,
} from './giri.model'

/** Client della pianificazione dei giri: solo `conferma` scrive sui ritiri. */
@Injectable({ providedIn: 'root' })
export class GiriService {
  private readonly http = inject(HttpClient)
  private readonly base = `${environment.apiUrl}/giri`

  proponi(richiesta: RichiestaProposta): Observable<PropostaGiriVista> {
    return this.http.post<PropostaGiriVista>(`${this.base}/proposta`, richiesta)
  }

  /** Ricalcola carico, km, avvisi ed errori dei giri corretti a mano, senza riordinarli. */
  valuta(richiesta: RichiestaValutazione): Observable<PropostaGiriVista> {
    return this.http.post<PropostaGiriVista>(`${this.base}/valuta`, richiesta)
  }

  /** Con le `versione` lette: 409 se un ritiro è cambiato nel frattempo, e nessuno viene scritto. */
  conferma(richiesta: RichiestaConferma): Observable<{ aggiornati: number }> {
    return this.http.post<{ aggiornati: number }>(`${this.base}/conferma`, richiesta)
  }
}
