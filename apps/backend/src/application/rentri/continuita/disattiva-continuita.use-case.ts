import { ConflictException, Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../../core/monitoring/segnala-errore-job'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { ContinuitaNonAttivaError } from './continuita-errori'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'
import { CostruisciElencoUseCase } from './riallineamento/costruisci-elenco.use-case'

export interface DisattivaContinuitaInput {
  tenantId: string
  userId: string
  motivo?: string | null
}

/**
 * Spegne la continuita' (ADMIN). I FIR gia' emessi nel periodo restano cartacei (`firs.continuita_periodo_id`);
 * le emissioni successive tornano digitali. Alla chiusura nasce l'elenco di riallineamento (K8a): se la costruzione
 * fallisce la chiusura resta valida (e' gia' scritta) e l'elenco si ricostruisce dopo, senza doppioni.
 */
@Injectable()
export class DisattivaContinuitaUseCase {
  private readonly logger = new Logger(DisattivaContinuitaUseCase.name)

  constructor(
    private readonly periodi: PeriodiContinuitaRepository,
    private readonly attiva: ContinuitaAttivaService,
    private readonly elenco: CostruisciElencoUseCase
  ) {}

  async execute(input: DisattivaContinuitaInput): Promise<PeriodoContinuita> {
    try {
      const chiuso = await this.periodi.chiudi(input.tenantId, {
        chiusoDa: input.userId,
        motivo: input.motivo?.trim() || null,
      })
      // La cache prima dell'elenco: la costruzione puo' durare, il blocco delle rotte deve cadere subito.
      this.attiva.invalida(input.tenantId)
      await this.costruisciElenco(input.tenantId, chiuso)
      return chiuso
    } catch (errore) {
      if (errore instanceof ContinuitaNonAttivaError) {
        throw new ConflictException({ message: errore.message, error: errore.code })
      }
      throw errore
    } finally {
      this.attiva.invalida(input.tenantId)
    }
  }

  /** Un guasto qui non annulla la chiusura: l'elenco si ricostruisce (idempotente) al giro successivo. */
  private async costruisciElenco(tenantId: string, periodo: PeriodoContinuita): Promise<void> {
    try {
      await this.elenco.execute({ tenantId, periodoId: periodo.id })
    } catch (errore) {
      this.logger.error(
        `Elenco di riallineamento non costruito alla chiusura (periodo ${periodo.id}): si ricostruisce dopo`,
        errore instanceof Error ? errore.stack : String(errore)
      )
      segnalaErroreJob('costruisciElencoRiallineamento', errore, { tenantId })
    }
  }
}
