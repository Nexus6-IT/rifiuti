import { Injectable } from '@nestjs/common'
import { inizioMeseDiRoma, meseItaliano } from '../../core/time/anno-italiano'
import { SQL_DATA_FIR, SQL_FIR_COMPIUTI, SQL_MESE_FIR } from '../analytics/popolazione-fir'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'

/** Conteggio dei formulari trasportati in un dato mese ('YYYY-MM'). */
export interface AndamentoMensileVoce {
  mese: string
  conteggio: number
}

export interface AndamentoMensileResult {
  mesi: AndamentoMensileVoce[]
}

/** Riga grezza restituita da `$queryRaw`. */
interface RigaGrezza {
  mese: Date
  conteggio: number
}

/**
 * «Un conteggio dice dove sei, una serie dice dove stai andando» (Task 4 del
 * piano cruscotto): formulari per mese negli ultimi dodici mesi, isolati per tenant.
 *
 * Il mese è quello del trasporto, e contano solo i FIR compiuti (v.
 * `popolazione-fir.ts`): un FIR importato oggi sta nel mese in cui è stato
 * trasportato, non in quello dell'import.
 *
 * Query aggregata via `$queryRaw` (`GROUP BY date_trunc('month', ...)`),
 * non un `findMany` di tutti i formulari dell'anno da contare in memoria:
 * dodici mesi di formulari di un tenant attivo sono tanti.
 *
 * NIENTE DIFESA IN PROFONDITÀ QUI (rilievo revisione finale, 2026-09-11):
 * `this.prisma.$queryRaw` usa il client NUDO, non `this.prisma.db` esteso
 * con `rlsExtension` — per disegno, non per svista. L'estensione intercetta
 * solo le operazioni del Prisma Client (`findMany`, `groupBy`, ...); una SQL
 * grezza le è invisibile per costruzione, indipendentemente da quale dei due
 * client la esegue. L'isolamento per tenant qui è SOLO il filtro esplicito
 * `tenant_id = ${tenantId}::uuid` nella query sotto.
 */
@Injectable()
export class RaccogliAndamentoMensileUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async raccogli(tenantId: string, oggi: Date = new Date()): Promise<AndamentoMensileResult> {
    const dataInizio = inizioMeseDiRoma(oggi, -11)

    const righe = await this.prisma.$queryRaw<RigaGrezza[]>`
      SELECT ${SQL_MESE_FIR} AS mese, COUNT(*)::int AS conteggio
      FROM firs
      WHERE tenant_id = ${tenantId}::uuid
        AND ${SQL_FIR_COMPIUTI}
        AND ${SQL_DATA_FIR} >= ${dataInizio}
      GROUP BY mese
      ORDER BY mese ASC
    `

    const conteggiPerMese = new Map(
      // `mese` è l'ora di parete di Roma: si legge con i campi UTC.
      righe.map(riga => [new Date(riga.mese).toISOString().slice(0, 7), Number(riga.conteggio)])
    )

    const mesi = this.costruisciChiaviMesi(oggi).map(chiave => ({
      mese: chiave,
      conteggio: conteggiPerMese.get(chiave) ?? 0,
    }))

    return { mesi }
  }

  /** Le 12 chiavi 'YYYY-MM', dalla più vecchia (11 mesi fa) alla più recente (mese di `oggi`). */
  private costruisciChiaviMesi(oggi: Date): string[] {
    return Array.from({ length: 12 }, (_, i) => meseItaliano(oggi, i - 11))
  }
}
