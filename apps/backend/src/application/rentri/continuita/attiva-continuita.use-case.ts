import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { ContinuitaGiaAttivaError } from './continuita-errori'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'
import { StatoEnteLettore, StatoEntePerServizio } from './stato-ente-lettore.port'

export const CODICE_MOTIVO_CONTINUITA_OBBLIGATORIO = 'MOTIVO_CONTINUITA_OBBLIGATORIO'
export const MOTIVO_PREDEFINITO_ENTE_GIU = 'Ente non disponibile, rilevato da WasteFlow'

export interface AttivaContinuitaInput {
  tenantId: string
  userId: string
  motivo?: string | null
}

/**
 * (regola del motivo: obbligatorio solo se FORMULARI e' OPERATIVO)
 * Accende la continuita' per un'azienda (ADMIN, piano §3.5). Il motivo e' facoltativo solo se l'ente risulta
 * non disponibile su un servizio che propone la continuita' (`formulari`, `ca-rentri`): con l'ente operativo
 * (comunicazione ufficiale di un disservizio) o di stato non noto va scritto, perche' e' l'evidenza del periodo.
 * Lo stato dell'ente per servizio viene copiato nel periodo.
 */
@Injectable()
export class AttivaContinuitaUseCase {
  private readonly logger = new Logger(AttivaContinuitaUseCase.name)

  constructor(
    private readonly periodi: PeriodiContinuitaRepository,
    private readonly stato: StatoEnteLettore,
    private readonly attiva: ContinuitaAttivaService
  ) {}

  async execute(input: AttivaContinuitaInput): Promise<PeriodoContinuita> {
    const stati = await this.leggiStato()
    const motivo = input.motivo?.trim() || null
    // §3.5: con l'ente operativo (es. comunicazione ufficiale di un disservizio) il motivo e' obbligatorio.
    // Con stato sconosciuto, lento o in ripresa non c'e' un ente «operativo» da contraddire: vale il ripiego.
    const enteOperativo = stati.FORMULARI === 'OPERATIVO'
    if (!motivo && enteOperativo) {
      throw new BadRequestException({
        message:
          'Indica il motivo: il RENTRI risulta operativo, quindi la continuità si accende ' +
          'solo con una ragione scritta (per esempio la comunicazione ufficiale di un disservizio).',
        error: CODICE_MOTIVO_CONTINUITA_OBBLIGATORIO,
      })
    }

    try {
      return await this.periodi.apri(input.tenantId, {
        apertoDa: input.userId,
        motivo: motivo ?? MOTIVO_PREDEFINITO_ENTE_GIU,
        statoEnte: { ...stati } as Record<string, string>,
      })
    } catch (errore) {
      if (errore instanceof ContinuitaGiaAttivaError) {
        throw new ConflictException({ message: errore.message, error: errore.code })
      }
      throw errore
    } finally {
      // Anche sul conflitto: se la cache diceva «non attiva» e invece lo e', va corretta.
      this.attiva.invalida(input.tenantId)
    }
  }

  /** Stato non leggibile = nessuna prova di indisponibilita': tutto sconosciuto, il motivo diventa obbligatorio. */
  private async leggiStato(): Promise<StatoEntePerServizio> {
    try {
      return await this.stato.leggiTutti()
    } catch (errore) {
      this.logger.warn(`Stato dell'ente non leggibile: ${(errore as Error).message}`)
      return {}
    }
  }
}
