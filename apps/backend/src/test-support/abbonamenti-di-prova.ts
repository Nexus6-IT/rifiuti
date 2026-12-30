import { ContrattoGruppoService } from '../application/billing/contratto-gruppo.service'
import { SubscriptionEnforcementService } from '../application/billing/subscription-enforcement.service'
import type { PrismaService } from '../infrastructure/persistence/prisma.service'

/** Limiti di piano veri su un Postgres di prova, con la fatturazione accesa. */
export const abbonamentiDiProva = (prisma: PrismaService) =>
  new SubscriptionEnforcementService(prisma, new ContrattoGruppoService(prisma), {
    isEnabled: true,
  } as never)
