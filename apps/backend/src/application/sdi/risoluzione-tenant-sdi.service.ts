import { Injectable } from '@nestjs/common'
import type { AmbienteSdi, CodiceProviderSdi } from '../../domain/fatturazione/sdi/codici'
import { PrismaSistemaService } from '../../infrastructure/persistence/prisma-sistema.service'

export interface TenantSdiRisolto {
  tenantId: string
  provider: CodiceProviderSdi
  ambiente: AmbienteSdi
  /**
   * Id in `token_webhook_sdi_precedenti` se il token e' di prima di un cambio: provider e ambiente sono
   * quelli di allora, e l'indirizzo vale solo per le notifiche delle fatture gia' emesse.
   */
  precedenteId: string | null
}

/**
 * Risoluzione dell'azienda dal token del webhook SDI (4.5c, piano §4.5).
 *
 * Prima della lettura l'azienda e' IGNOTA (il provider chiama senza utente): una `findUnique` per
 * hash col client di sistema (`wasteflow_sistema`, BYPASSRLS), e una seconda fra i token di prima di un
 * cambio solo se la prima non trova nulla. Il segreto non si legge qui (il ruolo non puo'). Poi tutto il lavoro
 * gira nel contesto dell'azienda trovata, col ruolo applicativo e la RLS. Questo e' l'UNICO punto
 * del modulo SDI che usa il client di sistema per il webhook: non aggiungere altre query qui.
 * Riceve solo l'hash SHA-256 (mai il token in chiaro).
 */
@Injectable()
export class RisoluzioneTenantSdiService {
  constructor(private readonly sistema: PrismaSistemaService) {}

  /** Azienda, provider e ambiente del token con quell'hash, attuale o precedente, o null. */
  async daToken(tokenSha256: string): Promise<TenantSdiRisolto | null> {
    const r = await this.sistema.configurazioneSdi.findUnique({
      where: { webhookTokenSha256: tokenSha256 },
      select: { tenantId: true, provider: true, ambiente: true },
    })
    if (r) return risolto(r, null)
    const p = await this.sistema.tokenWebhookSdiPrecedente.findUnique({
      where: { tokenSha256 },
      select: { id: true, tenantId: true, provider: true, ambiente: true },
    })
    return p && risolto(p, p.id)
  }
}

const risolto = (
  r: { tenantId: string; provider: string; ambiente: string },
  precedenteId: string | null
): TenantSdiRisolto => ({
  tenantId: r.tenantId,
  provider: r.provider as CodiceProviderSdi,
  ambiente: r.ambiente as AmbienteSdi,
  precedenteId,
})
