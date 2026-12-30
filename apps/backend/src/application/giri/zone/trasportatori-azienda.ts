// Trasportatori «dell'azienda»: quelli con almeno un automezzo attivo più il principale (la ditta
// con la partita IVA dell'azienda, a cui vanno mezzi e autisti senza trasportatore).
import { Prisma } from '@prisma/client'

type Tx = Prisma.TransactionClient

export interface TrasportatoreAzienda {
  id: string
  principale: boolean
  /** Sede da cui partono i mezzi: quella scelta, altrimenti la principale della ditta. */
  depositoSedeId: string
}

/**
 * La stessa regola in SQL, per i job che leggono tutte le aziende insieme: vera se la sede `s`
 * (`sedi_ditte`) e' il deposito in uso di un trasportatore della sua azienda. Se cambia
 * `trasportatoriDellAzienda` cambia anche questa.
 */
export const DEPOSITO_IN_USO = Prisma.sql`EXISTS (
  SELECT 1 FROM trasportatori t
  WHERE t.tenant_id = s.tenant_id
    AND s.id = COALESCE(
      t.deposito_sede_id,
      (SELECT p.id FROM sedi_ditte p
        WHERE p.ditta_id = t.ditta_id AND p.tenant_id = t.tenant_id AND p.principale LIMIT 1),
      t.sede_id)
    AND (
      EXISTS (SELECT 1 FROM automezzi a
        WHERE a.trasportatore_id = t.id AND a.tenant_id = t.tenant_id AND a.attivo)
      OR t.id = (SELECT t2.id FROM trasportatori t2
        JOIN ditte d2 ON d2.id = t2.ditta_id AND d2.tenant_id = t2.tenant_id
        JOIN tenants n ON n.id = t2.tenant_id AND n.partita_iva = d2.partita_iva
        WHERE t2.tenant_id = s.tenant_id
        ORDER BY t2.id LIMIT 1)))`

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
