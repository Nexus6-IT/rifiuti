import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common'
import type { Cluster, Redis } from 'ioredis'
import { RedisConfig } from '../../../infrastructure/cache/redis.config'

/** La chiave dura piu' della finestra degli avvisi (24 h): copre il cambio di giorno e un orologio sfasato. */
export const SCADENZA_CHIAVE_AVVISO_EMAIL_SECONDI = 36 * 3600

/** Registro «una email per azienda e chiave». */
export interface AvvisiEmailStore {
  /** true se la chiave e' stata presa adesso, false se c'era gia'. Lancia se Redis non risponde. */
  acquisisci(chiave: string, scadenzaSecondi?: number): Promise<boolean>
  /** Toglie la chiave (invio fallito). Non lancia mai. */
  rilascia(chiave: string): Promise<void>
}

export const AVVISI_EMAIL_STATO_ENTE_STORE = Symbol('AVVISI_EMAIL_STATO_ENTE_STORE')

/** Una email per azienda e per transizione (evento di stato). */
export function chiaveAvvisoTransizione(tenantId: string, eventoId: string): string {
  return `rentri:ente-email:${tenantId}:${eventoId}`
}

/** Scadenza della chiave del promemoria: una email ogni 24 ore per azienda e periodo (come l'avviso in app). */
export const SCADENZA_CHIAVE_PROMEMORIA_SECONDI = 24 * 3600

/** Un promemoria ogni 24 ore dall'ultimo invio, per azienda e periodo di continuita'. */
export function chiavePromemoriaContinuita(tenantId: string, periodoId: string): string {
  return `rentri:continuita-email:${tenantId}:${periodoId}`
}

type ClienteRedisMinimo = Pick<Redis, 'set' | 'del'>

/** `SET <chiave> 1 EX 36h NX`: atomico fra istanze, scade da solo. */
export class AvvisiEmailStoreRedis implements AvvisiEmailStore {
  constructor(
    private readonly cliente: () => Promise<ClienteRedisMinimo> | ClienteRedisMinimo,
    private readonly logger: Pick<Logger, 'warn'> = new Logger(AvvisiEmailStoreRedis.name)
  ) {}

  async acquisisci(
    chiave: string,
    scadenzaSecondi: number = SCADENZA_CHIAVE_AVVISO_EMAIL_SECONDI
  ): Promise<boolean> {
    const redis = await this.cliente()
    const esito = await redis.set(chiave, '1', 'EX', scadenzaSecondi, 'NX')
    return esito === 'OK'
  }

  async rilascia(chiave: string): Promise<void> {
    try {
      const redis = await this.cliente()
      await redis.del(chiave)
    } catch (errore: unknown) {
      // La chiave scade da sola entro 36 ore; nella chiave c'e' l'id dell'azienda, non va nel log.
      this.logger.warn(
        `Chiave dell'avviso email RENTRI non rilasciata: ${errore instanceof Error ? errore.message : 'errore'}`
      )
    }
  }
}

/** Provider Nest: client creato in modo pigro dalla stessa `RedisConfig` degli altri store. */
@Injectable()
export class AvvisiEmailStoreProvider implements AvvisiEmailStore, OnModuleDestroy {
  private client: Redis | Cluster | null = null
  private readonly delega: AvvisiEmailStoreRedis

  constructor(private readonly redisConfig: RedisConfig) {
    this.delega = new AvvisiEmailStoreRedis(() => this.cliente())
  }

  acquisisci(chiave: string, scadenzaSecondi?: number): Promise<boolean> {
    return this.delega.acquisisci(chiave, scadenzaSecondi)
  }

  rilascia(chiave: string): Promise<void> {
    return this.delega.rilascia(chiave)
  }

  private cliente(): ClienteRedisMinimo {
    if (!this.client) {
      const nuovo = this.redisConfig.createClient()
      // Un errore di connessione non deve diventare un'eccezione non gestita: i comandi falliscono e non si invia.
      nuovo.on('error', () => undefined)
      this.client = nuovo
    }
    return this.client as ClienteRedisMinimo
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit().catch(() => undefined)
  }
}
