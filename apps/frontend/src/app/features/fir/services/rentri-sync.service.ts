import { Injectable, inject } from '@angular/core'
import { HttpClient, HttpParams } from '@angular/common/http'
import { Observable, interval, switchMap, takeWhile, map } from 'rxjs'
import { environment } from '../../../../environments/environment'

/**
 * RENTRI Sync Service
 *
 * Handles RENTRI synchronization operations from Angular frontend.
 *
 * Features:
 * - Trigger single FIR sync
 * - Trigger batch FIR sync
 * - Poll job status
 * - Query sync logs
 * - Get queue metrics
 */
/** Cio' che l'utente ha visto nel dialogo di conferma del legame. */
export interface LegameVisto {
  numeroFirProposto: string
  versione: number
}

/**
 * Numero proposto e versione del FIR mostrato, oppure `null` se la risposta del server e'
 * malformata (nessuna eccezione: chi chiama nasconde il pulsante).
 */
export function legameVistoDa(fir: {
  rentriNumeroFirProposto?: unknown
  versione?: unknown
}): LegameVisto | null {
  const numero = fir?.rentriNumeroFirProposto
  const versione = fir?.versione
  if (typeof numero !== 'string' || numero.length === 0) return null
  if (typeof versione !== 'number' || !Number.isInteger(versione) || versione < 0) return null
  return { numeroFirProposto: numero, versione }
}

/** Codice macchina del 409 «FIR cambiato dopo che l'utente lo ha visto» (unica fonte lato frontend). */
export const CODICE_FIR_MODIFICATO = 'FIR_MODIFICATO_NEL_FRATTEMPO'

/**
 * Vero se l'errore HTTP e' il 409 `FIR_MODIFICATO_NEL_FRATTEMPO` (il FIR e' cambiato dopo che
 * l'utente lo ha visto). Tollera qualunque valore: nessuna eccezione su risposte malformate.
 */
export function eFirModificatoNelFrattempo(err: unknown): boolean {
  const http = err as { status?: number; error?: { error?: string } | null } | null | undefined
  return http?.status === 409 && http?.error?.error === CODICE_FIR_MODIFICATO
}

/** Avviso mostrato quando la conferma del legame trova il FIR cambiato (lista e dettaglio). */
export const AVVISO_FIR_CAMBIATO = {
  severity: 'warn',
  summary: 'FIR cambiato',
  detail:
    'Il FIR è cambiato mentre lo guardavi: ricarico i dati, controlla il numero e conferma di nuovo',
} as const

@Injectable({
  providedIn: 'root',
})
export class RENTRISyncService {
  private readonly http = inject(HttpClient)
  private readonly baseUrl = `${environment.apiUrl}/rentri/sync`

  /**
   * Sync single FIR to RENTRI
   */
  syncFIR(
    firId: string,
    options?: {
      priority?: 'high' | 'normal' | 'low'
      delay?: number
      correlationId?: string
      /**
       * Solo ADMIN: riapre una trasmissione ferma (dopo la verifica sul portale
       * RENTRI per «Ritrasmetti», o per «Rileggi esito»).
       */
      confermaNuovaTrasmissione?: boolean
    }
  ): Observable<SyncFIRResponse> {
    return this.http.post<SyncFIRResponse>(`${this.baseUrl}/fir/${firId}`, {
      priority: options?.priority || 'normal',
      delay: options?.delay || 0,
      correlationId: options?.correlationId,
      ...(options?.confermaNuovaTrasmissione ? { confermaNuovaTrasmissione: true } : {}),
    })
  }

  /**
   * Conferma il legame RENTRI proposto in modalità ibrida, promuovendolo a
   * legame ufficiale (v. FIR.confermaLegameRENTRI nel dominio). Il corpo porta il
   * numero e la versione che l'utente ha sullo schermo: se nel frattempo sono
   * cambiati il server risponde 409 FIR_MODIFICATO_NEL_FRATTEMPO.
   */
  confermaLegame(firId: string, visto: LegameVisto): Observable<{ numeroFir: string }> {
    return this.http.post<{ numeroFir: string }>(`${this.baseUrl}/fir/${firId}/conferma-legame`, {
      numeroFirProposto: visto.numeroFirProposto,
      versione: visto.versione,
    })
  }

  /**
   * Batch sync multiple FIRs to RENTRI
   */
  batchSync(
    firIds: string[],
    options?: {
      priority?: 'high' | 'normal' | 'low'
      correlationId?: string
    }
  ): Observable<BatchSyncResponse> {
    return this.http.post<BatchSyncResponse>(`${this.baseUrl}/batch`, {
      firIds,
      priority: options?.priority || 'normal',
      correlationId: options?.correlationId,
    })
  }

  /**
   * Get sync job status
   */
  getSyncStatus(jobId: string): Observable<SyncJobStatus> {
    return this.http.get<SyncJobStatus>(`${this.baseUrl}/status/${jobId}`)
  }

  /**
   * Poll sync job status until completion or failure
   *
   * Polls every 2 seconds and completes when job is done
   */
  pollSyncStatus(jobId: string, pollIntervalMs: number = 2000): Observable<SyncJobStatus> {
    return interval(pollIntervalMs).pipe(
      switchMap(() => this.getSyncStatus(jobId)),
      takeWhile(
        status =>
          status.status === 'pending' ||
          status.status === 'delayed' ||
          status.status === 'processing',
        true // Include last emission
      )
    )
  }

  /**
   * Get sync audit logs with pagination and filters
   */
  getSyncLogs(params?: {
    firId?: string
    status?: 'SUCCESS' | 'FAILURE' | 'PENDING'
    dateFrom?: string
    dateTo?: string
    page?: number
    limit?: number
  }): Observable<SyncLogsResponse> {
    let httpParams = new HttpParams()

    if (params?.firId) {
      httpParams = httpParams.set('firId', params.firId)
    }

    if (params?.status) {
      httpParams = httpParams.set('status', params.status)
    }

    if (params?.dateFrom) {
      httpParams = httpParams.set('dateFrom', params.dateFrom)
    }

    if (params?.dateTo) {
      httpParams = httpParams.set('dateTo', params.dateTo)
    }

    if (params?.page) {
      httpParams = httpParams.set('page', params.page.toString())
    }

    if (params?.limit) {
      httpParams = httpParams.set('limit', params.limit.toString())
    }

    return this.http.get<SyncLogsResponse>(`${this.baseUrl}/logs`, {
      params: httpParams,
    })
  }

  /**
   * Get queue metrics
   */
  getQueueMetrics(): Observable<QueueMetrics> {
    return this.http.get<QueueMetrics>(`${this.baseUrl}/metrics`)
  }

  /**
   * Check if FIR sync is in progress
   */
  isSyncInProgress(jobId: string): Observable<boolean> {
    return this.getSyncStatus(jobId).pipe(
      map(
        status =>
          status.status === 'pending' ||
          status.status === 'delayed' ||
          status.status === 'processing'
      )
    )
  }

  /**
   * Check if FIR sync completed successfully
   */
  isSyncCompleted(jobId: string): Observable<boolean> {
    return this.getSyncStatus(jobId).pipe(map(status => status.status === 'completed'))
  }

  /**
   * Check if FIR sync failed
   */
  isSyncFailed(jobId: string): Observable<boolean> {
    return this.getSyncStatus(jobId).pipe(map(status => status.status === 'failed'))
  }
}

/**
 * Type Definitions
 */

export interface SyncFIRResponse {
  jobId: string
  firId: string
  message: string
  estimatedStartTime?: string
}

export interface BatchSyncResponse {
  batchJobId: string
  queuedCount: number
  skippedCount: number
  message: string
}

export interface SyncJobStatus {
  jobId: string
  status: 'pending' | 'delayed' | 'processing' | 'completed' | 'failed'
  progress: number
  data: any
  result?: any
  failedReason?: string
  attemptsMade: number
  processedOn?: Date
  finishedOn?: Date
}

export interface SyncLogEntry {
  id: string
  firId: string
  status: 'SUCCESS' | 'FAILURE' | 'PENDING'
  attempt: number
  /** Messaggio tecnico (title/detail del ProblemDetails, o esito di validazione): log tecnico, non per l'utente. */
  errorMessage?: string
  errorCode?: string
  /**
   * Messaggio azionabile pronto per l'utente (R1 Task 5) — traduzione di
   * errorCode/errorMessage. Da mostrare al posto di errorMessage; errorMessage
   * resta disponibile solo per diagnosi tecnica (es. in un tooltip).
   */
  messaggio?: string
  /**
   * Azione proposta per questo fallimento: RIPROVA abilita un pulsante
   * «Riprova», VEDI_CERTIFICATO rimanda alla pagina del certificato, NESSUNA
   * nasconde qualunque azione manuale (v. backend rentri-error-presentation.ts).
   */
  azione?: 'RIPROVA' | 'VEDI_CERTIFICATO' | 'NESSUNA' | 'VERIFICA_SU_RENTRI' | 'RILEGGI_ESITO'
  /** Campo del formulario indicato da RENTRI come causa del rifiuto (solo errori di validazione). */
  campo?: string
  protocolNumber?: string
  syncedAt?: Date
  durationMs?: number
  createdAt: Date
}

export interface SyncLogsResponse {
  data: SyncLogEntry[]
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface QueueMetrics {
  global: {
    waiting: number
    active: number
    completed: number
    failed: number
    delayed: number
    total: number
  }
  tenant?: {
    waiting: number
    active: number
    failed: number
  }
}
