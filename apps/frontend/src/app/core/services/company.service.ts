import { Injectable, computed, inject, signal } from '@angular/core'
import { HttpClient, HttpErrorResponse } from '@angular/common/http'
import {
  Observable,
  catchError,
  finalize,
  of,
  retry,
  shareReplay,
  tap,
  throwError,
  timer,
} from 'rxjs'
import { environment } from '../../../environments/environment'
import { AdminTenantContextService } from './admin-tenant-context.service'

/**
 * Identità anagrafica della società attiva (tenant effettivo della richiesta),
 * restituita da `GET /api/v1/me/company`.
 */
export interface ActiveCompany {
  id: string
  ragioneSociale: string
  partitaIva: string
  /** Ruolo dell'utente in questa azienda; `null` se non ne ha. */
  ruolo?: string | null
}

/** Azienda letta, con la selezione (`X-Tenant-ID`) con cui e' stata chiesta. */
interface Lettura {
  selezione: string | null
  azienda: ActiveCompany | null
}

/**
 * CompanyService
 *
 * Espone l'identità della società attiva (ragione sociale + partita IVA). È
 * usata dal registro C/S per determinare, dato un FIR, se il movimento è un
 * CARICO (la società è il DESTINATARIO del FIR) o uno SCARICO (è il PRODUTTORE),
 * confrontando la partita IVA / ragione sociale con lo snapshot delle parti.
 *
 * Porta anche il ruolo dell'utente in quell'azienda, da cui `AuthService.currentUser` ricava le
 * azioni da mostrare.
 *
 * La risposta vale solo per la selezione d'azienda con cui e' stata chiesta: cambiata quella, o la
 * sessione (`azzera`), `activeCompany` torna `null` finche' non arriva la nuova.
 */
@Injectable({ providedIn: 'root' })
export class CompanyService {
  private readonly http = inject(HttpClient)
  private readonly contesto = inject(AdminTenantContextService)

  private readonly lettura = signal<Lettura | null>(null)
  private inCorso: {
    selezione: string | null
    richiesta$: Observable<ActiveCompany | null>
  } | null = null

  /** Società attiva (null se sconosciuta / super admin globale). */
  readonly activeCompany = computed<ActiveCompany | null>(() => {
    const lettura = this.lettura()
    return lettura?.selezione === this.contesto.selectedTenantId() ? lettura.azienda : null
  })

  /** Ruolo dell'utente nella società attiva; `null` finche' non si conosce. */
  readonly ruolo = computed(() => this.activeCompany()?.ruolo ?? null)

  /**
   * Carica l'identità della società attiva. Idempotente: le chiamate concorrenti
   * condividono la stessa richiesta. In caso di errore ritorna `null` senza
   * bloccare il chiamante, e la chiamata successiva riprova.
   */
  loadActiveCompany(): Observable<ActiveCompany | null> {
    const nota = this.activeCompany()
    if (nota) return of(nota)
    const selezione = this.contesto.selectedTenantId()
    if (this.inCorso?.selezione === selezione) return this.inCorso.richiesta$

    const richiesta$ = this.http.get<ActiveCompany | null>(`${environment.apiUrl}/me/company`).pipe(
      // Un guasto di passaggio lascerebbe la pagina senza azioni: si ritenta una volta.
      retry({
        count: 1,
        delay: (errore: HttpErrorResponse) =>
          errore.status === 0 || errore.status >= 500 ? timer(1000) : throwError(() => errore),
      }),
      tap(azienda => {
        // Superata da un cambio di azienda o di sessione: la risposta si scarta.
        if (this.inCorso === corrente) this.lettura.set({ selezione, azienda: azienda ?? null })
      }),
      catchError(() => of(null)),
      finalize(() => {
        if (this.inCorso === corrente) this.inCorso = null
      }),
      shareReplay(1)
    )
    const corrente = { selezione, richiesta$ }
    this.inCorso = corrente
    return richiesta$
  }

  /** Sessione cambiata o chiusa: azienda e ruolo dell'utente precedente non valgono piu'. */
  azzera(): void {
    this.lettura.set(null)
    this.inCorso = null
  }
}
