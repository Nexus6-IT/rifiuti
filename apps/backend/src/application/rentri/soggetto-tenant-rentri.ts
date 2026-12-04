import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'

/**
 * Gli identificativi con cui l'azienda compare presso l'ente: codice fiscale e partita IVA, normalizzati. Servono
 * a riconoscere l'azienda fra i soggetti di un FIR o di una copia (l'ente li indica per codice fiscale).
 */
export async function identificativiTenant(
  prisma: Pick<PrismaService, 'tenant'>,
  tenantId: string
): Promise<string[]> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { codiceFiscale: true, partitaIva: true },
  })
  const ids = [tenant?.codiceFiscale, tenant?.partitaIva]
    .filter((v): v is string => !!v && v.trim() !== '')
    .map(v => normalizzaCodiceFiscaleSoggetto(v))
    .filter(v => v.length > 0)
  return [...new Set(ids)]
}

/** `true` se uno degli identificativi del soggetto e' fra quelli dell'azienda. */
export function soggettoCoincide(
  identificativiAzienda: readonly string[],
  ...valori: (string | null | undefined)[]
): boolean {
  return valori.some(
    v =>
      !!v && v.trim() !== '' && identificativiAzienda.includes(normalizzaCodiceFiscaleSoggetto(v))
  )
}
