import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import type {
  FonteStato,
  ServizioRentri,
  StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { PrismaSistemaService } from '../../../infrastructure/persistence/prisma-sistema.service'

export interface EventoStatoEnte {
  id: string
  servizio: ServizioRentri
  statoDa: StatoEnte
  statoA: StatoEnte
  fonte: FonteStato
  riepilogo: Record<string, unknown>
  messaggioEnte: string | null
  dichiaratoDa: string | null
  createdAt: Date
}

export interface NuovoEventoStatoEnte {
  servizio: ServizioRentri
  statoDa: StatoEnte
  statoA: StatoEnte
  fonte: FonteStato
  /** Conteggi della finestra e della sonda: MAI un id di azienda (la tabella e' globale). */
  riepilogo: Record<string, unknown>
  messaggioEnte?: string | null
  /** Solo per `DICHIARAZIONE` (il CHECK della tabella lo pretende). */
  dichiaratoDa?: string | null
  createdAt: Date
}

/**
 * Storico GLOBALE delle transizioni di stato dell'ente (`rentri_stato_ente_eventi`, K3): solo
 * inserimento. Si scrive col client di SISTEMA (`wasteflow_sistema`): i GRANT di K3 danno
 * INSERT solo a quel ruolo, e i trigger negano UPDATE e DELETE anche al proprietario. L'applicativo
 * (`wasteflow_app`) la puo' solo leggere.
 */
@Injectable()
export class EventiStatoEnteRepository {
  constructor(private readonly sistema: PrismaSistemaService) {}

  async inserisci(evento: NuovoEventoStatoEnte): Promise<EventoStatoEnte> {
    const riga = await this.sistema.rentriStatoEnteEvento.create({
      data: {
        servizio: evento.servizio,
        statoDa: evento.statoDa,
        statoA: evento.statoA,
        fonte: evento.fonte,
        riepilogo: evento.riepilogo as Prisma.InputJsonObject,
        messaggioEnte: evento.messaggioEnte ?? null,
        dichiaratoDa: evento.dichiaratoDa ?? null,
        createdAt: evento.createdAt,
      },
    })
    return this.mappa(riga)
  }

  /** Ultimo evento del servizio: lo stato durevole (Redis ne e' la copia veloce). `null` se nessuno. */
  async ultimoPerServizio(servizio: ServizioRentri): Promise<EventoStatoEnte | null> {
    const riga = await this.sistema.rentriStatoEnteEvento.findFirst({
      where: { servizio },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return riga ? this.mappa(riga) : null
  }

  private mappa(r: {
    id: string
    servizio: string
    statoDa: string
    statoA: string
    fonte: string
    riepilogo: Prisma.JsonValue
    messaggioEnte: string | null
    dichiaratoDa: string | null
    createdAt: Date
  }): EventoStatoEnte {
    return {
      id: r.id,
      servizio: r.servizio as ServizioRentri,
      statoDa: r.statoDa as StatoEnte,
      statoA: r.statoA as StatoEnte,
      fonte: r.fonte as FonteStato,
      riepilogo:
        r.riepilogo && typeof r.riepilogo === 'object' && !Array.isArray(r.riepilogo)
          ? (r.riepilogo as Record<string, unknown>)
          : {},
      messaggioEnte: r.messaggioEnte,
      dichiaratoDa: r.dichiaratoDa,
      createdAt: r.createdAt,
    }
  }
}
