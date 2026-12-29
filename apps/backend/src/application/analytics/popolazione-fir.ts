/**
 * Quali FIR contano e in che data, per cruscotto ed ESG. Una sola definizione, così totali,
 * classifiche, quantità, andamento e previsione parlano degli stessi formulari.
 *
 * - Contano i FIR compiuti: niente bozze, attese del produttore e annullati (anche presso RENTRI).
 * - La data è la presa in carico, altrimenti `transport_date`, altrimenti `created_at`.
 *   `transport_date` è obbligatoria, quindi nei filtri Prisma il terzo caso non serve.
 *
 * Tipi: `presa_in_carico_il` è timestamptz, le altre due sono timestamp in UTC. In SQL la
 * conversione `AT TIME ZONE 'UTC'` evita che il risultato dipenda dal fuso della sessione.
 * I mesi sono quelli del calendario di Roma, come i periodi dell'ESG.
 */
import { Prisma } from '@prisma/client'
import { STATI_ESCLUSI } from '../dashboard/stati-andamento'

export interface IntervalloDataFir {
  gte?: Date
  lte?: Date
  lt?: Date
}

export function filtroDataFir(intervallo: IntervalloDataFir): Prisma.FIRWhereInput {
  return {
    OR: [{ presaInCaricoIl: intervallo }, { presaInCaricoIl: null, transportDate: intervallo }],
  }
}

/** Condizioni Prisma dei FIR che contano: si compone con `tenantId` e con `filtroDataFir`. */
export function filtroFirCompiuti(intervallo?: IntervalloDataFir): Prisma.FIRWhereInput {
  return {
    status: { notIn: STATI_ESCLUSI as Prisma.EnumFIRStatusFilter['notIn'] },
    AND: [
      { OR: [{ rentriStatoFormulario: null }, { rentriStatoFormulario: { not: 'Annullato' } }] },
      ...(intervallo ? [filtroDataFir(intervallo)] : []),
    ],
  }
}

/** La stessa data, per le query grezze. */
export const SQL_DATA_FIR = Prisma.sql`COALESCE(presa_in_carico_il AT TIME ZONE 'UTC', transport_date, created_at)`

/** Il mese di Roma di quella data: l'inizio del mese come ora di parete, da leggere in UTC. */
export const SQL_MESE_FIR = Prisma.sql`date_trunc('month', (${SQL_DATA_FIR} AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Rome')`

/** Lo stesso filtro di `filtroFirCompiuti`, per le query grezze. */
export const SQL_FIR_COMPIUTI = Prisma.sql`status::text <> ALL(${STATI_ESCLUSI}::text[])
  AND rentri_stato_formulario::text IS DISTINCT FROM 'Annullato'`
