import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  PeriodoContinuitaApertoError,
  TransizioneVoceNonAmmessaError,
  VoceInEsecuzioneError,
  VoceRiallineamentoNonTrovataError,
} from './riallineamento-errori'
import { RiallineamentiRepository, VoceRiallineamentoRiga } from './riallineamenti.repository'

function comeHttp(errore: unknown): never {
  if (errore instanceof VoceRiallineamentoNonTrovataError) {
    throw new NotFoundException({ message: errore.message, error: errore.code })
  }
  if (
    errore instanceof TransizioneVoceNonAmmessaError ||
    errore instanceof VoceInEsecuzioneError ||
    errore instanceof PeriodoContinuitaApertoError
  ) {
    throw new ConflictException({ message: errore.message, error: errore.code })
  }
  throw errore
}

export interface NonDovutaInput {
  tenantId: string
  userId: string
  voceId: string
  motivo: string
}

/** ADMIN: «la voce non e' dovuta», con motivo obbligatorio (audit nella stessa transaction). */
@Injectable()
export class SegnaVoceNonDovutaUseCase {
  constructor(private readonly repository: RiallineamentiRepository) {}

  async execute(input: NonDovutaInput): Promise<VoceRiallineamentoRiga> {
    const motivo = input.motivo?.trim() ?? ''
    if (motivo === '') {
      throw new BadRequestException({
        message: 'Il motivo è obbligatorio.',
        error: 'MOTIVO_RIALLINEAMENTO_OBBLIGATORIO',
      })
    }
    try {
      return await this.repository.segnaNonDovuta(
        input.tenantId,
        input.voceId,
        input.userId,
        motivo
      )
    } catch (errore) {
      return comeHttp(errore)
    }
  }
}

export interface RiprovaInput {
  tenantId: string
  userId: string
  voceId: string
}

/** «Riprova»: la voce in errore torna da fare, con i tentativi azzerati. */
@Injectable()
export class RiprovaVoceRiallineamentoUseCase {
  constructor(private readonly repository: RiallineamentiRepository) {}

  async execute(input: RiprovaInput): Promise<VoceRiallineamentoRiga> {
    try {
      return await this.repository.riprova(input.tenantId, input.voceId, input.userId)
    } catch (errore) {
      return comeHttp(errore)
    }
  }
}
