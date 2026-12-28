import { CanDeactivateFn } from '@angular/router'

/** Pagina che può perdere un lavoro in corso: decide lei se si può uscire, anche chiedendolo. */
export interface ConConfermaUscita {
  puoUscire(): boolean | Promise<boolean>
}

/** Vale per i cambi di pagina nell'app; chiusura e ricarica restano a `beforeunload`. */
export const confermaUscitaGuard: CanDeactivateFn<ConConfermaUscita> = pagina => pagina.puoUscire()
