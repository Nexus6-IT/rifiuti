import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http'
import { inject } from '@angular/core'
import { catchError, throwError } from 'rxjs'
import { environment } from '../../../environments/environment'
import { ScritturaBloccataService } from '../services/scrittura-bloccata.service'

/** Codice dell'errore che riceve chi ha chiesto una scrittura fermata. */
const AZIENDA_CAMBIATA = 'AZIENDA_CAMBIATA'

/** Vero se l'errore e' di una scrittura fermata qui: un 403 che non riguarda i permessi. */
export const aziendaCambiata = (errore: unknown): boolean =>
  (errore as { error?: { error?: unknown } } | null)?.error?.error === AZIENDA_CAMBIATA

/** Scrittura non inviata: il token e' di un'altra azienda o di un altro utente. */
export class ScritturaBloccataError extends Error {
  constructor() {
    super('Scrittura non inviata: azienda o utente cambiati')
    this.name = 'ScritturaBloccataError'
  }
}

/**
 * Richieste che non portano dati della pagina in un'altra azienda. Le POST di sola lettura sono state
 * controllate una per una nel backend: una rotta nuova resta bloccata finche' non la si aggiunge.
 */
const ESCLUSE = [
  /^\/auth\//,
  /^\/(me|consultant)\/switch-tenant$/,
  // Fa parte del logout: toglie questo browser dagli avvisi.
  /^\/push\/sottoscrizione\/annulla$/,
  // Sola lettura: ricerche, anteprime, stampe.
  /\/ditte\/cerca$/,
  /\/legami-movimento\/proposta$/,
  /\/ritiri\/stampa-fir$/,
  /\/giri\/(proposta|valuta)$/,
  /\/variazioni-prezzi\/(istat\/)?anteprima$/,
  /\/export-contabile\/[^/]+\/mancanti$/,
  /\/audit\/(reconstruct|validate-chain)$/,
]

/** Vero se la richiesta scrive dati, quindi va fermata quando il token non e' quello della scheda. */
export function scriveDati(req: HttpRequest<unknown>): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return false
  if (req.method !== 'POST') return true
  const url = req.url.startsWith(environment.apiUrl)
    ? req.url.slice(environment.apiUrl.length)
    : req.url
  const percorso = url.split(/[?#]/)[0]
  return !ESCLUSE.some(r => r.test(percorso))
}

/**
 * Primo della catena: `authInterceptor` ferma la scrittura con `ScritturaBloccataError` (dopo che il
 * loading si e' chiuso), qui diventa un solo avviso e un errore per il chiamante, che libera il suo form.
 * Stando fuori dagli altri interceptor, nessuno di loro lo scambia per un proprio 403.
 */
export const scritturaBloccataInterceptor: HttpInterceptorFn = (req, next) => {
  const avviso = inject(ScritturaBloccataService)
  return next(req).pipe(
    catchError((errore: unknown) => {
      if (!(errore instanceof ScritturaBloccataError)) return throwError(() => errore)
      avviso.mostra()
      // 403 e non altro: con un 409 alcune pagine rileggono i dati, con 0 il server sembra irraggiungibile.
      return throwError(
        () =>
          new HttpErrorResponse({
            status: 403,
            statusText: 'Forbidden',
            url: req.url,
            error: {
              error: AZIENDA_CAMBIATA,
              message: "Non salvato: azienda o utente cambiati in un'altra scheda.",
            },
          })
      )
    })
  )
}
