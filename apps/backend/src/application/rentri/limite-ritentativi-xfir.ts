import { Injectable, OnModuleDestroy } from '@nestjs/common'
import type { Cluster, Redis } from 'ioredis'
import { RedisConfig } from '../../infrastructure/cache/redis.config'
import { LoggerService } from '../../core/logger/logger.service'

/**
 * Limite dei ritentativi del download automatico dell'xFIR (uno per FIR ogni `pausaMs`).
 * Condiviso fra le istanze (Redis) e resistente ai riavvii; se Redis non risponde si ripiega sulla mappa in
 * memoria del singolo processo, quindi il limite non cade mai a «nessun limite».
 */
export interface ILimiteRitentativiXfir {
  /** true se il ritentativo e' consentito (e lo registra); false se e' ancora dentro la pausa. */
  provaAcquisire(tenantId: string, firId: string, pausaMs: number): Promise<boolean>
  /** Toglie la voce (download riuscito, o nessun bisogno di ritentare). Non lancia mai. */
  rilascia(tenantId: string, firId: string): Promise<void>
}

export const LIMITE_RITENTATIVI_XFIR = Symbol('LIMITE_RITENTATIVI_XFIR')

export function chiaveRitentativoXfir(tenantId: string, firId: string): string {
  return `rentri:xfir-ritentativo:${tenantId}:${firId}`
}

/** Mappa in memoria: ripiego di {@link LimiteRitentativiXfirRedis} e implementazione dei test. */
export class LimiteRitentativiXfirInMemoria implements ILimiteRitentativiXfir {
  private readonly scadenze = new Map<string, number>()

  get dimensione(): number {
    return this.scadenze.size
  }

  async provaAcquisire(tenantId: string, firId: string, pausaMs: number): Promise<boolean> {
    const adesso = Date.now()
    // Potatura: le voci scadute non si accumulano.
    for (const [chiave, scade] of this.scadenze) {
      if (scade <= adesso) this.scadenze.delete(chiave)
    }
    const chiave = chiaveRitentativoXfir(tenantId, firId)
    if (this.scadenze.has(chiave)) return false
    this.scadenze.set(chiave, adesso + pausaMs)
    return true
  }

  async rilascia(tenantId: string, firId: string): Promise<void> {
    this.scadenze.delete(chiaveRitentativoXfir(tenantId, firId))
  }
}

/** Frequenza massima dell'avviso «Redis non disponibile». */
const INTERVALLO_AVVISO_MS = 60_000

type ClienteRedisMinimo = Pick<Redis, 'set' | 'del'>

/**
 * `SET rentri:xfir-ritentativo:{tenant}:{fir} NX PX pausa`: atomico, quindi due istanze non ritentano due volte
 * nella pausa. Nessuna migration, la chiave scade da sola.
 */
export class LimiteRitentativiXfirRedis implements ILimiteRitentativiXfir {
  private readonly ripiego = new LimiteRitentativiXfirInMemoria()

  constructor(
    private readonly cliente: () => Promise<ClienteRedisMinimo> | ClienteRedisMinimo,
    private readonly logger: Pick<LoggerService, 'warn'>
  ) {}

  async provaAcquisire(tenantId: string, firId: string, pausaMs: number): Promise<boolean> {
    try {
      const redis = await this.cliente()
      const esito = await redis.set(
        chiaveRitentativoXfir(tenantId, firId),
        '1',
        'PX',
        pausaMs,
        'NX'
      )
      return esito === 'OK'
    } catch (errore) {
      this.avvisaRipiego(errore)
      return this.ripiego.provaAcquisire(tenantId, firId, pausaMs)
    }
  }

  async rilascia(tenantId: string, firId: string): Promise<void> {
    await this.ripiego.rilascia(tenantId, firId)
    try {
      const redis = await this.cliente()
      await redis.del(chiaveRitentativoXfir(tenantId, firId))
    } catch (errore) {
      this.avvisaRipiego(errore)
    }
  }

  /** Ultimo avviso: con Redis giu' ogni passata di sync lo ripeterebbe (una volta ogni minuto basta). */
  private ultimoAvvisoMs = 0

  private avvisaRipiego(errore: unknown): void {
    const adesso = Date.now()
    if (adesso - this.ultimoAvvisoMs < INTERVALLO_AVVISO_MS) return
    this.ultimoAvvisoMs = adesso
    this.logger.warn(
      'Redis non disponibile per il limite dei ritentativi xFIR: uso la memoria locale',
      {
        errore: errore instanceof Error ? errore.message : String(errore),
      }
    )
  }
}

/** Provider Nest: crea il client dalla stessa `RedisConfig` del rate limiter RENTRI, in modo pigro. */
@Injectable()
export class LimiteRitentativiXfirProvider implements ILimiteRitentativiXfir, OnModuleDestroy {
  private client: Redis | Cluster | null = null
  private readonly delega: LimiteRitentativiXfirRedis

  constructor(
    private readonly redisConfig: RedisConfig,
    logger: LoggerService
  ) {
    this.delega = new LimiteRitentativiXfirRedis(async () => this.cliente(), logger)
  }

  provaAcquisire(tenantId: string, firId: string, pausaMs: number): Promise<boolean> {
    return this.delega.provaAcquisire(tenantId, firId, pausaMs)
  }

  rilascia(tenantId: string, firId: string): Promise<void> {
    return this.delega.rilascia(tenantId, firId)
  }

  private cliente(): ClienteRedisMinimo {
    if (!this.client) {
      const nuovo = this.redisConfig.createClient()
      // Un errore di connessione non deve diventare un'eccezione non gestita: i comandi falliscono e si ripiega.
      nuovo.on('error', () => undefined)
      this.client = nuovo
    }
    return this.client as ClienteRedisMinimo
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit().catch(() => undefined)
  }
}
