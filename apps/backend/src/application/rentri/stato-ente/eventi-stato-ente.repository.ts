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
  /**
   * SOLO PER I TEST: attesa dopo la lettura dell'ultimo evento e prima dell'insert, dentro la transaction.
   * Serve a forzare l'intreccio di due inserimenti e a provare che l'advisory lock li serializza.
   */
  pausaDopoControlloPerTest: (() => Promise<void>) | null = null

  constructor(private readonly sistema: PrismaSistemaService) {}

  /**
   * Inserisce l'evento, UNA sola volta per transizione anche con due istanze che giocano insieme (il lock
   * Redis dei giri scade dopo 50 s e non si rinnova): nella stessa transaction prende un advisory lock per
   * servizio e verifica che l'ultimo evento del servizio abbia ancora `statoDa` come stato di arrivo
   * (nessun evento = `SCONOSCIUTO`). Se non e' cosi' la transizione l'ha gia' scritta un altro e ritorna
   * `null`: nessun inserimento, nessun avviso da fare.
   */
  async inserisci(evento: NuovoEventoStatoEnte): Promise<EventoStatoEnte | null> {
    const riga = await this.sistema.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri_stato_ente:' + evento.servizio}))`
      const ultimo = await tx.rentriStatoEnteEvento.findFirst({
        where: { servizio: evento.servizio },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { statoA: true },
      })
      if ((ultimo?.statoA ?? 'SCONOSCIUTO') !== evento.statoDa) return null
      if (this.pausaDopoControlloPerTest) await this.pausaDopoControlloPerTest()
      return tx.rentriStatoEnteEvento.create({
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
    })
    return riga ? this.mappa(riga) : null
  }

  /** Ultimo evento del servizio: lo stato durevole (Redis ne e' la copia veloce). `null` se nessuno. */
  async ultimoPerServizio(servizio: ServizioRentri): Promise<EventoStatoEnte | null> {
    const riga = await this.sistema.rentriStatoEnteEvento.findFirst({
      where: { servizio },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    return riga ? this.mappa(riga) : null
  }

  /**
   * Ultimo evento di ogni servizio in UNA sola query (`DISTINCT ON`), per la lettura dello stato.
   * I servizi senza eventi non compaiono nella mappa.
   */
  async ultimiPerServizio(): Promise<Map<ServizioRentri, EventoStatoEnte>> {
    const righe = await this.sistema.$queryRaw<
      {
        id: string
        servizio: string
        statoDa: string
        statoA: string
        fonte: string
        riepilogo: Prisma.JsonValue
        messaggioEnte: string | null
        dichiaratoDa: string | null
        createdAt: Date
      }[]
    >`SELECT DISTINCT ON (servizio)
        id::text AS "id", servizio::text AS "servizio", stato_da::text AS "statoDa",
        stato_a::text AS "statoA", fonte::text AS "fonte",
        riepilogo, messaggio_ente AS "messaggioEnte", dichiarato_da::text AS "dichiaratoDa",
        created_at AS "createdAt"
      FROM rentri_stato_ente_eventi
      ORDER BY servizio, created_at DESC, id DESC`
    return new Map(righe.map(r => [r.servizio as ServizioRentri, this.mappa(r)]))
  }

  /** Ultime transizioni (piu' recenti per prime), per un servizio o per tutti. `limite` e' gia' validato da chi chiama. */
  async ultimiEventi(
    servizio: ServizioRentri | undefined,
    limite: number
  ): Promise<EventoStatoEnte[]> {
    const righe = await this.sistema.rentriStatoEnteEvento.findMany({
      where: servizio ? { servizio } : {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limite,
    })
    return righe.map(r => this.mappa(r))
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
