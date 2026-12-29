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
  timeout,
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

/** Attesa massima di una risposta: oltre vale come un guasto, altrimenti nessuno riproverebbe. */
const ATTESA_RISPOSTA_MS = 15_000

/** Da qui in su si dice all'utente a che ora si riprova: sotto, l'ora non aggiunge nulla. */
const ATTESA_LUNGA_MS = 10_000

/**
 * Attesa chiesta dal server con `Retry-After` (secondi o data), `null` se manca. I limiti di frequenza
 * del backend hanno un nome e lo aggiungono all'intestazione (`Retry-After-short`): vale la piu' lunga.
 */
function attesaRichiesta(errore: HttpErrorResponse): number | null {
  const attese = errore.headers
    .keys()
    .filter(nome => /^retry-after(-|$)/i.test(nome))
    .map(nome => {
      const valore = errore.headers.get(nome) ?? ''
      return valore.trim() && !isNaN(+valore) ? +valore * 1000 : Date.parse(valore) - Date.now()
    })
    .filter(ms => !isNaN(ms))
  return attese.length ? Math.max(1000, ...attese) : null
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

  /** Una richiesta e' in volo, o aspetta il momento di ritentare. */
  readonly inLettura = signal(false)
  /** Quando si ritenta, se il server ha chiesto di aspettare a lungo; `null` durante il tentativo. */
  readonly prossimoTentativo = signal<Date | null>(null)
  /** L'ultimo tentativo e' fallito e da allora non e' arrivata nessuna risposta. */
  readonly nonLetta = signal(false)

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
      timeout(ATTESA_RISPOSTA_MS),
      // Un guasto di passaggio lascerebbe la pagina senza azioni: si ritenta una volta. Con un 429 si
      // aspetta quanto chiede il server, ogni volta che lo chiede.
      retry({
        delay: (errore: unknown, tentativo) => {
          if (this.inCorso !== corrente) return throwError(() => errore)
          this.nonLetta.set(true)
          const stato = errore instanceof HttpErrorResponse ? errore.status : 0
          if (stato === 429) {
            const attesa = attesaRichiesta(errore as HttpErrorResponse)
            if (attesa !== null) {
              if (attesa >= ATTESA_LUNGA_MS)
                this.prossimoTentativo.set(new Date(Date.now() + attesa))
              return timer(attesa).pipe(
                tap(() => {
                  if (this.inCorso === corrente) this.prossimoTentativo.set(null)
                })
              )
            }
          }
          const passeggero = stato === 0 || stato === 429 || stato >= 500
          return passeggero && tentativo === 1 ? timer(1000) : throwError(() => errore)
        },
      }),
      tap(azienda => {
        // Superata da un cambio di azienda o di sessione: la risposta si scarta.
        if (this.inCorso !== corrente) return
        this.lettura.set({ selezione, azienda: azienda ?? null })
        this.nonLetta.set(false)
      }),
      catchError(() => of(null)),
      finalize(() => {
        if (this.inCorso !== corrente) return
        this.inCorso = null
        this.inLettura.set(false)
      }),
      shareReplay(1)
    )
    const corrente = { selezione, richiesta$ }
    this.inCorso = corrente
    this.inLettura.set(true)
    this.prossimoTentativo.set(null)
    return richiesta$
  }

  /** Sessione cambiata o chiusa: azienda e ruolo dell'utente precedente non valgono piu'. */
  azzera(): void {
    this.lettura.set(null)
    this.inCorso = null
    this.inLettura.set(false)
    this.prossimoTentativo.set(null)
    this.nonLetta.set(false)
  }
}
