import { Injectable, Injector, computed, inject, signal } from '@angular/core'
import { HttpClient, HttpErrorResponse } from '@angular/common/http'
import { Router } from '@angular/router'
import {
  Observable,
  tap,
  catchError,
  of,
  map,
  throwError,
  finalize,
  shareReplay,
  switchMap,
  timeout,
} from 'rxjs'
import { environment } from '../../../environments/environment'
import { AdminTenantContextService } from './admin-tenant-context.service'
import { CompanyService } from './company.service'
import { PushUfficioService } from './push-ufficio.service'
import { urlAvvioLoginConNonce } from '../nonce-login'

export interface User {
  id: string
  email: string
  firstName?: string
  lastName?: string
  role?: string
}

export interface AuthResponse {
  accessToken: string
  refreshToken: string
  user: User
}

interface RefreshResponse {
  accessToken: string
  expiresIn: number
}

type ClaimDelToken = Partial<
  Record<'id' | 'sub' | 'tenantId' | 'email' | 'firstName' | 'lastName' | 'role', string>
> & { exp?: number }

/** Attesa massima del server al logout: poi la sessione si chiude comunque su questo browser. */
const ATTESA_LOGOUT_MS = 5000

/** Attesa massima del rinnovo: e' condiviso, un server muto terrebbe ferme tutte le richieste. */
const ATTESA_RINNOVO_MS = 15_000

/** Attesa massima per togliere il telefono dagli avvisi push: non deve consumare quella del logout. */
const ATTESA_RIMOZIONE_PUSH_MS = 2000

/** Non c'e' nulla con cui rinnovare: la sessione e' finita. */
export class RefreshTokenMancante extends Error {}

/**
 * Vero se il rinnovo del token dice che la sessione e' finita: il backend lo rifiuta con 400, 401 o
 * 403, oppure il refresh token non c'e' piu'. Rete assente, deploy in corso, 429 e 503 non dicono
 * nulla sulla sessione: i token restano e si riprova alla richiesta dopo.
 */
export function sessioneRifiutata(errore: unknown): boolean {
  if (errore instanceof HttpErrorResponse) return [400, 401, 403].includes(errore.status)
  return errore instanceof RefreshTokenMancante
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly http = inject(HttpClient)
  // Lazy: il servizio push usa HttpClient, non AuthService, ma si evita il legame all'avvio.
  private readonly injector = inject(Injector)
  private readonly router = inject(Router)
  private readonly apiUrl = environment.apiUrl
  private readonly azienda = inject(CompanyService)
  private readonly selezione = inject(AdminTenantContextService)
  /** Utente come lo conosce il suo account: `role` e' il ruolo di casa. */
  private readonly utente = signal<User | null>(null)

  /**
   * Utente corrente, con `role` = ruolo nell'AZIENDA ATTIVA: e' l'unico punto che lo decide e tutti i
   * filtri delle azioni leggono da qui. Il server giudica con lo stesso ruolo (RolesGuard). Finche'
   * `/me/company` non ha risposto `role` manca, quindi nessuna azione riservata. Il SUPER_ADMIN lo e'
   * in ogni azienda.
   */
  readonly currentUser = computed<User | null>(() => {
    const utente = this.utente()
    if (!utente || utente.role === 'SUPER_ADMIN') return utente
    return { ...utente, role: this.azienda.ruolo() ?? undefined }
  })

  /** Ruolo di casa: solo per le pagine sul proprio account (rotte `@RuoloDelToken` del backend). */
  readonly ruoloDiCasa = computed(() => this.utente()?.role)

  /** Il ruolo nell'azienda attiva non si conosce (ancora). Mai per il SUPER_ADMIN. */
  readonly ruoloIgnoto = computed(() => {
    const utente = this.utente()
    return !!utente && utente.role !== 'SUPER_ADMIN' && !this.azienda.activeCompany()
  })
  /** Come `ruoloIgnoto`, ma dopo una lettura fallita: da dire all'utente. */
  readonly ruoloNonLetto = computed(() => this.ruoloIgnoto() && this.azienda.nonLetta())
  readonly letturaRuoloInCorso = this.azienda.inLettura.asReadonly()
  readonly prossimaLetturaRuolo = this.azienda.prossimoTentativo.asReadonly()

  readonly isAuthenticated = signal<boolean>(false)

  /** Rinnovo in corso: condiviso tra richieste concorrenti per evitare N refresh paralleli. */
  private refreshInFlight$: Observable<string> | null = null

  /** Azienda e utente con cui la scheda e' stata caricata: il token in localStorage e' di tutte le schede. */
  private identitaScheda = this.identitaDelToken()

  constructor() {
    this.initializeAuth()
  }

  /**
   * Bootstrap della sessione al load dell'app — deve essere RESILIENTE al refresh
   * e ai deep-link: un access token valido in localStorage NON deve mai portare a
   * un logout forzato per via di un errore transitorio di rete.
   *
   * Strategia:
   *  - Se non c'è nessun token, non c'è sessione: nulla da fare.
   *  - Se il token è valido (claim `exp` non scaduto) consideriamo l'utente
   *    autenticato SUBITO (ottimisticamente, dal token decodificato), così il
   *    guard non fallisce nemmeno prima che /auth/profile risponda.
   *  - Se è scaduto ma c'è il refresh token, prima si rinnova: `authGuard` e le richieste della
   *    pagina aspettano lo stesso rinnovo. L'utente si conosce già dal token vecchio.
   *  - Proviamo comunque a idratare la sessione con getSession():
   *      · su 401 tentiamo un refresh; solo se ANCHE il refresh fallisce facciamo
   *        logout pulito (clearSession, NON localStorage.clear()).
   *      · su errori NON-401 (rete/5xx transitori) NON tocchiamo la sessione:
   *        i token restano, si riproverà al prossimo giro.
   */
  private initializeAuth(): void {
    const accessToken = this.getAccessToken()
    if (!accessToken) {
      return
    }

    // Autenticazione ottimistica: se il token è valido o rinnovabile, l'utente è dentro.
    const valido = this.isTokenValid()
    const daRinnovare = !valido && !!this.getRefreshToken()
    if (valido || daRinnovare) {
      this.isAuthenticated.set(true)
      const userFromToken = this.decodeUserFromToken()
      if (userFromToken) {
        this.utente.set(userFromToken)
      }
    }

    if (daRinnovare) {
      this.rinnovaECaricaSessione()
      return
    }

    // Dopo il costruttore: authInterceptor inietta questo servizio, e chiedere ora il profilo darebbe
    // una dipendenza circolare. Il rinnovo invece non passa di li'.
    queueMicrotask(() => this.caricaSessione())
  }

  private caricaSessione(): void {
    if (!this.getAccessToken()) return
    this.sessioneAttuale().subscribe({
      error: (error: HttpErrorResponse) => {
        // Errori transitori (rete/5xx): conserva i token, riprova più tardi.
        if (error.status !== 401) {
          return
        }
        // 401: prova UNA volta il refresh; solo se fallisce anche quello, logout pulito.
        this.rinnovaECaricaSessione()
      },
    })
  }

  private rinnovaECaricaSessione(): void {
    this.refreshAccessToken()
      .pipe(switchMap(() => this.sessioneAttuale()))
      .subscribe({
        error: (errore: unknown) => {
          if (sessioneRifiutata(errore)) this.clearSession()
        },
      })
  }

  /** Chiede il profilo e lo usa, se intanto non si e' usciti o entrati come un altro utente. */
  private sessioneAttuale(): Observable<{ user: User }> {
    const identita = this.identitaDelToken()
    return this.getSession().pipe(
      tap(session => {
        if (!this.getAccessToken() || this.identitaDelToken() !== identita) return
        this.utente.set(session.user)
        this.isAuthenticated.set(true)
      })
    )
  }

  /**
   * Ricostruisce un User "best-effort" dai claim dell'access token, per popolare
   * lo stato in memoria prima che /auth/profile risponda. Token malformato => null.
   */
  private decodeUserFromToken(): User | null {
    const claim = this.claimDelToken()
    const id = claim?.id ?? claim?.sub
    if (!claim || !id) return null
    return {
      id,
      email: claim.email ?? '',
      firstName: claim.firstName,
      lastName: claim.lastName,
      role: claim.role,
    }
  }

  /**
   * Simple email-based login for development mode
   */
  login(email: string): Observable<AuthResponse> {
    return this.http.post<AuthResponse>(`${this.apiUrl}/auth/dev/login`, { email }).pipe(
      tap(response => {
        this.azienda.azzera()
        localStorage.setItem('accessToken', response.accessToken)
        localStorage.setItem('refreshToken', response.refreshToken)
        this.identitaScheda = this.identitaDelToken()
        this.utente.set(response.user)
        this.isAuthenticated.set(true)
      })
    )
  }

  /**
   * Completa il login SAML/Keycloak: salva i token ricevuti dal callback
   * (via fragment) e carica la sessione utente.
   */
  completeSpidLogin(accessToken: string, refreshToken: string): Observable<{ user: User }> {
    this.azienda.azzera()
    localStorage.setItem('accessToken', accessToken)
    localStorage.setItem('refreshToken', refreshToken)
    this.identitaScheda = this.identitaDelToken()
    return this.getSession().pipe(
      tap(session => {
        this.utente.set(session.user)
        this.isAuthenticated.set(true)
      })
    )
  }

  loginWithSPID(returnUrl?: string): void {
    this.naviga(urlAvvioLoginConNonce(this.apiUrl, 'spid', returnUrl))
  }

  loginWithCIE(returnUrl?: string): void {
    this.naviga(urlAvvioLoginConNonce(this.apiUrl, 'cie', returnUrl))
  }

  /** Cambio pagina isolato in un metodo, cosi' i test lo spiano senza lasciare la pagina. */
  protected naviga(url: string): void {
    window.location.href = url
  }

  logout(): Observable<void> {
    // Prima si toglie questo telefono dagli avvisi push (serve ancora il token); senza
    // sottoscrizione e' sincrono e non cambia nulla.
    return this.injector
      .get(PushUfficioService)
      .rimuoviPrimaDelLogout()
      .pipe(
        timeout(ATTESA_RIMOZIONE_PUSH_MS),
        catchError(() => of(null)),
        // Il refresh token serve al backend per chiudere la sessione: senza, risponde 400 e resta valida.
        // Un server che non risponde non deve tenere aperta la sessione su questo browser.
        switchMap(() =>
          this.http
            .post<void>(`${this.apiUrl}/auth/logout`, { refreshToken: this.getRefreshToken() })
            .pipe(timeout(ATTESA_LOGOUT_MS))
        ),
        tap(() => {
          this.clearSession()
          this.router.navigate(['/login'])
        }),
        catchError(() => {
          this.clearSession()
          this.router.navigate(['/login'])
          return of(void 0)
        })
      )
  }

  /**
   * Rinnova l'access token usando il refresh token (endpoint pubblico /auth/refresh).
   * Le richieste concorrenti condividono la STESSA chiamata (`shareReplay`) così un
   * burst di 401 genera un solo refresh. Emette il nuovo access token, oppure erra
   * se non c'è un refresh token o il backend lo rifiuta (→ il chiamante fa logout).
   * Se intanto è cominciata un'altra sessione (login, cambio di azienda) vale quella: la risposta
   * sulla sessione vecchia non la sovrascrive né la chiude. Se si è usciti, non la riapre.
   */
  refreshAccessToken(): Observable<string> {
    if (this.refreshInFlight$) {
      return this.refreshInFlight$
    }

    const refreshToken = this.getRefreshToken()
    if (!refreshToken) {
      return throwError(() => new RefreshTokenMancante('Nessun refresh token disponibile'))
    }

    const superato = (): boolean => this.getRefreshToken() !== refreshToken
    const tokenAttuale = (): string => {
      const accessToken = this.getAccessToken()
      if (!accessToken) throw new RefreshTokenMancante('Sessione chiusa durante il rinnovo')
      return accessToken
    }

    this.refreshInFlight$ = this.http
      .post<RefreshResponse>(`${this.apiUrl}/auth/refresh`, { refreshToken })
      .pipe(
        timeout(ATTESA_RINNOVO_MS),
        map(res => {
          if (superato()) return tokenAttuale()
          localStorage.setItem('accessToken', res.accessToken)
          return res.accessToken
        }),
        catchError((errore: unknown) => {
          if (superato()) return of(tokenAttuale())
          return throwError(() => errore)
        }),
        finalize(() => {
          this.refreshInFlight$ = null
        }),
        shareReplay(1)
      )

    return this.refreshInFlight$
  }

  /**
   * Token emessi dal cambio di azienda. In impersonificazione il backend non da' un refresh token:
   * quello precedente si toglie, altrimenti rinnoverebbe la sessione su un'altra azienda.
   */
  salvaTokenCambioAzienda(token: { accessToken: string; refreshToken?: string }): void {
    localStorage.setItem('accessToken', token.accessToken)
    if (token.refreshToken) localStorage.setItem('refreshToken', token.refreshToken)
    else localStorage.removeItem('refreshToken')
  }

  /** Fine dell'impersonificazione: tornano i token del super admin, e nessuno dell'utente impersonato. */
  ripristinaSessioneImpersonatore(): void {
    const accessToken = localStorage.getItem('wf_impersonator_token')
    if (accessToken) {
      this.salvaTokenCambioAzienda({
        accessToken,
        refreshToken: localStorage.getItem('wf_impersonator_refresh') ?? undefined,
      })
    }
    ;['wf_impersonator_token', 'wf_impersonator_refresh', 'wf_impersonating_name'].forEach(k =>
      localStorage.removeItem(k)
    )
  }

  /** Chiede il ruolo nell'azienda attiva (una sola richiesta per azienda). Non fallisce mai. */
  caricaRuolo(): Observable<unknown> {
    return this.azienda.loadActiveCompany()
  }

  /** Utente e azienda scritti nel token attuale; `null` senza un token leggibile. */
  identitaDelToken(token = this.getAccessToken()): string | null {
    const claim = this.claimDelToken(token)
    // Senza azienda il login scrive null e il rinnovo una stringa vuota: e' la stessa identita'.
    return claim && `${claim.sub ?? claim.id}|${claim.tenantId || ''}`
  }

  /**
   * Falso se il token e' di un'azienda o di un utente diversi da quelli con cui la scheda e' stata
   * caricata (o ha fatto il login). Una scheda aperta senza sessione prende il primo token che usa.
   */
  eDellaScheda(token: string | null): boolean {
    const identita = this.identitaDelToken(token)
    if (!identita) return true // Senza un token leggibile risponde il backend, con un 401.
    this.identitaScheda ??= identita
    return identita === this.identitaScheda
  }

  /** Claim dell'access token (base64url, quindi anche con `-` e `_`); `null` se manca o e' illeggibile. */
  private claimDelToken(token = this.getAccessToken()): ClaimDelToken | null {
    try {
      const parte = token?.split('.')[1] ?? ''
      return JSON.parse(atob(parte.replace(/-/g, '+').replace(/_/g, '/')))
    } catch {
      return null
    }
  }

  /** Il token e' stato cambiato da un'altra scheda: azienda, ruolo e utente letti prima non valgono piu'. */
  riallineaAlToken(): void {
    this.azienda.azzera()
    const nuovo = this.decodeUserFromToken()
    if (!nuovo || nuovo.id === this.utente()?.id) return
    // La selezione era dell'altro utente: per questo darebbe 403, e il 403 ricarica la pagina.
    this.selezione.clear()
    this.utente.set(nuovo)
    this.getSession().subscribe({
      next: session => this.utente.set(session.user),
      error: () => undefined, // Resta quanto dice il token; un 401 lo gestisce l'interceptor.
    })
  }

  getSession(): Observable<{ user: User }> {
    // Il backend espone /auth/profile (ritorna l'utente "grezzo"); lo avvolgo in { user }.
    return this.http.get<User>(`${this.apiUrl}/auth/profile`).pipe(map(u => ({ user: u })))
  }

  getAccessToken(): string | null {
    return localStorage.getItem('accessToken')
  }

  getRefreshToken(): string | null {
    return localStorage.getItem('refreshToken')
  }

  /**
   * Pulisce completamente la sessione: token, eventuali chiavi di
   * impersonificazione / contesto admin, e stato in memoria.
   */
  clearSession(): void {
    ;[
      'accessToken',
      'refreshToken',
      'wf_impersonator_token',
      'wf_impersonator_refresh',
      'wf_impersonating_name',
      'wf_admin_tenant',
    ].forEach(k => localStorage.removeItem(k))
    // Anche la selezione in memoria: il login dopo non deve ripartire dall'azienda di prima.
    this.selezione.clear()
    this.azienda.azzera()
    this.utente.set(null)
    this.isAuthenticated.set(false)
  }

  /**
   * Verifica che l'access token sia presente e NON scaduto (claim `exp`).
   * Decodifica best-effort: token malformato => considerato non valido.
   */
  isTokenValid(): boolean {
    const claim = this.claimDelToken()
    if (!claim) return false
    if (!claim.exp) return true // nessuna scadenza dichiarata
    // exp e' in secondi; piccolo margine (5s) per evitare race a cavallo della scadenza.
    return claim.exp * 1000 > Date.now() + 5000
  }
}
