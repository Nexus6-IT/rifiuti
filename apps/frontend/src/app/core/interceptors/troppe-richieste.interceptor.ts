import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http'
import { inject } from '@angular/core'
import { catchError, throwError } from 'rxjs'
import { ToastService } from '../services/toast.service'
import { environment } from '../../../environments/environment'

export const MESSAGGIO_TROPPE_RICHIESTE = 'Troppe richieste: riprova fra qualche secondo'

/** Intervallo minimo fra due avvisi: una raffica di 429 produce un solo toast. */
export const INTERVALLO_AVVISO_TROPPE_RICHIESTE_MS = 10_000

let ultimoAvviso = Number.NEGATIVE_INFINITY

/** Solo per i test: azzera il tetto di un toast ogni 10 s. */
export function azzeraAvvisoTroppeRichieste(): void {
  ultimoAvviso = Number.NEGATIVE_INFINITY
}

/**
 * Su 429 dell'API (limite di frequenza) mostra un toast leggibile, al massimo uno ogni 10 secondi,
 * e RIPROPAGA l'errore: i componenti non devono scambiare un 429 per una lista vuota.
 */
export const troppeRichiesteInterceptor: HttpInterceptorFn = (req, next) => {
  const toast = inject(ToastService)
  return next(req).pipe(
    catchError((errore: unknown) => {
      if (
        errore instanceof HttpErrorResponse &&
        errore.status === 429 &&
        req.url.startsWith(environment.apiUrl)
      ) {
        const ora = Date.now()
        if (ora - ultimoAvviso >= INTERVALLO_AVVISO_TROPPE_RICHIESTE_MS) {
          ultimoAvviso = ora
          toast.warn(MESSAGGIO_TROPPE_RICHIESTE)
        }
      }
      return throwError(() => errore)
    })
  )
}
