import { Injectable, signal } from '@angular/core'

/** Avviso «non salvato: la scheda è di un'altra azienda». Uno solo, anche con più richieste insieme. */
@Injectable({ providedIn: 'root' })
export class ScritturaBloccataService {
  readonly visibile = signal(false)

  mostra(): void {
    this.visibile.set(true)
  }

  chiudi(): void {
    this.visibile.set(false)
  }
}
