import { randomUUID } from 'node:crypto'
import type { Redis, Cluster } from 'ioredis'
import {
  STATI_ENTE,
  type ClasseEsito,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import type { FinestraEsiti } from '../../../domain/rentri/continuita/valuta-stato-ente'

/**
 * Struttura Redis del rilevatore passivo (K4). Tutte le chiavi di un servizio
 * condividono l'hash tag `{S}` (stesso slot anche in cluster):
 *
 * - `rentri:disp:{S}:esiti` — ZSET, score = istante in ms, member =
 *   `<ms 13 cifre>:<uuid>:<CLASSE>`. Finestra scorrevole degli esiti. Gli
 *   esiti `PROBLEMA_AZIENDA` NON entrano (non dicono nulla sull'ente).
 * - `rentri:disp:{S}:az` — ZSET, score = ultimo istante in cui l'azienda ha
 *   visto INDISPONIBILE, member = tenantId. E' l'«insieme a scadenza» delle
 *   aziende distinte: si contano con ZCOUNT sulla finestra.
 * - `rentri:disp:{S}:stato` — HASH `{stato, dal}` (ISO 8601), SENZA TTL: e'
 *   l'ultimo stato noto scritto da K5 e letto da K7/K8b.
 *
 * Gli ZSET hanno TTL pari a due finestre (pulizia delle chiavi inattive) e un
 * tetto di `MAX_ESITI` voci contro un'ondata di traffico.
 */
export const MAX_ESITI_PER_SERVIZIO = 10000

export interface EsitoDaRegistrare {
  servizio: ServizioRentri
  tenantId: string
  classe: ClasseEsito
  /** Istante in ms. */
  ora: number
  /**
   * Se `false` l'esito entra nella finestra ma NON nell'insieme delle aziende
   * distinte (tenant vuoto o `piattaforma`: non sono aziende). Default `true`.
   */
  contaAzienda?: boolean
}

export interface StatoCorrente {
  stato: StatoEnte
  /** Da quando; `null` se mai scritto o illeggibile. */
  dal: Date | null
  /**
   * Stato prima dell'ultima transizione, se chi ha scritto lo ha indicato (K5). Assente = non noto:
   * chi legge deve trattarlo in modo conservativo.
   */
  precedente?: StatoEnte
}

type RedisClient = Redis | Cluster

export class FinestraEsitiRedis {
  constructor(private readonly redis: RedisClient) {}

  static chiaveEsiti(servizio: ServizioRentri): string {
    return `rentri:disp:{${servizio}}:esiti`
  }
  static chiaveAziende(servizio: ServizioRentri): string {
    return `rentri:disp:{${servizio}}:az`
  }
  static chiaveStato(servizio: ServizioRentri): string {
    return `rentri:disp:{${servizio}}:stato`
  }

  async registra(e: EsitoDaRegistrare, finestraS: number): Promise<void> {
    const ttlMs = finestraS * 2000
    const limite = e.ora - finestraS * 1000
    const kEsiti = FinestraEsitiRedis.chiaveEsiti(e.servizio)
    const member = `${String(e.ora).padStart(13, '0')}:${randomUUID()}:${e.classe}`

    const pipe = this.redis
      .multi()
      .zadd(kEsiti, e.ora, member)
      .zremrangebyscore(kEsiti, '-inf', `(${limite}`)
      .zremrangebyrank(kEsiti, 0, -(MAX_ESITI_PER_SERVIZIO + 1))
      .pexpire(kEsiti, ttlMs)

    if (e.classe === 'INDISPONIBILE' && e.contaAzienda !== false) {
      const kAz = FinestraEsitiRedis.chiaveAziende(e.servizio)
      pipe
        .zadd(kAz, e.ora, e.tenantId)
        .zremrangebyscore(kAz, '-inf', `(${limite}`)
        .pexpire(kAz, ttlMs)
    }
    await this.eseguiMulti(pipe)
  }

  async leggi(servizio: ServizioRentri, ora: number, finestraS: number): Promise<FinestraEsiti> {
    const da = ora - finestraS * 1000
    const risultati = await this.eseguiMulti(
      this.redis
        .multi()
        .zrangebyscore(FinestraEsitiRedis.chiaveEsiti(servizio), da, '+inf', 'WITHSCORES')
        .zcount(FinestraEsitiRedis.chiaveAziende(servizio), da, '+inf')
    )
    const voci = (risultati[0] as string[]) ?? []
    const aziende = Number(risultati[1] ?? 0)

    let totale = 0
    let ok = 0
    let lenti = 0
    let indisponibili = 0
    let okConsecutivi = 0
    let ultimoIndisp: number | null = null
    for (let i = 0; i < voci.length; i += 2) {
      const classe = voci[i].slice(voci[i].lastIndexOf(':') + 1)
      totale += 1
      if (classe === 'OK') {
        ok += 1
        okConsecutivi += 1
        continue
      }
      okConsecutivi = 0
      if (classe === 'LENTO' || classe === 'CONGESTIONE') lenti += 1
      else if (classe === 'INDISPONIBILE') {
        indisponibili += 1
        ultimoIndisp = Number(voci[i + 1])
      }
    }
    return {
      totale,
      ok,
      lenti,
      indisponibili,
      aziendeConIndisponibili: Number.isFinite(aziende) ? aziende : 0,
      okConsecutivi,
      ultimoIndisponibileIl: ultimoIndisp === null ? null : new Date(ultimoIndisp),
    }
  }

  async leggiStato(servizio: ServizioRentri): Promise<StatoCorrente> {
    const h = await this.redis.hgetall(FinestraEsitiRedis.chiaveStato(servizio))
    const stato = (STATI_ENTE as readonly string[]).includes(h?.stato ?? '')
      ? (h.stato as StatoEnte)
      : 'SCONOSCIUTO'
    const dal = h?.dal ? new Date(h.dal) : null
    const letto: StatoCorrente = { stato, dal: dal && !Number.isNaN(dal.getTime()) ? dal : null }
    if ((STATI_ENTE as readonly string[]).includes(h?.precedente ?? '')) {
      letto.precedente = h.precedente as StatoEnte
    }
    return letto
  }

  async scriviStato(
    servizio: ServizioRentri,
    stato: StatoEnte,
    da: Date,
    precedente?: StatoEnte
  ): Promise<void> {
    // Un solo HSET (atomico): `precedente` assente si scrive vuoto, cosi' non resta quello di una
    // transizione vecchia; in lettura il vuoto vale «non noto».
    await this.redis.hset(FinestraEsitiRedis.chiaveStato(servizio), {
      stato,
      dal: da.toISOString(),
      precedente: precedente ?? '',
    })
  }

  private async eseguiMulti(multi: ReturnType<RedisClient['multi']>): Promise<unknown[]> {
    const righe = await multi.exec()
    if (!righe) throw new Error('Transazione Redis abortita')
    return righe.map(([errore, valore]) => {
      if (errore) throw errore
      return valore
    })
  }
}
