import { Injectable, InjectionToken, NgZone, OnDestroy, inject } from '@angular/core'

/** `window.location`, sostituibile nei test: ricaricare davvero chiuderebbe Karma. */
export const POSIZIONE = new InjectionToken<Pick<Location, 'assign' | 'reload'>>('POSIZIONE', {
  providedIn: 'root',
  factory: () => window.location,
})

/** Oltre, la ricarica e' stata fermata: `beforeunload` parte subito, non dopo la risposta del server. */
export const ATTESA_RICARICA_MS = 3000

/**
 * Dice che la pagina si sta ricaricando perche' lo ha deciso l'app. Chi avvisa alla chiusura della
 * scheda qui deve tacere: token o azienda sono gia' cambiati, e chi annullasse resterebbe sui dati
 * dell'azienda di prima mentre le richieste vanno a quella nuova.
 */
@Injectable({ providedIn: 'root' })
export class RicaricaVoluta implements OnDestroy {
  inCorso = false
  private readonly zona = inject(NgZone)
  private timer?: ReturnType<typeof setTimeout>
  private readonly pagina = (e: PageTransitionEvent): void => {
    // Tornata dalla cache del browser: la pagina e' di nuovo in uso, com'era.
    if (e.persisted) this.finita()
  }

  constructor() {
    window.addEventListener('pageshow', this.pagina)
  }

  avvia(): void {
    this.inCorso = true
    clearTimeout(this.timer)
    this.timer = this.zona.runOutsideAngular(() =>
      setTimeout(() => this.finita(), ATTESA_RICARICA_MS)
    )
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer)
    window.removeEventListener('pageshow', this.pagina)
  }

  private finita(): void {
    clearTimeout(this.timer)
    this.inCorso = false
  }
}

/** Ricarica voluta dall'app: la pagina corrente, oppure `indirizzo` se indicato. */
export const RICARICA_PAGINA = new InjectionToken<(indirizzo?: string) => void>('RICARICA_PAGINA', {
  providedIn: 'root',
  factory: () => {
    const posizione = inject(POSIZIONE)
    const voluta = inject(RicaricaVoluta)
    return indirizzo => {
      voluta.avvia()
      if (indirizzo) posizione.assign(indirizzo)
      else posizione.reload()
    }
  },
})
