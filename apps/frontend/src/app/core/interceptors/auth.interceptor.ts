import { HttpErrorResponse, HttpEvent, HttpInterceptorFn, HttpRequest } from '@angular/common/http'
import { inject } from '@angular/core'
import { Router } from '@angular/router'
import { Observable, throwError } from 'rxjs'
import { catchError, switchMap } from 'rxjs/operators'
import { AuthService, sessioneRifiutata } from '../services/auth.service'
import { ScritturaBloccataError, scriveDati } from './scrittura-bloccata.interceptor'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'

/** Pagine che si leggono senza sessione (vedi app.routes.ts): se finisce, non si lasciano. */
const PAGINA_PUBBLICA = /^\/(login|auth\/callback|verify|legal|richiedi-accesso|signup)(?=[/?#]|$)/

/**
 * Errore del rinnovo da passare a chi ha fatto la richiesta. Uno stato che non parla di un guasto
 * (404, 409...) la pagina lo leggerebbe come risposta sua, per esempio «non trovato»: diventa 503.
 */
function erroreDiServizio(errore: unknown): unknown {
  const { status, url } = errore instanceof HttpErrorResponse ? errore : { status: null, url: null }
  if (status === 0 || status === 429 || (status ?? 0) >= 500) return errore
  return new HttpErrorResponse({
    status: 503,
    statusText: 'Rinnovo della sessione non riuscito',
    url: url ?? undefined,
  })
}

/**
 * Auth Interceptor
 *
 * Allega il JWT alle richieste. Su 401 tenta UNA volta il refresh silenzioso
 * dell'access token (endpoint /auth/refresh) e ritenta la richiesta originale;
 * se il backend rifiuta il refresh (o manca il refresh token) pulisce la sessione e riporta
 * al login conservando l'URL di ritorno. Evita loop: gli endpoint pubblici e la
 * richiesta di refresh stessa non vengono intercettati per il retry.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const publicEndpoints = [
    '/auth/spid',
    '/auth/callback',
    '/auth/refresh',
    '/health',
    '/auth/access-request',
  ]
  // Verifica pubblica delle firme (QR del PDF): anonima, niente token ne' refresh.
  // Match esatto su `/fir/<id>/verify` (non `/verify-url`, che e' autenticato).
  const isVerificaPubblica = /\/fir\/[^/?#]+\/verify(?:[?#]|$)/.test(req.url)
  const isPublicEndpoint =
    isVerificaPubblica || publicEndpoints.some(endpoint => req.url.includes(endpoint))

  if (isPublicEndpoint) {
    return next(req)
  }

  // Solo qui: il rinnovo all'avvio parte mentre AuthService si sta ancora costruendo, e chiederlo
  // prima darebbe una dipendenza circolare.
  const router = inject(Router)
  const authService = inject(AuthService)
  const tenantContext = inject(AdminTenantContextService)

  const withToken = (request: HttpRequest<unknown>, token: string | null): HttpRequest<unknown> =>
    token ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : request

  const accessToken = localStorage.getItem('accessToken')

  const redirectToLogin = (): void => {
    authService.clearSession()
    // Anche la selezione dell'azienda in memoria: un refresh rifiutato perché l'azienda scelta
    // non è più accessibile (403 AZIENDA_SELEZIONATA_NON_ACCESSIBILE) non deve ripartire da lì.
    tenantContext.clear()
    // Durante l'apertura di una pagina (authGuard aspetta il ruolo) `router.url` e' ancora la precedente.
    const url = router.getCurrentNavigation?.()?.extractedUrl.toString() ?? router.url
    if (!PAGINA_PUBBLICA.test(url)) {
      const returnUrl = url && url !== '/' ? url : undefined
      router.navigate(['/login'], returnUrl ? { queryParams: { returnUrl } } : {})
    }
  }

  // A ogni invio, anche al ritento: un'altra scheda puo' aver cambiato azienda o utente nel frattempo.
  const invia = (token: string | null): Observable<HttpEvent<unknown>> =>
    !authService.eDellaScheda(token) && scriveDati(req)
      ? throwError(() => new ScritturaBloccataError())
      : next(withToken(req, token))

  return invia(accessToken).pipe(
    catchError((error: HttpErrorResponse) => {
      if (error.status !== 401) {
        return throwError(() => error)
      }

      // Nessun refresh token → non si può rinnovare: sessione terminata.
      if (!authService.getRefreshToken()) {
        redirectToLogin()
        return throwError(() => error)
      }

      // Tenta il refresh UNA volta e ritenta la richiesta originale col nuovo token.
      return authService.refreshAccessToken().pipe(
        // Prima del ritento: qui arrivano solo gli errori del rinnovo, non quelli della richiesta.
        catchError((erroreRefresh: unknown) => {
          if (!sessioneRifiutata(erroreRefresh)) {
            return throwError(() => erroreDiServizio(erroreRefresh))
          }
          // Refresh fallito/revocato: logout pulito.
          redirectToLogin()
          return throwError(() => error)
        }),
        switchMap(newToken =>
          invia(newToken).pipe(
            catchError((erroreRitento: unknown) => {
              // Rifiutato anche il token appena emesso: sessione superata da un altro accesso.
              if (erroreRitento instanceof HttpErrorResponse && erroreRitento.status === 401) {
                redirectToLogin()
              }
              return throwError(() => erroreRitento)
            })
          )
        )
      )
    })
  )
}
