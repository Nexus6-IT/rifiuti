import { SetMetadata } from '@nestjs/common'

export const BLOCCATO_IN_CONTINUITA = 'bloccatoInContinuita'

export interface OpzioniBloccatoInContinuita {
  /** Istruzione specifica per questa operazione, aggiunta al messaggio generico. */
  cosaFare?: string
}

/**
 * La rotta (o tutta la classe) chiama l'ente RENTRI o ne presuppone l'esito: con la continuita' accesa per
 * l'azienda risponde 409 `RENTRI_IN_CONTINUITA` con il messaggio che dice cosa fare (piano §4.2). Il metodo
 * prevale sulla classe. Il controllo lo fa `BloccatoInContinuitaInterceptor` (globale, dopo i guard e lo
 * switch di azienda); le aziende senza periodo aperto non vedono nessun cambiamento.
 */
export const BloccatoInContinuita = (cosaFare?: string) =>
  SetMetadata(BLOCCATO_IN_CONTINUITA, { cosaFare } satisfies OpzioniBloccatoInContinuita)
