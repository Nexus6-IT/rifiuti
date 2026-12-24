import { Route, Routes } from '@angular/router'
import { moduloGuard } from '../../core/guards/modulo.guard'
import { superAdminGuard } from '../../core/guards/super-admin.guard'

export interface RottaReale {
  /** Con la barra iniziale, es. '/fir/:id'. */
  percorso: string
  moduli: string[]
  soloSuperAdmin: boolean
}

/** Tutte le rotte con un componente (il guscio escluso), anche quelle caricate in lazy. */
export async function rotteReali(
  elenco: Routes,
  prefisso = '',
  antenati: Route[] = []
): Promise<RottaReale[]> {
  const out: RottaReale[] = []
  for (const route of elenco) {
    const percorso = [prefisso, route.path ?? ''].filter(Boolean).join('/')
    const catena = [...antenati, route]
    if (route.loadComponent && percorso !== '') {
      const moduli = catena
        .filter(r => r.canActivate?.includes(moduloGuard))
        .flatMap(r => [r.data?.['modulo'] ?? []].flat() as string[])
      out.push({
        percorso: `/${percorso}`,
        moduli: [...new Set(moduli)],
        soloSuperAdmin: catena.some(r => r.canActivate?.includes(superAdminGuard)),
      })
    }
    const figli: Routes | undefined =
      route.children ??
      (route.loadChildren
        ? ((await (route.loadChildren as () => Promise<Routes>)()) as Routes)
        : undefined)
    if (figli) out.push(...(await rotteReali(figli, percorso, catena)))
  }
  return out
}
