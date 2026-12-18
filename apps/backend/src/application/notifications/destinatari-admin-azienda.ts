import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'

/**
 * Chi deve ricevere gli avvisi per gli amministratori di un'azienda (H5, G1 M2, pila 14). Solo indirizzi email,
 * ordinati e deduplicati: gli utenti con `users.role = ADMIN`, `tenant_id` = azienda e `disabilitato_il` nullo.
 *
 * Restano fuori, per decisione: il proprietario (`tenants.owner_user_id`) che non e' ADMIN di quell'azienda, i
 * consulenti (anche con un'associazione ADMIN valida), gli ADMIN dell'azienda madre, SUPER_ADMIN (ruolo di
 * piattaforma), gli OPERATOR, i disabilitati e gli indirizzi vuoti.
 *
 * Poiche' si leggono solo utenti dell'azienda stessa, la lettura passa dal client con RLS nel contesto
 * dell'azienda (nessun client di sistema): un utente di un'altra azienda non e' leggibile nemmeno per errore.
 */
@Injectable()
export class DestinatariAdminAziendaService {
  constructor(private readonly prisma: PrismaService) {}

  async emailAdmin(tenantId: string): Promise<string[]> {
    const utenti = await nelContestoTenant(
      tenantId,
      // `await` dentro il contesto: la PrismaPromise e' lazy e legge il tenant quando parte.
      async () =>
        await this.prisma.user.findMany({
          where: { tenantId, role: 'ADMIN', disabilitatoIl: null },
          select: { email: true },
        })
    )
    return [...new Set(utenti.map(u => u.email.trim()).filter(e => e !== ''))].sort()
  }
}
