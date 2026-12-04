import { normalizzaCodiceFiscaleSoggetto } from '../../domain/shared/codice-fiscale-soggetto'
import { FIR } from '../../domain/fir/aggregates/fir.aggregate'
import { IDestinatariSuccessiviRepository } from './destinatari-successivi.port'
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

/**
 * Il codice fiscale con cui interrogare l'ente (`identificativo_soggetto` e' un codice fiscale): quello del tenant, o la
 * partita IVA se l'azienda non ha un codice fiscale proprio (le societa' hanno i due valori uguali). Mai entrambi: un
 * identificativo non valido e' una richiesta non valida e ripetuta espone al ban (423).
 */
export async function codiceFiscaleDaInterrogare(
  prisma: Pick<PrismaService, 'tenant'>,
  tenantId: string
): Promise<string | null> {
  const tenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { codiceFiscale: true, partitaIva: true },
  })
  const v = [tenant?.codiceFiscale, tenant?.partitaIva].find(x => !!x && x.trim() !== '')
  return v ? normalizzaCodiceFiscaleSoggetto(v) : null
}

/**
 * `true` se l'azienda e' il destinatario CORRENTE del FIR: l'ultimo destinatario successivo non annullato (FIR in
 * viaggio P8, dopo un respingimento) se c'e', altrimenti quello di partenza. E' lui che chiude il ciclo con la copia;
 * il destinatario di partenza che ha respinto non la restituisce. Un successivo indicato solo col numero di iscrizione
 * (senza codice fiscale) non si riconosce qui: l'ente decide.
 */
export async function aziendaEDestinatarioCorrente(
  identificativiAzienda: readonly string[],
  fir: FIR,
  successivi: IDestinatariSuccessiviRepository
): Promise<boolean> {
  const attivi = (await successivi.elenca(fir.tenantId as string, fir.id)).filter(d => !d.annullato)
  const ultimo = attivi[attivi.length - 1]
  if (ultimo) return soggettoCoincide(identificativiAzienda, ultimo.codiceFiscale ?? undefined)
  return soggettoCoincide(
    identificativiAzienda,
    fir.destinatario?.codiceFiscale,
    fir.destinatario?.partitaIva
  )
}
