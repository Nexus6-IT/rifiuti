import { inject } from '@angular/core'
import {
  Router,
  CanActivateFn,
  ActivatedRouteSnapshot,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router'
import { Observable, catchError, map, of, timeout } from 'rxjs'
import { AuthService } from '../services/auth.service'

/** Attesa massima del ruolo prima di aprire comunque la pagina. */
const ATTESA_RUOLO_MS = 5000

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
): boolean | UrlTree | Observable<boolean> => {
  const authService = inject(AuthService)
  const router = inject(Router)

  // Token presente e NON scaduto → accesso consentito.
  if (authService.isTokenValid()) {
    // Le pagine decidono all'apertura che cosa mostrare e caricare: serve il ruolo nell'azienda attiva.
    // Se non arriva la pagina si apre senza azioni riservate, l'autorita' resta il backend.
    if (authService.ruoloDiCasa() === 'SUPER_ADMIN') return true
    return authService.caricaRuolo().pipe(
      timeout(ATTESA_RUOLO_MS),
      catchError(() => of(null)),
      map(() => true)
    )
  }

  // Sessione assente o scaduta: pulizia + redirect alla login con returnUrl.
  authService.clearSession()
  const returnUrl = state.url
  return router.createUrlTree(['/login'], {
    queryParams: { returnUrl },
  })
}

/**
 * Legacy class-based guard (kept for backward compatibility)
 * Note: This is exported for legacy code but should not be used in new code
 * @deprecated Use authGuard functional guard instead
 */
export const AuthGuard = authGuard
