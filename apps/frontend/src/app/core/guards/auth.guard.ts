import { inject } from '@angular/core'
import {
  Router,
  CanActivateFn,
  ActivatedRouteSnapshot,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router'
import { Observable, catchError, map, of, switchMap, timeout } from 'rxjs'
import { AuthService, sessioneRifiutata } from '../services/auth.service'

/** Attesa massima del rinnovo, e poi del ruolo, prima di aprire comunque la pagina. */
const ATTESA_MS = 5000

/**
 * Auth Guard
 *
 * Protects routes that require authentication.
 * Redirects to login page if user is not authenticated.
 *
 * Usage in routes:
 * {
 *   path: 'dashboard',
 *   component: DashboardComponent,
 *   canActivate: [authGuard]
 * }
 */
export const authGuard: CanActivateFn = (
  route: ActivatedRouteSnapshot,
  state: RouterStateSnapshot
): boolean | UrlTree | Observable<boolean | UrlTree> => {
  const authService = inject(AuthService)
  const router = inject(Router)

  // Le pagine decidono all'apertura che cosa mostrare e caricare: serve il ruolo nell'azienda attiva.
  // Se non arriva la pagina si apre senza azioni riservate, l'autorita' resta il backend.
  const apri = (): Observable<boolean> =>
    authService.ruoloDiCasa() === 'SUPER_ADMIN'
      ? of(true)
      : authService.caricaRuolo().pipe(
          timeout(ATTESA_MS),
          catchError(() => of(null)),
          map(() => true)
        )

  // Sessione finita: pulizia + redirect alla login con returnUrl.
  const vaiAlLogin = (): UrlTree => {
    authService.clearSession()
    return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } })
  }

  if (authService.isTokenValid()) {
    return authService.ruoloDiCasa() === 'SUPER_ADMIN' ? true : apri()
  }
  if (!authService.getRefreshToken()) return vaiAlLogin()

  // Token scaduto: si va al login solo se il backend rifiuta il rinnovo. Se non risponde la pagina si
  // apre senza dati ne' azioni riservate e la sessione resta: l'avviso del layout permette di
  // riprovare, e il rinnovo si ritenta alla richiesta dopo.
  return authService.refreshAccessToken().pipe(
    timeout({ first: ATTESA_MS, with: () => of(null) }),
    switchMap(token => (token ? apri() : of(true))),
    catchError((errore: unknown) => of(sessioneRifiutata(errore) ? vaiAlLogin() : true))
  )
}

/**
 * Legacy class-based guard (kept for backward compatibility)
 * Note: This is exported for legacy code but should not be used in new code
 * @deprecated Use authGuard functional guard instead
 */
export const AuthGuard = authGuard
