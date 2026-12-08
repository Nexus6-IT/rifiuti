import { HttpClient } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'
import { environment } from '../../../environments/environment'
import {
  ConfigurazioneConservazione,
  DatiConfigurazioneConservazione,
  EsitoVerificaConservazione,
} from './conservazione.model'

/** Rotte `/conservazione/configurazione` (C4): solo ADMIN, azienda selezionata. */
@Injectable({ providedIn: 'root' })
export class ConfigurazioneConservazioneService {
  private readonly http = inject(HttpClient)
  private readonly url = `${environment.apiUrl}/conservazione/configurazione`

  /** 404 `CONFIGURAZIONE_ASSENTE` se l'azienda non ha ancora una configurazione. */
  leggi(): Observable<ConfigurazioneConservazione> {
    return this.http.get<ConfigurazioneConservazione>(this.url)
  }

  salva(dati: DatiConfigurazioneConservazione): Observable<ConfigurazioneConservazione> {
    return this.http.put<ConfigurazioneConservazione>(this.url, dati)
  }

  verifica(): Observable<EsitoVerificaConservazione> {
    return this.http.post<EsitoVerificaConservazione>(`${this.url}/verifica`, {})
  }

  impostaVersamentoAttivo(
    attivo: boolean,
    versione: number
  ): Observable<ConfigurazioneConservazione> {
    return this.http.patch<ConfigurazioneConservazione>(`${this.url}/versamento-attivo`, {
      attivo,
      versione,
    })
  }
}
