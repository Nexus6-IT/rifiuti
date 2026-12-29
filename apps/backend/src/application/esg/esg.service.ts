import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { LoggerService } from '../../core/logger/logger.service'
import { co2FactorForCer } from './emission-factors'
import { SenzaPeso, leggiRifiuti, senzaPeso } from '../analytics/aggregazione-rifiuti'

export interface EsgReportRange {
  startDate?: Date
  endDate?: Date
}

export interface EsgCerBreakdown {
  cerCode: string
  recoveryKg: number
  awaitingKg: number
  disposalKg: number
  unclassifiedKg: number
  co2AvoidedKg: number
}

export interface EsgReport {
  period: { from: Date; to: Date } | null
  totals: {
    producedKg: number
    recoveryKg: number
    awaitingKg: number
    disposalKg: number
    unclassifiedKg: number
    /** Tasso di recupero/riciclo: recoveryKg / producedKg (0..1). */
    recyclingRate: number
  }
  /** FIR in unità senza peso (es. litri): non entrano nei kg. */
  senzaPeso: SenzaPeso
  /** kg deviati dalla discarica/smaltimento (= quota avviata a recupero). */
  landfillDivertedKg: number
  /** CO₂ equivalente evitata stimata (kg) — vedi emission-factors.ts. */
  co2AvoidedKg: number
  byCer: EsgCerBreakdown[]
}

/**
 * ESG Service — rendicontazione ambientale derivata dal dato RENTRI (FIR).
 *
 * Trasforma i FIR (letti con `leggiRifiuti`, le stesse regole del cruscotto) in
 * indicatori ESG: tasso di recupero, kg deviati da discarica e **CO₂ evitata**
 * stimata. È il differenziatore "ESG dal dato RENTRI": i dati sono già in casa,
 * qui vengono aggregati e convertiti.
 *
 * Tutte le query sono tenant-scoped.
 */
@Injectable()
export class EsgService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext(EsgService.name)
  }

  async getEnvironmentalReport(tenantId: string, range: EsgReportRange = {}): Promise<EsgReport> {
    const righe = await leggiRifiuti(this.prisma, tenantId, range)

    // Accumula per CER. Le righe senza peso non entrano nei kg: si dichiarano a parte.
    const vuoto = () => ({ recoveryKg: 0, awaitingKg: 0, disposalKg: 0, unclassifiedKg: 0 })
    const chiavi = {
      RECOVERY: 'recoveryKg',
      AWAITING: 'awaitingKg',
      DISPOSAL: 'disposalKg',
      UNCLASSIFIED: 'unclassifiedKg',
    } as const
    const perCer = new Map<string, ReturnType<typeof vuoto>>()
    const totali = vuoto()
    for (const riga of righe) {
      if (riga.kg === null) continue
      const voce = perCer.get(riga.cerCode) ?? vuoto()
      voce[chiavi[riga.esito]] += riga.kg
      totali[chiavi[riga.esito]] += riga.kg
      perCer.set(riga.cerCode, voce)
    }

    let co2AvoidedKg = 0
    const byCer: EsgCerBreakdown[] = []
    for (const [cerCode, voce] of perCer) {
      const cerCo2 = voce.recoveryKg * co2FactorForCer(cerCode)
      co2AvoidedKg += cerCo2
      byCer.push({ cerCode, ...voce, co2AvoidedKg: cerCo2 })
    }

    // Ordina per maggior CO₂ evitata (più rilevanti in cima).
    byCer.sort((a, b) => b.co2AvoidedKg - a.co2AvoidedKg)

    const producedKg =
      totali.recoveryKg + totali.awaitingKg + totali.disposalKg + totali.unclassifiedKg
    const recyclingRate = producedKg > 0 ? totali.recoveryKg / producedKg : 0

    return {
      period:
        range.startDate && range.endDate ? { from: range.startDate, to: range.endDate } : null,
      totals: { producedKg, ...totali, recyclingRate },
      senzaPeso: senzaPeso(righe),
      landfillDivertedKg: totali.recoveryKg,
      co2AvoidedKg,
      byCer,
    }
  }
}
