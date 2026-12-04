import { HttpClient } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Credenziale CA-RENTRI collegata a una persona (app campo, C1). Il codice e' sempre mascherato. */
export interface CredenzialePersona {
  id: string
  utenteId: string
  nome: string
  credentialsIdMascherato: string
  stato: 'ATTIVA' | 'REVOCATA'
  statoEnte: string | null
  sitiAbilitati: number | null
  verificataIl: string
  creataIl: string
  revocataIl: string | null
  motivoRevoca: string | null
  sostituisceId: string | null
  avvisi: string[]
}

export interface ElencoCredenzialiPersona {
  righe: CredenzialePersona[]
  /** Lo decide il backend sul ruolo effettivo nell'azienda selezionata. */
  puoOperare: boolean
}

export type OrigineFirma = 'PERSONA' | 'AZIENDA' | 'NESSUNA'

/** Con quale credenziale firmera' chi e' collegato (`GET /rentri/credenziali-persona/mia`). */
export interface MiaCredenzialeFirma {
  presente: boolean
  origine: OrigineFirma
  finale: string | null
  verificataIl: string | null
}

/** Client di `/rentri/credenziali-persona`. Il backend non riceve mai un PIN: non c'e' nessun campo per inviarlo. */
@Injectable({ providedIn: 'root' })
export class CredenzialiPersonaService {
  private readonly http = inject(HttpClient)
  private readonly base = `${environment.apiUrl}/rentri/credenziali-persona`

  elenca(): Observable<ElencoCredenzialiPersona> {
    return this.http.get<ElencoCredenzialiPersona>(this.base)
  }

  mia(): Observable<MiaCredenzialeFirma> {
    return this.http.get<MiaCredenzialeFirma>(`${this.base}/mia`)
  }

  collega(utenteId: string, credentialsId: string): Observable<CredenzialePersona> {
    return this.http.post<CredenzialePersona>(this.base, { utenteId, credentialsId })
  }

  sostituisci(id: string, credentialsId: string): Observable<CredenzialePersona> {
    return this.http.post<CredenzialePersona>(`${this.base}/${id}/sostituisci`, { credentialsId })
  }

  revoca(id: string, motivo?: string): Observable<CredenzialePersona> {
    return this.http.post<CredenzialePersona>(`${this.base}/${id}/revoca`, motivo ? { motivo } : {})
  }

  verifica(id: string): Observable<CredenzialePersona> {
    return this.http.post<CredenzialePersona>(`${this.base}/${id}/verifica`, {})
  }
}
