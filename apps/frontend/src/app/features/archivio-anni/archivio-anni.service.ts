import { HttpClient, HttpParams, HttpResponse } from '@angular/common/http'
import { Injectable, inject } from '@angular/core'
import { Observable, map } from 'rxjs'
import { environment } from '../../../environments/environment'

/** Tabelle dell'archivio: stesso elenco del backend (`TABELLE_ARCHIVIO`). */
export const TABELLE_ARCHIVIO = [
  'MOVIMENTI',
  'FORMULARI',
  'REN_REGISTRAZIONI',
  'GIACENZE_FINE_ANNO',
  'MUDAZ',
  'MUDTERZI',
] as const
export type TabellaArchivio = (typeof TABELLE_ARCHIVIO)[number]

export const ETICHETTE_TABELLA: Record<TabellaArchivio, string> = {
  MOVIMENTI: 'Registro (movimenti)',
  FORMULARI: 'Formulari',
  REN_REGISTRAZIONI: 'Registrazioni RENTRI',
  GIACENZE_FINE_ANNO: 'Giacenze di fine anno',
  MUDAZ: 'MUD azienda',
  MUDTERZI: 'MUD terzi',
}

export interface AnnoArchivio {
  id: string
  archivio: string
  anno: number
  hashPacchetto: string
  caricatoIl: string
  righe: Partial<Record<TabellaArchivio, number>>
  documenti: number
}

export interface FiltriArchivio {
  tabella: TabellaArchivio
  da?: string
  a?: string
  cer?: string
  protocollo?: string
  controparte?: string
  pagina?: number
  dimensione?: number
}

export interface RigaArchivio {
  id: string
  tabella: TabellaArchivio
  cod: string
  data: string | null
  protocollo: string | null
  registro: string | null
  cer: string | null
  causale: string | null
  quantitaKg: number | null
  controparte: string | null
}

export interface PaginaRigheArchivio {
  totale: number
  pagina: number
  dimensione: number
  righe: RigaArchivio[]
}

export interface DettaglioRigaArchivio extends RigaArchivio {
  dati: { campi?: Record<string, string>; scarto?: string | null } & Record<string, unknown>
}

export interface DocumentoArchivio {
  id: string
  tipo: 'MUD_TELEMATICO' | 'RICEVUTA' | 'ALTRO'
  annoRiferimento: number | null
  nomeFile: string
  mime: string
  dimensione: number
  sha256: string
}

export interface FileScaricato {
  blob: Blob
  nomeFile: string
}

/** Client dell'archivio degli anni precedenti (`/archivio-importato`): SOLA LETTURA. */
@Injectable({ providedIn: 'root' })
export class ArchivioAnniService {
  private readonly http = inject(HttpClient)
  private readonly base = `${environment.apiUrl}/archivio-importato`

  anni(): Observable<AnnoArchivio[]> {
    return this.http.get<AnnoArchivio[]>(`${this.base}/anni`)
  }

  cerca(archivioId: string, f: FiltriArchivio): Observable<PaginaRigheArchivio> {
    let params = new HttpParams().set('tabella', f.tabella)
    for (const k of ['da', 'a', 'cer', 'protocollo', 'controparte'] as const) {
      const v = f[k]?.trim()
      if (v) params = params.set(k, v)
    }
    if (f.pagina) params = params.set('pagina', String(f.pagina))
    if (f.dimensione) params = params.set('dimensione', String(f.dimensione))
    return this.http.get<PaginaRigheArchivio>(
      `${this.base}/${encodeURIComponent(archivioId)}/righe`,
      { params }
    )
  }

  dettaglio(rigaId: string): Observable<DettaglioRigaArchivio> {
    return this.http.get<DettaglioRigaArchivio>(`${this.base}/righe/${encodeURIComponent(rigaId)}`)
  }

  documenti(archivioId: string): Observable<DocumentoArchivio[]> {
    return this.http.get<DocumentoArchivio[]>(
      `${this.base}/${encodeURIComponent(archivioId)}/documenti`
    )
  }

  scaricaDocumento(documentoId: string): Observable<FileScaricato> {
    return this.scarica(
      `${this.base}/documenti/${encodeURIComponent(documentoId)}/contenuto`,
      'documento'
    )
  }

  scaricaPacchetto(archivioId: string): Observable<FileScaricato> {
    return this.scarica(`${this.base}/${encodeURIComponent(archivioId)}/pacchetto`, 'archivio.zip')
  }

  private scarica(url: string, ripiego: string): Observable<FileScaricato> {
    return this.http.get(url, { responseType: 'blob', observe: 'response' }).pipe(
      map((r: HttpResponse<Blob>) => ({
        blob: r.body ?? new Blob([]),
        nomeFile: nomeFileDa(r.headers.get('Content-Disposition')) ?? ripiego,
      }))
    )
  }
}

/**
 * Nome file da `Content-Disposition`: prima `filename*=UTF-8''...` (con gli accenti), poi `filename="..."`
 * ASCII. Mai percorsi, caratteri di controllo o nomi che cominciano per punto: altrimenti `null`.
 */
export function nomeFileDa(intestazione: string | null): string | null {
  const h = intestazione ?? ''
  const esteso = /filename\*=UTF-8''([^;]+)/i.exec(h)
  let nome: string | null = null
  if (esteso) {
    try {
      nome = decodeURIComponent(esteso[1].trim())
    } catch {
      nome = null
    }
  }
  if (nome === null) nome = /filename="([A-Za-z0-9._ -]{1,120})"/.exec(h)?.[1] ?? null
  if (
    nome === null ||
    nome.length > 120 ||
    // eslint-disable-next-line no-control-regex
    /[/\\\u0000-\u001f\u007f]/.test(nome) ||
    nome.startsWith('.')
  )
    return null
  return nome
}
