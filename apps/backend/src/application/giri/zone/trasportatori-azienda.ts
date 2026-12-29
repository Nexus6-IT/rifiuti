// Trasportatori «dell'azienda»: quelli con almeno un automezzo attivo più il principale (la ditta
// con la partita IVA dell'azienda, a cui vanno mezzi e autisti senza trasportatore).
import type { Prisma } from '@prisma/client'

type Tx = Prisma.TransactionClient

export interface TrasportatoreAzienda {
  id: string
  principale: boolean
  /** Sede da cui partono i mezzi: quella scelta, altrimenti la principale della ditta. */
  depositoSedeId: string
}

/** Va chiamata dentro una transazione nel contesto dell'azienda. Ordine per `id`. */
export async function trasportatoriDellAzienda(
  tx: Tx,
  tenantId: string
): Promise<TrasportatoreAzienda[]> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { partitaIva: true },
  })
  if (!tenant) return []
  const principale = await tx.trasportatore.findFirst({
    where: { tenantId, ditta: { partitaIva: tenant.partitaIva } },
    orderBy: { id: 'asc' },
    select: { id: true },
  })
  const righe = await tx.trasportatore.findMany({
    where: {
      tenantId,
      OR: [
        { automezzi: { some: { tenantId, attivo: true } } },
        ...(principale ? [{ id: principale.id }] : []),
      ],
    },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      sedeId: true,
      depositoSedeId: true,
      ditta: { select: { sedi: { where: { principale: true }, select: { id: true }, take: 1 } } },
    },
  })
  return righe.map(r => ({
    id: r.id,
    principale: r.id === principale?.id,
    // Ogni ditta ha una sede principale; in mancanza vale la sede del ruolo.
    depositoSedeId: r.depositoSedeId ?? r.ditta.sedi[0]?.id ?? r.sedeId,
  }))
}
