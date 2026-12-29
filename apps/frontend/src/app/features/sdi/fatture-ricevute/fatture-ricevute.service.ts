import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable } from 'rxjs'
import { map } from 'rxjs/operators'
import { environment } from '../../../../environments/environment'
import { FileScaricato, nomeFileDa } from '../../fatturazione/fatturazione.service'
import {
  EsitoCaricamento,
  FatturaRicevutaDettaglio,
  FiltriRicevute,
  PaginaRicevute,
  PaginaScartate,
  VistaScartate,
} from './fatture-ricevute.model'

/**
 * Fatture ricevute. Ogni lettura passa da `HttpClient` (anche HTML e scarichi): il token lo
 * aggiunge l'interceptor, un link diretto non lo avrebbe.
 */
@Injectable({ providedIn: 'root' })
export class FattureRicevuteService {
  private readonly http = inject(HttpClient)
  private readonly url = `${environment.apiUrl}/fatture-ricevute`

  lista(filtri: FiltriRicevute): Observable<PaginaRicevute> {
    let params = new HttpParams()
    for (const [chiave, valore] of Object.entries(filtri)) {
      if (valore !== undefined && valore !== '') params = params.set(chiave, String(valore))
    }
    return this.http.get<PaginaRicevute>(this.url, { params })
  }

  dettaglio(id: string): Observable<FatturaRicevutaDettaglio> {
    return this.http.get<FatturaRicevutaDettaglio>(this.urlFattura(id))
  }

  html(id: string): Observable<string> {
    return this.http.get(`${this.urlFattura(id)}/html`, { responseType: 'text' })
  }

  originale(id: string): Observable<FileScaricato> {
    return this.scarica(`${this.urlFattura(id)}/file`)
  }

  allegato(id: string, indice: number): Observable<FileScaricato> {
    return this.scarica(`${this.urlFattura(id)}/allegati/${indice}`)
  }

  /** `confermaProva`: archivia come vere anche le fatture che in archivio ci sono come prova. */
  carica(file: File, confermaProva = false): Observable<EsitoCaricamento> {
    const corpo = new FormData()
    corpo.append('file', file, file.name)
    return this.http.post<EsitoCaricamento>(`${this.url}/caricamento`, corpo, {
      params: confermaProva ? { confermaProva: true } : {},
    })
  }

  scartate(
    pagina: number,
    perPagina: number,
    vista: VistaScartate = 'APERTI'
  ): Observable<PaginaScartate> {
    return this.http.get<PaginaScartate>(`${this.url}/scartate`, {
      params: { pagina, perPagina, vista },
    })
  }

  risolvi(id: string, motivo: string): Observable<void> {
    return this.http.post<void>(`${this.url}/scartate/${encodeURIComponent(id)}/risolto`, {
      motivo,
    })
  }

  private urlFattura(id: string): string {
    return `${this.url}/${encodeURIComponent(id)}`
  }

  private scarica(url: string): Observable<FileScaricato> {
    return this.http.get(url, { responseType: 'blob', observe: 'response' }).pipe(
      map((r: HttpResponse<Blob>) => ({
        blob: r.body as Blob,
        nomeFile: nomeFileDa(r.headers.get('Content-Disposition')),
        saltati: 0,
      }))
    )
  }
}
