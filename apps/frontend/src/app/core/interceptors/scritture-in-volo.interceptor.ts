import { HttpInterceptorFn } from '@angular/common/http'
import { inject } from '@angular/core'
import { defer, finalize } from 'rxjs'
import { ScrittureInVolo } from '../services/scritture-in-volo'
import { scriveDati } from './scrittura-bloccata.interceptor'

/** Conta le sole scritture, dalla partenza alla fine (risposta, errore o annullamento). */
export const scrittureInVoloInterceptor: HttpInterceptorFn = (req, next) => {
  if (!scriveDati(req)) return next(req)
  const scritture = inject(ScrittureInVolo)
  return defer(() => {
    scritture.quante++
    return next(req).pipe(finalize(() => scritture.quante--))
  })
}
