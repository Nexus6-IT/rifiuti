// Quale credenziale CA-RENTRI usa chi firma (app campo, C1): la personale ATTIVA dell'utente,
// altrimenti quella dell'azienda, altrimenti nessuna (fail-closed, decide il chiamante).
import { Inject, Injectable } from '@nestjs/common'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'
import {
  CREDENZIALE_AZIENDA_FIRMA,
  type CredenzialeAziendaPorta,
} from './credenziali-firma-persona.service'

export type OrigineCredenzialeScelta = 'PERSONA' | 'AZIENDA'

export interface CredenzialeFirmaScelta {
  credentialsId: string
  origine: OrigineCredenzialeScelta
  /** Valorizzato solo se `origine` e' `PERSONA`. */
  credenzialePersonaId?: string
}

@Injectable()
export class RisolviCredenzialeFirma {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CREDENZIALE_AZIENDA_FIRMA) private readonly azienda: CredenzialeAziendaPorta
  ) {}

  /**
   * Senza `utenteId` (job, ripresa di sistema) vale la credenziale dell'azienda. Un utente non piu'
   * attivo (autista disattivato) viene ignorato anche se la revoca automatica non e' ancora passata.
   * Ritorna `null` se non c'e' ne' la personale ne' quella dell'azienda.
   */
  async risolvi(tenantId: string, utenteId?: string | null): Promise<CredenzialeFirmaScelta | null> {
    if (utenteId) {
      const personale = await nelContestoTenant(tenantId, () =>
        this.prisma.credenzialeFirmaPersona.findFirst({
          where: {
            tenantId,
            utenteId,
            stato: 'ATTIVA',
            // Persona attiva: non e' un autista, oppure ne ha uno attivo.
            utente: { OR: [{ autisti: { none: {} } }, { autisti: { some: { attivo: true } } }] },
          },
          select: { id: true, credentialsId: true },
        })
      )
      if (personale) {
        return {
          credentialsId: personale.credentialsId,
          origine: 'PERSONA',
          credenzialePersonaId: personale.id,
        }
      }
    }
    const aziendale = await this.azienda.getCredentialsIdFirmaRemota(tenantId)
    return aziendale ? { credentialsId: aziendale, origine: 'AZIENDA' } : null
  }
}
