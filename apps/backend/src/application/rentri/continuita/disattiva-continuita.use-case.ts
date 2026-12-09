import { ConflictException, Injectable } from '@nestjs/common'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { ContinuitaNonAttivaError } from './continuita-errori'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'

export interface DisattivaContinuitaInput {
  tenantId: string
  userId: string
  motivo?: string | null
}

/**
 * Spegne la continuita' (ADMIN). I FIR gia' emessi nel periodo restano cartacei (`firs.continuita_periodo_id`);
 * le emissioni successive tornano digitali. L'elenco di riallineamento nasce in K8a.
 */
@Injectable()
export class DisattivaContinuitaUseCase {
  constructor(
    private readonly periodi: PeriodiContinuitaRepository,
    private readonly attiva: ContinuitaAttivaService
  ) {}

  async execute(input: DisattivaContinuitaInput): Promise<PeriodoContinuita> {
    try {
      return await this.periodi.chiudi(input.tenantId, {
        chiusoDa: input.userId,
        motivo: input.motivo?.trim() || null,
      })
    } catch (errore) {
      if (errore instanceof ContinuitaNonAttivaError) {
        throw new ConflictException({ message: errore.message, error: errore.code })
      }
      throw errore
    } finally {
      this.attiva.invalida(input.tenantId)
    }
  }
}
