/**
 * Lettura unica delle quantità di rifiuto per ESG e cruscotto, così a parità di periodo le due
 * pagine danno gli stessi numeri. Il MUD non passa da qui: ha le sue regole.
 *
 * - Bozze, FIR in attesa del produttore e annullati (anche presso RENTRI) sono esclusi.
 * - La data è quella del trasporto: la presa in carico, altrimenti `transport_date` (sui FIR
 *   importati è la data del formulario, sugli altri senza presa in carico quella di creazione).
 * - Le quantità sono in kg. Litri e altre unità senza peso si contano a parte, mai sommati.
 */
import { STATI_ESCLUSI } from '../dashboard/stati-andamento'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { tipoOperazioneFir } from './tipo-operazione-fir'

export interface PeriodoRifiuti {
  startDate?: Date
  endDate?: Date
}

export interface RigaRifiuti {
  cerCode: string
  esito: ReturnType<typeof tipoOperazioneFir>
  formulari: number
  /** Null quando l'unità non è un peso. */
  kg: number | null
  unita: string
}

/** FIR con quantità non sommabile: quanti sono e in quali unità. */
export interface SenzaPeso {
  formulari: number
  unita: string[]
}

const KG_PER_UNITA: Record<string, number> = { kg: 1, t: 1000, ton: 1000, tonnellate: 1000 }

export async function leggiRifiuti(
  prisma: PrismaService,
  tenantId: string,
  periodo: PeriodoRifiuti = {}
): Promise<RigaRifiuti[]> {
  const where: any = {
    tenantId,
    status: { notIn: STATI_ESCLUSI },
    AND: [
      { OR: [{ rentriStatoFormulario: null }, { rentriStatoFormulario: { not: 'Annullato' } }] },
    ],
  }
  if (periodo.startDate || periodo.endDate) {
    const intervallo = {
      ...(periodo.startDate ? { gte: periodo.startDate } : {}),
      ...(periodo.endDate ? { lte: periodo.endDate } : {}),
    }
    where.AND.push({
      OR: [{ presaInCaricoIl: intervallo }, { presaInCaricoIl: null, transportDate: intervallo }],
    })
  }

  const gruppi = await prisma.fIR.groupBy({
    by: ['cerCode', 'wasteOperationCode', 'unit'],
    where,
    _count: true,
    _sum: { quantity: true },
  })

  return gruppi.map((g: any) => {
    const unita = String(g.unit ?? '')
      .trim()
      .toLowerCase()
    const fattore = KG_PER_UNITA[unita]
    return {
      cerCode: g.cerCode,
      esito: tipoOperazioneFir(g),
      formulari: g._count,
      kg: fattore === undefined ? null : (Number(g._sum.quantity) || 0) * fattore,
      unita,
    }
  })
}

export function senzaPeso(righe: RigaRifiuti[]): SenzaPeso {
  const escluse = righe.filter(r => r.kg === null)
  return {
    formulari: escluse.reduce((n, r) => n + r.formulari, 0),
    unita: [...new Set(escluse.map(r => r.unita))].sort(),
  }
}
