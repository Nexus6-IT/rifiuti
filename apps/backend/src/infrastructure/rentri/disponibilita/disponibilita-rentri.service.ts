import { Injectable, Logger, OnModuleInit } from '@nestjs/common'
import type { Redis, Cluster } from 'ioredis'
import { RedisConfig } from '../../cache/redis.config'
import { MetricsService } from '../../../core/metrics/metrics.service'
import { classificaEsito } from '../../../domain/rentri/continuita/classifica-esito'
import type { ServizioRentri, StatoEnte } from '../../../domain/rentri/continuita/codici'
import { leggiSoglie } from '../../../domain/rentri/continuita/soglie'
import type { FinestraEsiti } from '../../../domain/rentri/continuita/valuta-stato-ente'
import { FinestraEsitiRedis, type StatoCorrente } from './finestra-esiti.redis'
import type { OsservatoreEsiti, OsservazioneEsito } from './osserva-esito-rentri'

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
export class DisponibilitaRentriService implements OsservatoreEsiti, OnModuleInit {
  private readonly logger = new Logger(DisponibilitaRentriService.name)
  private store!: FinestraEsitiRedis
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
    this.store = new FinestraEsitiRedis(redis)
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
      await this.store.registra(
        {
          servizio: osservazione.servizio,
          tenantId: osservazione.tenantId,
          classe,
          ora: Date.now(),
        },
        soglie.finestraS
      )
    } catch (errore) {
      this.registraErrore(`osservazione ${osservazione.servizio}`, errore)
    }
  }

  /** Conteggi della finestra scorrevole del servizio (per K5). Propaga gli errori di Redis. */
  async finestra(servizio: ServizioRentri, ora: Date = new Date()): Promise<FinestraEsiti> {
    return this.store.leggi(servizio, ora.getTime(), this.soglie().finestraS)
  }

  /** Ultimo stato scritto (da K5). Mai scritto, illeggibile o Redis giu': `SCONOSCIUTO`. */
  async leggiStato(servizio: ServizioRentri): Promise<StatoCorrente> {
    try {
      return await this.store.leggiStato(servizio)
    } catch (errore) {
      this.registraErrore(`lettura stato ${servizio}`, errore)
      return { stato: 'SCONOSCIUTO', dal: null }
    }
  }

  /** Scrive lo stato corrente del servizio. Solo K5. Propaga gli errori di Redis. */
  async scriviStato(servizio: ServizioRentri, stato: StatoEnte, da: Date): Promise<void> {
    await this.store.scriviStato(servizio, stato, da)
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
