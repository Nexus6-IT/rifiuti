import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable, map } from 'rxjs'
import { environment } from '../../../environments/environment'
import { FileScaricato, nomeFileDa } from '../fatturazione/fatturazione.service'
import {
  DatiAnnullamento,
  EsitoRiscaricoXfir,
  EsitoPreparazione,
  FiltriPacchetti,
  ListaPacchetti,
  PacchettoDettaglio,
  PacchettoRiprovato,
  RiepilogoConservazione,
} from './conservazione.model'

function daRisposta(r: HttpResponse<Blob>): FileScaricato {
  return {
    blob: r.body ?? new Blob(),
    nomeFile: nomeFileDa(r.headers.get('Content-Disposition')),
    saltati: 0,
  }
}

/** Rotte `/conservazione/pacchetti` e `/conservazione/riepilogo` (C6, C7). Nessuna risposta porta byte di documenti. */
@Injectable({ providedIn: 'root' })
export class PacchettiConservazioneService {
  private readonly http = inject(HttpClient)
  private readonly base = `${environment.apiUrl}/conservazione`

  lista(filtri: FiltriPacchetti = {}): Observable<ListaPacchetti> {
    let params = new HttpParams()
    for (const chiave of ['tipo', 'stato', 'ambiente', 'da', 'a'] as const) {
      const v = filtri[chiave]
      if (v) params = params.set(chiave, v)
    }
    if (filtri.pagina) params = params.set('pagina', String(filtri.pagina))
    return this.http.get<ListaPacchetti>(`${this.base}/pacchetti`, { params })
  }

  dettaglio(id: string): Observable<PacchettoDettaglio> {
    return this.http.get<PacchettoDettaglio>(`${this.base}/pacchetti/${encodeURIComponent(id)}`)
  }

  riepilogo(): Observable<RiepilogoConservazione> {
    return this.http.get<RiepilogoConservazione>(`${this.base}/riepilogo`)
  }

  scaricaIndice(id: string): Observable<FileScaricato> {
    return this.scarica(id, 'indice')
  }

  /** 404 `RAPPORTO_ASSENTE` se il conservatore non l'ha ancora restituito. */
  scaricaRapporto(id: string): Observable<FileScaricato> {
    return this.scarica(id, 'rapporto')
  }

  /** Crea la versione successiva di un pacchetto RIFIUTATO o in ERRORE_VERSAMENTO (solo ADMIN). */
  riprova(id: string): Observable<PacchettoRiprovato> {
    return this.http.post<PacchettoRiprovato>(
      `${this.base}/pacchetti/${encodeURIComponent(id)}/riprova`,
      {}
    )
  }

  /**
   * Riscarica l'xFIR dall'ente dopo una sorgente alterata (solo ADMIN): archivia una riga nuova, la preparazione
   * successiva rifa il pacchetto. 409 `XFIR_INTEGRO`, `SORGENTE_INTEGRA`, `NON_RISCARICABILE`; 502 `ENTE_NON_DISPONIBILE`.
   */
  riscaricaXfir(id: string): Observable<EsitoRiscaricoXfir> {
    return this.http.post<EsitoRiscaricoXfir>(
      `${this.base}/pacchetti/${encodeURIComponent(id)}/riscarica-xfir`,
      {}
    )
  }

  annulla(
    id: string,
    dati: DatiAnnullamento
  ): Observable<{ id: string; stato: 'ANNULLATO'; motivoAnnullamento: string }> {
    return this.http.post<{ id: string; stato: 'ANNULLATO'; motivoAnnullamento: string }>(
      `${this.base}/pacchetti/${encodeURIComponent(id)}/annulla`,
      dati
    )
  }

  /** «Prepara ora» (solo ADMIN): la stessa preparazione del job orario, per l'azienda selezionata. */
  preparaOra(): Observable<EsitoPreparazione> {
    return this.http.post<EsitoPreparazione>(`${this.base}/pacchetti/prepara`, {})
  }

  private scarica(id: string, quale: 'indice' | 'rapporto'): Observable<FileScaricato> {
    return this.http
      .get(`${this.base}/pacchetti/${encodeURIComponent(id)}/${quale}`, {
        responseType: 'blob',
        observe: 'response',
      })
      .pipe(map(daRisposta))
  }
}
