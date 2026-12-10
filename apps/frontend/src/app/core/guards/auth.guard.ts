import { inject } from '@angular/core'
import {
  Router,
  CanActivateFn,
  ActivatedRouteSnapshot,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router'
import { AuthService } from '../services/auth.service'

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
): boolean | UrlTree => {
  const authService = inject(AuthService)
  const router = inject(Router)

  // Token presente e NON scaduto → accesso consentito.
  if (authService.isTokenValid()) {
    return true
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
