import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { Redis, Cluster } from 'ioredis'
import { RedisConfig } from '../../cache/redis.config'
import { MetricsService } from '../../../core/metrics/metrics.service'
import { classificaEsito } from '../../../domain/rentri/continuita/classifica-esito'
import type { ServizioRentri, StatoEnte } from '../../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../../domain/rentri/continuita/soglie'
import type { FinestraEsiti } from '../../../domain/rentri/continuita/valuta-stato-ente'
import { FinestraEsitiRedis, type StatoCorrente } from './finestra-esiti.redis'
import type { OsservatoreEsiti, OsservazioneEsito } from './osserva-esito-rentri'

/**
 * Tetto di attesa di ogni lettura/scrittura Redis del rilevatore. Il client di `RedisConfig`
 * ha offline queue e nessun `commandTimeout`: con Redis muto un comando resterebbe in attesa
 * 15 s o piu'. K7/K8b leggono lo stato a ogni giro: meglio una risposta conservativa subito.
 */
export const REDIS_TIMEOUT_MS = 500

/** Tenant che non sono aziende: non contano nell'insieme delle aziende distinte (§3.3). */
const TENANT_NON_AZIENDA = new Set(['', 'piattaforma'])

class TimeoutRedisError extends Error {
  constructor(operazione: string) {
    super(`Redis non ha risposto entro ${REDIS_TIMEOUT_MS} ms (${operazione})`)
    this.name = 'TimeoutRedisError'
  }
}

function conTimeout<T>(promessa: Promise<T>, operazione: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const scadenza = new Promise<never>((_, rifiuta) => {
    timer = setTimeout(() => rifiuta(new TimeoutRedisError(operazione)), REDIS_TIMEOUT_MS)
  })
  return Promise.race([promessa, scadenza]).finally(() => clearTimeout(timer))
}

/** Al massimo un log di errore Redis ogni tanto: con Redis giu' ogni chiamata all'ente fallirebbe l'osservazione. */
const INTERVALLO_LOG_ERRORE_MS = 60_000

/**
 * Rilevatore passivo della disponibilita' dell'ente (K4): osserva ogni
 * tentativo HTTP verso RENTRI, lo classifica (K0) e tiene per servizio una
 * finestra scorrevole in Redis. Possiede anche lo STATO corrente per servizio:
 * lo scrive K5, lo leggono K7 e K8b.
 *
 * Invarianti:
 * - `osserva` non rifiuta mai: un errore di Redis e' log + metrica e la
 *   chiamata all'ente prosegue come se nulla fosse.
 * - `finestra` invece propaga l'errore di Redis (K5 deve poter saltare il
 *   giro invece di valutare su dati inventati).
 * - `leggiStato` con Redis giu' o senza stato scritto da' `SCONOSCIUTO`, che
 *   non mette in pausa nulla.
 */
@Injectable()
export class DisponibilitaRentriService implements OsservatoreEsiti, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DisponibilitaRentriService.name)
  private store!: FinestraEsitiRedis
  private client?: Redis | Cluster
  private ultimoLogErroreMs = 0
  private readonly avvisiGiaVisti = new Set<string>()

  constructor(
    private readonly redisConfig: RedisConfig,
    private readonly metrics: MetricsService
  ) {}

  async onModuleInit(): Promise<void> {
    const redis: Redis | Cluster = this.redisConfig.createClient()
    redis.on('error', errore => {
      this.registraErrore('connessione Redis', errore)
    })
    this.client = redis
    this.store = new FinestraEsitiRedis(redis)
  }

  async onModuleDestroy(): Promise<void> {
    // quit() puo' non restituire una promise (client simulato nei test) e non
    // deve mai trattenere lo spegnimento: errori ignorati, attesa al massimo 1 s.
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        Promise.resolve(this.client?.quit()),
        new Promise<void>(risolvi => {
          timer = setTimeout(risolvi, 1000)
          timer.unref?.()
        }),
      ])
    } catch {
      // chiusura best effort
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** Soglie lette a ogni uso; un valore non valido avvisa una volta sola per messaggio. */
  private soglie() {
    return leggiSoglie(process.env, messaggio => {
      if (this.avvisiGiaVisti.has(messaggio)) return
      this.avvisiGiaVisti.add(messaggio)
      this.logger.warn(messaggio)
    })
  }

  async osserva(osservazione: OsservazioneEsito): Promise<void> {
    try {
      const soglie = this.soglie()
      const classe = classificaEsito(
        osservazione.esito,
        osservazione.durataMs,
        soglie.latenzaLentaMs
      )
      // 401/403/423: problema dell'azienda, non dice nulla sull'ente (Q4).
      if (classe === 'PROBLEMA_AZIENDA') return
      await conTimeout(
        this.store.registra(
          {
            servizio: osservazione.servizio,
            tenantId: osservazione.tenantId,
            classe,
            ora: Date.now(),
            contaAzienda: !TENANT_NON_AZIENDA.has(osservazione.tenantId),
          },
          soglie.finestraS
        ),
        'osservazione'
      )
    } catch (errore) {
      this.registraErrore(`osservazione ${osservazione.servizio}`, errore)
    }
  }

  /** Conteggi della finestra scorrevole del servizio (per K5). Propaga gli errori di Redis. */
  async finestra(servizio: ServizioRentri, ora: Date = new Date()): Promise<FinestraEsiti> {
    return conTimeout(
      this.store.leggi(servizio, ora.getTime(), this.soglie().finestraS),
      `finestra ${servizio}`
    )
  }

  /** Ultimo stato scritto (da K5). Mai scritto, illeggibile o Redis giu': `SCONOSCIUTO`. */
  async leggiStato(servizio: ServizioRentri): Promise<StatoCorrente> {
    try {
      return await conTimeout(this.store.leggiStato(servizio), `lettura stato ${servizio}`)
    } catch (errore) {
      this.registraErrore(`lettura stato ${servizio}`, errore)
      return { stato: 'SCONOSCIUTO', dal: null }
    }
  }

  /** Scrive lo stato corrente del servizio, con lo stato `precedente` alla transizione se noto. Solo K5. Propaga gli errori di Redis. */
  async scriviStato(
    servizio: ServizioRentri,
    stato: StatoEnte,
    da: Date,
    precedente?: StatoEnte
  ): Promise<void> {
    await conTimeout(
      this.store.scriviStato(servizio, stato, da, precedente),
      `scrittura stato ${servizio}`
    )
  }

  private registraErrore(contesto: string, errore: unknown): void {
    try {
      this.metrics.rentriApiErrors.inc({
        endpoint: 'disponibilita',
        error_type: 'OSSERVAZIONE_REDIS',
      })
    } catch {
      // la metrica non deve mai far fallire il chiamante
    }
    const ora = Date.now()
    if (ora - this.ultimoLogErroreMs < INTERVALLO_LOG_ERRORE_MS) return
    this.ultimoLogErroreMs = ora
    const dettaglio = errore instanceof Error ? errore.message : String(errore)
    this.logger.error(`Rilevatore disponibilita' RENTRI: errore Redis in ${contesto}: ${dettaglio}`)
  }
}
