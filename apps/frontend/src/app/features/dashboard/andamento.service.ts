import { Injectable } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

/**
 * Formulari di un mese ('YYYY-MM'), per data di presa in carico (se manca, di trasporto) — v.
 * `raccogli-andamento-mensile.use-case.ts` sul backend.
 */
export interface AndamentoMensileVoce {
  mese: string
  conteggio: number
}

export interface AndamentoMensileResult {
  mesi: AndamentoMensileVoce[]
}

/**
 * Client per l'andamento mensile dei formulari (Task 4 del piano
 * cruscotto). Backend: GET api/v1/dashboard/andamento (isolato per tenant).
 */
@Injectable({
  providedIn: 'root',
})
export class AndamentoService {
  private readonly API_URL = `${environment.apiUrl}/dashboard/andamento`

  constructor(private http: HttpClient) {}

  /** Ottiene i 12 mesi (dal più vecchio al più recente) già ordinati dal backend. */
  getAndamento(): Observable<AndamentoMensileResult> {
    return this.http.get<AndamentoMensileResult>(this.API_URL)
  }
}
