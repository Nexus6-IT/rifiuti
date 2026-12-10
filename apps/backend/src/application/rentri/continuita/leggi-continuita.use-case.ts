import { Injectable } from '@nestjs/common'
import { PeriodiContinuitaRepository, PeriodoContinuita } from './periodi-continuita.repository'

export interface StatoContinuita {
  /** Il periodo in corso, o null. */
  periodoAperto: PeriodoContinuita | null
  /** Gli ultimi periodi, dal piu' recente (quello aperto compreso). */
  ultimiPeriodi: PeriodoContinuita[]
}

const ULTIMI_PERIODI = 10

/** `GET /rentri/continuita`: lettura fresca dal database (la cache breve serve ai blocchi, non alla pagina). */
@Injectable()
export class LeggiContinuitaUseCase {
  constructor(private readonly periodi: PeriodiContinuitaRepository) {}

  async execute(tenantId: string): Promise<StatoContinuita> {
    const ultimiPeriodi = await this.periodi.elenca(tenantId, ULTIMI_PERIODI)
    return { periodoAperto: ultimiPeriodi.find(p => p.chiusoIl === null) ?? null, ultimiPeriodi }
  }
}
