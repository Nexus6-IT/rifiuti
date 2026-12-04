import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common'
import { DomainError } from '../../core/domain/errors'
import {
  CredenzialePersonaDatiNonValidiError,
  CredenzialePersonaDifformeError,
  CredenzialePersonaEnteNonRaggiungibileError,
  CredenzialePersonaGiaAttivaError,
  CredenzialePersonaInUsoError,
  CredenzialePersonaNonAttivaError,
  CredenzialePersonaNonTrovataError,
  CredenzialePersonaNonTrovataPressoEnteError,
  CredenzialePersonaRevocataError,
  CredenzialePersonaUtenteNonTrovatoError,
} from '../../application/rentri/errori-credenziali-persona'

/** Errori di dominio della credenziale per persona tradotti in HTTP, con messaggi senza id ne' codice fiscale. */
export async function comeHttpCredenziali<R>(fn: () => Promise<R>): Promise<R> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof HttpException) throw err
    if (
      err instanceof CredenzialePersonaNonTrovataError ||
      err instanceof CredenzialePersonaUtenteNonTrovatoError
    ) {
      throw new NotFoundException(err.message)
    }
    if (
      err instanceof CredenzialePersonaGiaAttivaError ||
      err instanceof CredenzialePersonaInUsoError ||
      err instanceof CredenzialePersonaRevocataError
    ) {
      throw new ConflictException({ message: err.message, error: err.code })
    }
    if (
      err instanceof CredenzialePersonaDifformeError ||
      err instanceof CredenzialePersonaNonAttivaError ||
      err instanceof CredenzialePersonaNonTrovataPressoEnteError
    ) {
      throw new UnprocessableEntityException({ message: err.message, error: err.code })
    }
    if (err instanceof CredenzialePersonaEnteNonRaggiungibileError) {
      throw new ServiceUnavailableException({ message: err.message, error: err.code })
    }
    if (err instanceof CredenzialePersonaDatiNonValidiError) {
      throw new BadRequestException(err.message)
    }
    if (err instanceof DomainError) throw new BadRequestException(err.message)
    throw err
  }
}
