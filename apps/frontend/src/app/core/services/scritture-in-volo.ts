import { Injectable } from '@angular/core'

/** Quante scritture HTTP sono partite e non ancora concluse: ricaricando andrebbero perse. */
@Injectable({ providedIn: 'root' })
export class ScrittureInVolo {
  quante = 0
}
