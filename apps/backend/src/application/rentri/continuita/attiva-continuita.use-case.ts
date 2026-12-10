import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common'
import { ContinuitaAttivaService } from './continuita-attiva.service'
import { ContinuitaGiaAttivaError } from './continuita-errori'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'
import { StatoEnteLettore, StatoEntePerServizio } from './stato-ente-lettore.port'

export const CODICE_MOTIVO_CONTINUITA_OBBLIGATORIO = 'MOTIVO_CONTINUITA_OBBLIGATORIO'
/** Servizi per cui, se `NON_DISPONIBILE`, si propone la continuita' (§3.4). */
const SERVIZI_CHE_ESONERANO = ['FORMULARI', 'CA_RENTRI'] as const

export interface AttivaContinuitaInput {
  tenantId: string
  userId: string
  motivo?: string | null
}

/**
 * Accende la continuita' per un'azienda (ADMIN, piano §3.5). Il motivo e' facoltativo SOLO se FORMULARI o CA_RENTRI
 * risultano `NON_DISPONIBILE` (§3.4): in ogni altro stato (operativo, lento, in ripresa, sconosciuto, illeggibile)
 * va scritto, perche' e' l'evidenza del periodo. Il ripiego cita servizio, stato letto e ora: mai «rilevato» se
 * lo stato non lo e'. Lo stato dell'ente per servizio viene copiato nel periodo.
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
    const giu = SERVIZI_CHE_ESONERANO.filter(s => stati[s]?.stato === 'NON_DISPONIBILE')
    if (!motivo && giu.length === 0) {
      throw new BadRequestException({
        message:
          'Indica il motivo: nessun servizio del RENTRI risulta non disponibile secondo le verifiche di ' +
          'WasteFlow, quindi la continuità si accende solo con una ragione scritta (per esempio la ' +
          "comunicazione ufficiale di un disservizio dell'ente).",
        error: CODICE_MOTIVO_CONTINUITA_OBBLIGATORIO,
      })
    }

    try {
      return await this.periodi.apri(input.tenantId, {
        apertoDa: input.userId,
        motivo: motivo ?? this.ripiego(giu, stati),
        statoEnte: Object.fromEntries(
          Object.entries(stati).map(([k, v]) => [k, v?.stato ?? 'SCONOSCIUTO'])
        ),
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

  /** «Servizio FORMULARI non disponibile secondo le verifiche di WasteFlow dalle HH:MM» (ora italiana). */
  private ripiego(giu: readonly string[], stati: StatoEntePerServizio): string {
    const dal = giu
      .map(s => stati[s as keyof StatoEntePerServizio]?.dal)
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0]
    const ora = dal
      ? ` dalle ${new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' }).format(dal)}`
      : ''
    const nomi = giu.join(' e ')
    return `Servizio ${nomi} non disponibile secondo le verifiche di WasteFlow${ora}`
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
