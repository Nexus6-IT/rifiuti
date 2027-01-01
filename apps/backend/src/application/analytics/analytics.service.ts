import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { LoggerService } from '../../core/logger/logger.service'
import { inizioMeseDiRoma, meseItaliano } from '../../core/time/anno-italiano'
import {
  SQL_DATA_FIR,
  SQL_FIR_COMPIUTI,
  SQL_MESE_FIR,
  filtroDataFir,
  filtroFirCompiuti,
} from './popolazione-fir'
import { PeriodoRifiuti, SenzaPeso, leggiRifiuti, senzaPeso } from './aggregazione-rifiuti'
import { normalizzaRuoloFirma } from '../../infrastructure/signatures/signature-fir.repository'
import type { SignatureRole } from '../../domain/fir/digital-signature.vo'

/**
 * Analytics Service
 *
 * Calculates dashboard metrics for Italian waste management:
 * - FIR statistics and trends
 * - Waste type breakdown by CER code
 * - RENTRI sync status
 * - Signature completion metrics
 * - Environmental impact indicators
 * - Compliance scoring
 *
 * All metrics are tenant-scoped for multi-tenancy support.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext(AnalyticsService.name)
  }

  /**
   * Formulari compiuti del tenant (v. `popolazione-fir.ts`).
   */
  async getTotalFIRs(tenantId: string): Promise<number> {
    return await this.prisma.fIR.count({
      where: { tenantId, ...filtroFirCompiuti() },
    })
  }

  /**
   * Get FIRs grouped by status.
   *
   * Tutti gli stati. Con `intervallo` conta i FIR con la data (presa in carico, altrimenti
   * trasporto) fra `startDate` e `endDate`; senza, tutti i FIR del tenant.
   */
  async getFIRsByStatus(
    tenantId: string,
    intervallo?: { startDate: Date; endDate: Date }
  ): Promise<Record<string, number>> {
    const groups = await this.prisma.fIR.groupBy({
      by: ['status'],
      where: {
        tenantId,
        ...(intervallo
          ? filtroDataFir({ gte: intervallo.startDate, lte: intervallo.endDate })
          : {}),
      },
      _count: true,
    })

    const result: Record<string, number> = {}
    for (const group of groups) {
      result[group.status] = group._count
    }

    return result
  }

  /**
   * Get FIRs by time period
   */
  async getFIRsByPeriod(
    tenantId: string,
    startDate: Date,
    endDate: Date
  ): Promise<Array<{ date: Date; count: number }>> {
    const groups = await this.prisma.fIR.groupBy({
      by: ['createdAt'],
      where: {
        tenantId,
        createdAt: {
          gte: startDate,
          lte: endDate,
        },
      },
      _count: true,
    })

    return groups.map((g: { createdAt: Date; _count: number }) => ({
      date: g.createdAt,
      count: g._count,
    }))
  }

  /**
   * Rifiuti per codice CER, in kg (v. `leggiRifiuti`): `count` conta tutti i formulari del
   * codice, `totalQuantity` somma solo quelli con un peso.
   */
  async getWasteByCERCode(
    tenantId: string,
    periodo?: PeriodoRifiuti
  ): Promise<Array<{ cerCode: string; count: number; totalQuantity: number }>> {
    const perCer = new Map<string, { cerCode: string; count: number; totalQuantity: number }>()
    for (const riga of await leggiRifiuti(this.prisma, tenantId, periodo)) {
      const voce = perCer.get(riga.cerCode) ?? {
        cerCode: riga.cerCode,
        count: 0,
        totalQuantity: 0,
      }
      voce.count += riga.formulari
      voce.totalQuantity += riga.kg ?? 0
      perCer.set(riga.cerCode, voce)
    }
    return [...perCer.values()].sort((a, b) => b.totalQuantity - a.totalQuantity)
  }

  /**
   * Get total waste quantity, in kg
   */
  async getTotalWasteQuantity(tenantId: string, periodo?: PeriodoRifiuti): Promise<number> {
    const righe = await leggiRifiuti(this.prisma, tenantId, periodo)
    return righe.reduce((somma, r) => somma + (r.kg ?? 0), 0)
  }

  /**
   * Ripartizione per esito del codice R/D: recupero, in attesa di recupero (R12, R13),
   * smaltimento, non classificato. Le quantità sono in kg e il tasso di recupero è sul peso,
   * come nella pagina ESG.
   */
  async getWasteByDestination(
    tenantId: string,
    periodo?: PeriodoRifiuti
  ): Promise<{
    recovery: { count: number; quantity: number }
    awaiting: { count: number; quantity: number }
    disposal: { count: number; quantity: number }
    unclassified: { count: number; quantity: number }
    senzaPeso: SenzaPeso
    recyclingRate: number
  }> {
    const righe = await leggiRifiuti(this.prisma, tenantId, periodo)
    const recovery = { count: 0, quantity: 0 }
    const awaiting = { count: 0, quantity: 0 }
    const disposal = { count: 0, quantity: 0 }
    const unclassified = { count: 0, quantity: 0 }
    const lati = {
      RECOVERY: recovery,
      AWAITING: awaiting,
      DISPOSAL: disposal,
      UNCLASSIFIED: unclassified,
    }

    for (const riga of righe) {
      lati[riga.esito].count += riga.formulari
      lati[riga.esito].quantity += riga.kg ?? 0
    }

    const totale = recovery.quantity + awaiting.quantity + disposal.quantity + unclassified.quantity
    const recyclingRate = totale > 0 ? recovery.quantity / totale : 0

    return {
      recovery,
      awaiting,
      disposal,
      unclassified,
      senzaPeso: senzaPeso(righe),
      recyclingRate,
    }
  }

  /**
   * Get RENTRI sync success rate
   */
  async getRENTRISyncRate(tenantId: string): Promise<{
    total: number
    synced: number
    rate: number
  }> {
    const total = await this.prisma.fIR.count({
      where: {
        tenantId,
        status: 'COMPLETED',
      },
    })

    const synced = await this.prisma.fIR.count({
      where: {
        tenantId,
        status: 'COMPLETED',
        rentriSyncStatus: 'SYNCED',
      },
    })

    const rate = total > 0 ? synced / total : 0

    return { total, synced, rate }
  }

  /**
   * Get pending RENTRI syncs
   */
  async getPendingRENTRISyncs(tenantId: string): Promise<number> {
    return await this.prisma.fIR.count({
      where: {
        tenantId,
        status: 'COMPLETED',
        rentriSyncStatus: 'PENDING',
      },
    })
  }

  /**
   * Get failed RENTRI syncs
   */
  async getFailedRENTRISyncs(tenantId: string): Promise<number> {
    return await this.prisma.fIR.count({
      where: {
        tenantId,
        rentriSyncStatus: 'FAILED',
      },
    })
  }

  /**
   * Get signature completion rate
   */
  async getSignatureCompletionRate(tenantId: string): Promise<{
    total: number
    completed: number
    rate: number
  }> {
    const total = await this.prisma.fIR.count({
      where: { tenantId },
    })

    const completed = await this.prisma.fIR.count({
      where: {
        tenantId,
        status: 'COMPLETED',
      },
    })

    const rate = total > 0 ? parseFloat((completed / total).toFixed(3)) : 0

    return { total, completed, rate }
  }

  /**
   * Ore medie fra la PRIMA e l'ULTIMA firma dei FIR consegnati. Solo FIR firmati da almeno due
   * soggetti (le righe di `fir_signatures` sono immutabili: non esistono firme annullate o
   * sostituite); gli importati sono esclusi. Il ciclo di vita scrive `PRODUTTORE`, la firma
   * qualificata `PRODUCER` (e cosi' gli altri ruoli): sono lo stesso soggetto, che conta una volta
   * sola, con la sua prima firma. `null` = nessun FIR da cui misurarlo.
   */
  async getAverageSignatureTime(tenantId: string): Promise<number | null> {
    const firme = await this.prisma.fIRSignature.groupBy({
      by: ['firId', 'role'],
      where: {
        tenantId,
        fir: { status: { in: ['COMPLETED', 'SYNCED_TO_RENTRI'] }, importSource: null },
      },
      _min: { signedAt: true },
    })

    const perFir = new Map<string, Map<SignatureRole, number>>()
    for (const f of firme) {
      const soggetti = perFir.get(f.firId) ?? new Map<SignatureRole, number>()
      const soggetto = normalizzaRuoloFirma(f.role)
      const istante = f._min.signedAt!.getTime()
      soggetti.set(soggetto, Math.min(istante, soggetti.get(soggetto) ?? istante))
      perFir.set(f.firId, soggetti)
    }

    const ore = [...perFir.values()]
      .filter(soggetti => soggetti.size >= 2)
      .map(soggetti => {
        const istanti = [...soggetti.values()]
        return (Math.max(...istanti) - Math.min(...istanti)) / 3_600_000
      })

    if (ore.length === 0) return null

    return Math.round(ore.reduce((somma, o) => somma + o, 0) / ore.length)
  }

  /**
   * Calculate compliance score (0-1).
   * Senza il modulo `rentri` (`conRentri: false`) RENTRI non entra nel punteggio: le altre
   * componenti si ripesano in proporzione ai pesi di prima (0,4 e 0,2, somma 1) e
   * `rentriSyncRate` resta 0, senza leggere i FIR sincronizzati.
   */
  async getComplianceScore(
    tenantId: string,
    opzioni: { conRentri?: boolean } = {}
  ): Promise<{
    score: number
    level: 'EXCELLENT' | 'GOOD' | 'NEEDS_IMPROVEMENT' | 'CRITICAL'
    totalFIRs: number
    factors: {
      signatureCompletionRate: number
      rentriSyncRate: number
      overdueRate: number
    }
  }> {
    const conRentri = opzioni.conRentri ?? true
    const totalFIRs = await this.prisma.fIR.count({
      where: { tenantId },
    })

    const withSignatures = await this.prisma.fIR.count({
      where: {
        tenantId,
        status: 'COMPLETED',
      },
    })

    const syncedToRENTRI = conRentri
      ? await this.prisma.fIR.count({
          where: {
            tenantId,
            rentriSyncStatus: 'SYNCED',
          },
        })
      : 0

    // TODO: SIGNED_BY_PRODUCER and IN_TRANSIT don't exist in Prisma schema
    // Valid statuses are: DRAFT, AWAITING_PRODUCER, AWAITING_CARRIER, AWAITING_RECEIVER, COMPLETED, SYNCED_TO_RENTRI, CANCELLED
    const overdue = await this.prisma.fIR.count({
      where: {
        tenantId,
        status: { in: ['DRAFT', 'AWAITING_PRODUCER', 'AWAITING_CARRIER', 'AWAITING_RECEIVER'] },
        createdAt: {
          lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), // 7 days old
        },
      },
    })

    const signatureRate = totalFIRs > 0 ? withSignatures / totalFIRs : 0
    const syncRate = totalFIRs > 0 ? syncedToRENTRI / totalFIRs : 0
    const overdueRate = totalFIRs > 0 ? overdue / totalFIRs : 0

    // Weighted score: 40% signatures, 40% RENTRI sync, 20% timeliness
    const score = conRentri
      ? signatureRate * 0.4 + syncRate * 0.4 + (1 - overdueRate) * 0.2
      : signatureRate * (0.4 / 0.6) + (1 - overdueRate) * (0.2 / 0.6)

    let level: 'EXCELLENT' | 'GOOD' | 'NEEDS_IMPROVEMENT' | 'CRITICAL'
    if (score >= 0.9) level = 'EXCELLENT'
    else if (score >= 0.7) level = 'GOOD'
    else if (score >= 0.5) level = 'NEEDS_IMPROVEMENT'
    else level = 'CRITICAL'

    return {
      score,
      level,
      totalFIRs,
      factors: {
        signatureCompletionRate: signatureRate,
        rentriSyncRate: syncRate,
        overdueRate,
      },
    }
  }

  /**
   * Get overdue FIRs count
   */
  async getOverdueFIRs(tenantId: string): Promise<number> {
    // TODO: Use valid Prisma status values
    return await this.prisma.fIR.count({
      where: {
        tenantId,
        status: { in: ['DRAFT', 'AWAITING_PRODUCER', 'AWAITING_CARRIER', 'AWAITING_RECEIVER'] },
        createdAt: {
          lt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        },
      },
    })
  }

  /**
   * Calculate month-over-month growth
   */
  async getMonthOverMonthGrowth(
    tenantId: string,
    oggi: Date = new Date()
  ): Promise<{
    current: number
    previous: number
    percentage: number
  }> {
    const now = oggi
    // Mesi di Roma, come andamento e previsione.
    const inizioMese = (scarto: number) => inizioMeseDiRoma(now, scarto)
    const currentMonthStart = inizioMese(0)
    const previousMonthStart = inizioMese(-1)

    const current = await this.prisma.fIR.count({
      where: {
        tenantId,
        ...filtroFirCompiuti({ gte: currentMonthStart, lt: inizioMese(1) }),
      },
    })

    const previous = await this.prisma.fIR.count({
      where: {
        tenantId,
        ...filtroFirCompiuti({ gte: previousMonthStart, lt: currentMonthStart }),
      },
    })

    const percentage = previous > 0 ? (current - previous) / previous : 0

    return { current, previous, percentage }
  }

  /**
   * Previsione del volume del mese corrente (il «prossimo» dopo la serie): regressione lineare ai
   * minimi quadrati sui conteggi mensili degli ultimi 6 mesi COMPLETI (mesi di Roma, gli stessi di
   * `GET /dashboard/andamento`). Il mese in corso, parziale, non entra mai.
   *
   * - 0 mesi (nessun FIR nei 6 mesi completi): `null`;
   * - 1 o 2 mesi di serie: media arrotondata;
   * - 3 o piu': retta `y = a + b*x` su `x = 0..n-1`, previsione `max(0, round(a + b*n))`.
   *
   * Stessa base di `GET /dashboard/andamento` (v. `popolazione-fir.ts`). La serie parte dal primo mese con almeno un FIR compiuto; i mesi vuoti dopo di esso valgono 0.
   */
  async predictNextMonthVolume(tenantId: string, oggi: Date = new Date()): Promise<number | null> {
    const inizioMeseCorrente = inizioMeseDiRoma(oggi)
    const dataInizio = inizioMeseDiRoma(oggi, -6)

    const righe = await this.prisma.$queryRaw<Array<{ mese: Date; conteggio: number }>>`
      SELECT ${SQL_MESE_FIR} AS mese, COUNT(*)::int AS conteggio
      FROM firs
      WHERE tenant_id = ${tenantId}::uuid
        AND ${SQL_FIR_COMPIUTI}
        AND ${SQL_DATA_FIR} >= ${dataInizio}
        AND ${SQL_DATA_FIR} < ${inizioMeseCorrente}
      GROUP BY 1
    `

    // `mese` è l'ora di parete di Roma: si legge con i campi UTC.
    const chiave = (d: Date): string => d.toISOString().slice(0, 7)
    const perMese = new Map(righe.map(r => [chiave(new Date(r.mese)), Number(r.conteggio)]))

    const serie: number[] = []
    for (let i = 6; i >= 1; i--) {
      serie.push(perMese.get(meseItaliano(oggi, -i)) ?? 0)
    }
    const primo = serie.findIndex(c => c > 0)
    if (primo === -1) return null
    const y = serie.slice(primo)
    const n = y.length

    if (n < 3) return Math.round(y.reduce((a, b) => a + b, 0) / n)

    const mediaX = (n - 1) / 2
    const mediaY = y.reduce((a, b) => a + b, 0) / n
    let num = 0
    let den = 0
    y.forEach((v, x) => {
      num += (x - mediaX) * (v - mediaY)
      den += (x - mediaX) ** 2
    })
    const b = num / den
    const a = mediaY - b * mediaX
    return Math.max(0, Math.round(a + b * n))
  }

  /** Piu' frequenti per P. IVA del produttore, col nome dello snapshot piu' recente. */
  async getTopProducers(
    tenantId: string,
    limit: number
  ): Promise<Array<{ partitaIva: string; nome: string | null; count: number }>> {
    const groups = await this.prisma.fIR.groupBy({
      by: ['producerPartitaIva'],
      where: { tenantId, producerPartitaIva: { not: '' }, ...filtroFirCompiuti() },
      _count: true,
      orderBy: [{ _count: { producerPartitaIva: 'desc' } }, { producerPartitaIva: 'asc' }],
      take: limit,
    })
    const partiteIva = groups.map((g: { producerPartitaIva: string }) => g.producerPartitaIva)
    const nomi = new Map<string, string | null>()
    if (partiteIva.length > 0) {
      const righe = await this.prisma.$queryRaw<
        Array<{ partita_iva: string; nome: string | null }>
      >`
        SELECT DISTINCT ON (producer_partita_iva) producer_partita_iva AS partita_iva, producer_name AS nome
        FROM firs
        WHERE tenant_id = ${tenantId}::uuid AND producer_partita_iva = ANY(${partiteIva}::text[])
        ORDER BY producer_partita_iva, created_at DESC, id DESC
      `
      for (const r of righe) nomi.set(r.partita_iva, nomeOppureNull(r.nome))
    }

    return groups.map((g: { producerPartitaIva: string; _count: number }) => ({
      partitaIva: g.producerPartitaIva,
      nome: nomi.get(g.producerPartitaIva) ?? null,
      count: g._count,
    }))
  }

  /** Piu' frequenti per P. IVA del trasportatore, col nome dello snapshot piu' recente. */
  async getTopCarriers(
    tenantId: string,
    limit: number
  ): Promise<Array<{ partitaIva: string; nome: string | null; count: number }>> {
    const groups = await this.prisma.fIR.groupBy({
      by: ['carrierPartitaIva'],
      where: { tenantId, carrierPartitaIva: { not: '' }, ...filtroFirCompiuti() },
      _count: true,
      orderBy: [{ _count: { carrierPartitaIva: 'desc' } }, { carrierPartitaIva: 'asc' }],
      take: limit,
    })
    const partiteIva = groups.map((g: { carrierPartitaIva: string }) => g.carrierPartitaIva)
    const nomi = new Map<string, string | null>()
    if (partiteIva.length > 0) {
      const righe = await this.prisma.$queryRaw<
        Array<{ partita_iva: string; nome: string | null }>
      >`
        SELECT DISTINCT ON (carrier_partita_iva) carrier_partita_iva AS partita_iva, carrier_name AS nome
        FROM firs
        WHERE tenant_id = ${tenantId}::uuid AND carrier_partita_iva = ANY(${partiteIva}::text[])
        ORDER BY carrier_partita_iva, created_at DESC, id DESC
      `
      for (const r of righe) nomi.set(r.partita_iva, nomeOppureNull(r.nome))
    }

    return groups.map((g: { carrierPartitaIva: string; _count: number }) => ({
      partitaIva: g.carrierPartitaIva,
      nome: nomi.get(g.carrierPartitaIva) ?? null,
      count: g._count,
    }))
  }
}

/** Stringa vuota o di soli spazi: nessun nome. */
function nomeOppureNull(nome: string | null): string | null {
  const pulito = nome?.trim()
  return pulito ? pulito : null
}
