import { HttpErrorResponse, HttpEvent, HttpInterceptorFn, HttpRequest } from '@angular/common/http'
import { inject } from '@angular/core'
import { Router } from '@angular/router'
import { Observable, throwError } from 'rxjs'
import { catchError, switchMap } from 'rxjs/operators'
import { AuthService } from '../services/auth.service'
import { ScritturaBloccataError, scriveDati } from './scrittura-bloccata.interceptor'
import { AdminTenantContextService } from '../services/admin-tenant-context.service'

/**
 * Auth Interceptor
 *
 * Allega il JWT alle richieste. Su 401 tenta UNA volta il refresh silenzioso
 * dell'access token (endpoint /auth/refresh) e ritenta la richiesta originale;
 * se il refresh fallisce (o manca il refresh token) pulisce la sessione e riporta
 * al login conservando l'URL di ritorno. Evita loop: gli endpoint pubblici e la
 * richiesta di refresh stessa non vengono intercettati per il retry.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const router = inject(Router)
  const authService = inject(AuthService)
  const tenantContext = inject(AdminTenantContextService)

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
    if (!url.startsWith('/login')) {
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
          // 503 VERIFICA_AZIENDA_NON_DISPONIBILE: il backend non ha potuto verificare l'azienda
          // (database). Il refresh token resta valido e la selezione pure: si riprova, niente
          // logout.
          // 429: limite di frequenza, non un refresh token invalido: stessa gestione, niente logout.
          if (
            erroreRefresh instanceof HttpErrorResponse &&
            (erroreRefresh.status === 503 || erroreRefresh.status === 429)
          ) {
            return throwError(() => erroreRefresh)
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
