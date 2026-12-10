import { Injectable } from '@nestjs/common'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'
import { associazioniValideDellAzienda } from '../../api/me/ruolo-effettivo.service'

/**
 * Chi deve ricevere gli avvisi per gli amministratori di un'azienda (H5, G1 M2). Solo indirizzi email,
 * ordinati e deduplicati:
 *  - gli ADMIN dell'azienda (`users.role = ADMIN`, `tenant_id` = azienda);
 *  - il proprietario (`tenants.owner_user_id`), anche se il suo utente sta in un'altra azienda o non e' ADMIN;
 *  - gli ADMIN da associazione consulente valida (attiva, non scaduta, ruolo `ADMIN`).
 * Gli utenti disabilitati (`disabilitato_il` valorizzato) non ricevono mai nulla. SUPER_ADMIN e' un ruolo di
 * piattaforma: non e' un destinatario (se non e' anche proprietario o consulente ADMIN).
 *
 * Le letture attraversano le aziende (utente proprietario e consulenti stanno altrove): client di sistema,
 * che qui restituisce solo email, mai altri dati.
 */
@Injectable()
export class DestinatariAdminAziendaService {
  constructor(private readonly sistema: PrismaSistemaService) {}

  async emailAdmin(tenantId: string): Promise<string[]> {
    const [azienda, associazioni] = await Promise.all([
      this.sistema.tenant.findUnique({ where: { id: tenantId }, select: { ownerUserId: true } }),
      this.sistema.consultantTenantAssociation.findMany({
        where: { ...associazioniValideDellAzienda(tenantId), role: { name: 'ADMIN' } },
        select: { consultantUserId: true },
      }),
    ])
    const idEsterni = [
      ...(azienda?.ownerUserId ? [azienda.ownerUserId] : []),
      ...associazioni.map(a => a.consultantUserId),
    ]
    const utenti = await this.sistema.user.findMany({
      where: {
        disabilitatoIl: null,
        OR: [
          { tenantId, role: 'ADMIN' },
          ...(idEsterni.length > 0 ? [{ id: { in: idEsterni } }] : []),
        ],
      },
      select: { email: true },
    })
    return [...new Set(utenti.map(u => u.email.trim()).filter(e => e !== ''))].sort()
  }
}
