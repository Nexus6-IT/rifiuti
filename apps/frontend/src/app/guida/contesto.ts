import { Injectable, inject } from '@angular/core'
import { AdminTenantContextService } from '../core/services/admin-tenant-context.service'
import { AuthService } from '../core/services/auth.service'
import { FeatureFlagsService } from '../core/services/feature-flags.service'
import { RuoloGuida } from './modello'

export interface Identita {
  utente: string
  azienda: string
}

/** Azienda scritta nel token di accesso; null se manca o il token non si legge. */
function aziendaDelToken(token: string | null): string | null {
  try {
    const payload = token?.split('.')[1]
    if (!payload) return null
    const dati = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      tenantId?: unknown
    }
    return typeof dati.tenantId === 'string' ? dati.tenantId : null
  } catch {
    return null
  }
}

/** Cio' che la guida chiede all'app: ruolo, moduli e identita'. */
@Injectable({ providedIn: 'root' })
export class GuidaContesto {
  private readonly auth = inject(AuthService)
  private readonly ff = inject(FeatureFlagsService)
  private readonly aziende = inject(AdminTenantContextService)

  ruolo(): RuoloGuida | null {
    return (this.auth.currentUser()?.role as RuoloGuida | undefined) ?? null
  }

  /** Stessa regola di `moduloGuard`: il SUPER_ADMIN senza azienda scelta vede tutto. */
  haModulo(chiave: string): boolean {
    if (this.ruolo() === 'SUPER_ADMIN' && !this.aziende.hasSelection()) return true
    return this.ff.has(chiave)
  }

  /** Cambia quando arrivano (o cambiano) i moduli: chi filtra le schede si rivaluta. */
  moduli(): string {
    return this.ff.features().join()
  }

  identita(): Identita | null {
    const utente = this.auth.currentUser()?.id
    if (!utente) return null
    const azienda =
      this.aziende.selectedTenantId() ?? aziendaDelToken(this.auth.getAccessToken()) ?? 'primaria'
    return { utente, azienda }
  }

  animazioniRidotte(): boolean {
    return (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  }
}
