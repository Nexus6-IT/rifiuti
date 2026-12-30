import { Injectable, InjectionToken, inject } from '@angular/core'

/** `window.location`, sostituibile nei test: ricaricare davvero chiuderebbe Karma. */
export const POSIZIONE = new InjectionToken<Pick<Location, 'assign' | 'reload'>>('POSIZIONE', {
  providedIn: 'root',
  factory: () => window.location,
})

/**
 * Dice che la pagina si sta ricaricando perche' lo ha deciso l'app. Chi avvisa alla chiusura della
 * scheda qui deve tacere: token o azienda sono gia' cambiati, e chi annullasse resterebbe sui dati
 * dell'azienda di prima mentre le richieste vanno a quella nuova.
 */
@Injectable({ providedIn: 'root' })
export class RicaricaVoluta {
  inCorso = false
}

/** Ricarica voluta dall'app: la pagina corrente, oppure `indirizzo` se indicato. */
export const RICARICA_PAGINA = new InjectionToken<(indirizzo?: string) => void>('RICARICA_PAGINA', {
  providedIn: 'root',
  factory: () => {
    const posizione = inject(POSIZIONE)
    const voluta = inject(RicaricaVoluta)
    return indirizzo => {
      voluta.inCorso = true
      if (indirizzo) posizione.assign(indirizzo)
      else posizione.reload()
    }
  },
})
