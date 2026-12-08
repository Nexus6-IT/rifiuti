import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { ThrottlerStorage } from '@nestjs/throttler'
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface'
import Redis from 'ioredis'

/**
 * Store del limitatore globale (T254) su Redis, con ripiego in memoria.
 *
 * Perche': lo store in memoria di `@nestjs/throttler` non cancella mai le chiavi (una per tracker, e il
 * tracker per utente/IP e' illimitato) e non e' condiviso fra le istanze: con N repliche il limite reale e'
 * N volte quello dichiarato. Qui ogni contatore e' una chiave Redis con scadenza, aggiornata in modo atomico
 * da uno script Lua (finestra fissa: `INCR`, `PEXPIRE` al primo colpo; oltre il limite si scrive la chiave di
 * blocco con la sua scadenza).
 *
 * Se Redis non risponde si ripiega su {@link ThrottlerStorageMemoria}. Scelta (fail-open NO): un limitatore
 * che a Redis giu' smette di limitare lascia aperte le rotte di login e di scrittura al primo guasto, proprio
 * quando e' piu' facile provocarlo; con il ripiego il limite resta (per istanza) e l'API non risponde mai 500.
 * Dopo un errore non si interroga Redis per `riprovaDopoMs`, cosi' un Redis lento non rallenta ogni richiesta.
 */

/** Script atomico. KEYS: contatore, blocco. ARGV: ttl ms, limite, durata blocco ms. */
const SCRIPT_INCREMENTA = `
local ttl = tonumber(ARGV[1])
local limite = tonumber(ARGV[2])
local durataBlocco = tonumber(ARGV[3])
local bloccoResiduo = redis.call('PTTL', KEYS[2])
if bloccoResiduo > 0 then
  return {limite + 1, 0, 1, bloccoResiduo}
end
local colpi = redis.call('INCR', KEYS[1])
if colpi == 1 then
  redis.call('PEXPIRE', KEYS[1], ttl)
end
local residuo = redis.call('PTTL', KEYS[1])
if residuo < 0 then
  redis.call('PEXPIRE', KEYS[1], ttl)
  residuo = ttl
end
if colpi > limite then
  redis.call('SET', KEYS[2], '1', 'PX', durataBlocco)
  redis.call('DEL', KEYS[1])
  return {colpi, residuo, 1, durataBlocco}
end
return {colpi, residuo, 0, 0}
`

const secondi = (ms: number): number => Math.ceil(ms / 1000)

interface VoceMemoria {
  colpi: number
  scade: number
  bloccoFino: number
}

/** Intervallo minimo fra due potature della mappa in memoria. */
const INTERVALLO_POTATURA_MS = 30_000

/**
 * Store in memoria con la stessa semantica dello script (finestra fissa + blocco) e potatura delle
 * chiavi scadute: e' il ripiego di {@link ThrottlerStorageRedis}.
 */
export class ThrottlerStorageMemoria implements ThrottlerStorage {
  private readonly voci = new Map<string, VoceMemoria>()
  private ultimaPotatura = 0

  constructor(private readonly adesso: () => number = Date.now) {}

  get dimensione(): number {
    return this.voci.size
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    _nomeLimitatore?: string
  ): Promise<ThrottlerStorageRecord> {
    const ora = this.adesso()
    this.pota(ora)
    let voce = this.voci.get(key)
    if (voce && voce.bloccoFino > ora) {
      return {
        totalHits: limit + 1,
        timeToExpire: 0,
        isBlocked: true,
        timeToBlockExpire: secondi(voce.bloccoFino - ora),
      }
    }
    if (!voce || voce.scade <= ora) {
      voce = { colpi: 0, scade: ora + ttl, bloccoFino: 0 }
      this.voci.set(key, voce)
    }
    voce.colpi += 1
    const colpi = voce.colpi
    const residuo = voce.scade - ora
    if (colpi > limit) {
      voce.bloccoFino = ora + blockDuration
      voce.colpi = 0
      voce.scade = voce.bloccoFino
      return {
        totalHits: colpi,
        timeToExpire: secondi(residuo),
        isBlocked: true,
        timeToBlockExpire: secondi(blockDuration),
      }
    }
    return {
      totalHits: colpi,
      timeToExpire: secondi(residuo),
      isBlocked: false,
      timeToBlockExpire: 0,
    }
  }

  private pota(ora: number): void {
    if (ora - this.ultimaPotatura < INTERVALLO_POTATURA_MS) return
    this.ultimaPotatura = ora
    for (const [chiave, voce] of this.voci) {
      if (voce.scade <= ora && voce.bloccoFino <= ora) this.voci.delete(chiave)
    }
  }
}

type ClienteLua = Pick<Redis, 'eval'>

export interface OpzioniThrottlerStorageRedis {
  /** Dopo un errore di Redis, per quanto non lo si interroga (default 5 s). */
  riprovaDopoMs?: number
  adesso?: () => number
  /** Prefisso delle chiavi (default `limitatore`); vedi {@link prefissoLimitatore}. */
  prefisso?: string
  /** Chiusura del client alla fine dell'applicazione. */
  chiudi?: () => Promise<void> | void
}

export class ThrottlerStorageRedis implements ThrottlerStorage {
  private readonly ripiego: ThrottlerStorageMemoria
  private readonly riprovaDopoMs: number
  private readonly adesso: () => number
  private readonly prefisso: string
  private nonRiprovareFinoA = 0
  private inRipiego = false

  constructor(
    private readonly cliente: () => ClienteLua | Promise<ClienteLua>,
    private readonly logger: Pick<Logger, 'warn' | 'log'> = new Logger('ThrottlerStorageRedis'),
    private readonly opzioni: OpzioniThrottlerStorageRedis = {}
  ) {
    this.riprovaDopoMs = opzioni.riprovaDopoMs ?? 5000
    this.adesso = opzioni.adesso ?? Date.now
    this.prefisso = opzioni.prefisso ?? 'limitatore'
    this.ripiego = new ThrottlerStorageMemoria(this.adesso)
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string
  ): Promise<ThrottlerStorageRecord> {
    if (this.adesso() >= this.nonRiprovareFinoA) {
      try {
        const redis = await this.cliente()
        const risposta = await redis.eval(
          SCRIPT_INCREMENTA,
          2,
          `${this.prefisso}:{${key}}:hit`,
          `${this.prefisso}:{${key}}:blocco`,
          Math.max(1, ttl),
          limit,
          Math.max(1, blockDuration)
        )
        const record = this.leggi(risposta)
        if (this.inRipiego) {
          this.inRipiego = false
          this.logger.log('Limitatore: Redis di nuovo raggiungibile, store condiviso ripristinato')
        }
        return record
      } catch (errore) {
        this.nonRiprovareFinoA = this.adesso() + this.riprovaDopoMs
        if (!this.inRipiego) {
          this.inRipiego = true
          this.logger.warn(
            `Limitatore: Redis non disponibile (${(errore as Error).message}); uso lo store in memoria per istanza`
          )
        }
      }
    }
    return this.ripiego.increment(key, ttl, limit, blockDuration, throttlerName)
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.opzioni.chiudi?.()
    } catch {
      // chiusura: nessun effetto sull'arresto
    }
  }

  private leggi(risposta: unknown): ThrottlerStorageRecord {
    if (!Array.isArray(risposta) || risposta.length !== 4) {
      throw new Error('risposta dello script non valida')
    }
    const [colpi, residuoMs, bloccato, bloccoMs] = risposta.map(Number)
    if ([colpi, residuoMs, bloccato, bloccoMs].some(n => !Number.isFinite(n))) {
      throw new Error('risposta dello script non numerica')
    }
    return {
      totalHits: colpi,
      timeToExpire: secondi(residuoMs),
      isBlocked: bloccato === 1,
      timeToBlockExpire: secondi(bloccoMs),
    }
  }
}

/**
 * Prefisso delle chiavi Redis del limitatore.
 * - Produzione: `limitatore` (invariato).
 * - Altri ambienti: `limitatore:<NODE_ENV>`, cosi' un Redis locale condiviso non mescola i contatori di
 *   ambienti diversi.
 * - `THROTTLER_REDIS_PREFIX` (opzionale) ha la precedenza ovunque: `limitatore:<valore>`.
 *
 * I contatori sopravvivono al riavvio del backend (e' voluto: sono condivisi fra istanze). In locale, se una
 * suite e2e ripetuta entro 15 minuti da' 429, si azzerano con:
 *   redis-cli --scan --pattern 'limitatore:*' | xargs -r redis-cli del
 * oppure si usa un `THROTTLER_REDIS_PREFIX` nuovo per ogni giro.
 */
export function prefissoLimitatore(config: Pick<ConfigService, 'get'>): string {
  const esplicito = config.get<string>('THROTTLER_REDIS_PREFIX')
  if (esplicito) return `limitatore:${esplicito}`
  const ambiente = config.get<string>('NODE_ENV') || 'development'
  return ambiente === 'production' ? 'limitatore' : `limitatore:${ambiente}`
}

/**
 * Store di produzione: client ioredis pigro (si connette al primo uso), senza coda offline e con timeout
 * breve per comando, cosi' un Redis giu' fallisce subito invece di accodare le richieste.
 */
export function creaThrottlerStorage(config: ConfigService): ThrottlerStorageRedis {
  let client: Redis | undefined
  let connessione: Promise<void> | undefined
  const ottieni = async (): Promise<Redis> => {
    if (!client) {
      client = new Redis({
        host: config.get<string>('REDIS_HOST', 'localhost'),
        port: Number(config.get<string>('REDIS_PORT', '6379')),
        password: config.get<string>('REDIS_PASSWORD') || undefined,
        db: Number(config.get<string>('REDIS_DB', '0')),
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        commandTimeout: 300,
        connectTimeout: 1000,
        retryStrategy: (tentativo: number) => Math.min(tentativo * 200, 5000),
      })
      // Gli errori di connessione sono gestiti dal ripiego di `increment`: qui solo per non lasciarli
      // come eventi non gestiti.
      client.on('error', () => undefined)
    }
    // Primo uso: si ATTENDE la connessione (al massimo `connectTimeout`), cosi' il primo colpo dopo l'avvio
    // va gia' su Redis, senza ripiego ne' warning spurio. Se la connessione fallisce davvero, il rifiuto
    // arriva a `increment`, che ripiega e avvisa. Dopo una caduta ioredis riconnette da solo e, nel frattempo,
    // i comandi falliscono subito (coda offline spenta).
    if (client.status === 'wait') {
      connessione = client.connect().finally(() => {
        connessione = undefined
      })
      connessione.catch(() => undefined)
    }
    if (connessione) await connessione
    return client
  }
  return new ThrottlerStorageRedis(ottieni, new Logger('ThrottlerStorageRedis'), {
    prefisso: prefissoLimitatore(config),
    chiudi: async () => {
      if (client) await client.quit().catch(() => client?.disconnect())
    },
  })
}
