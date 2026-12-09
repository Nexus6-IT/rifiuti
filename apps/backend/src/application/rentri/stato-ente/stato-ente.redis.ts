import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { Cluster, Redis } from 'ioredis'
import { RedisConfig } from '../../../infrastructure/cache/redis.config'
import {
  STATI_ENTE,
  type ServizioRentri,
  type StatoEnte,
} from '../../../domain/rentri/continuita/codici'
import { FinestraEsitiRedis } from '../../../infrastructure/rentri/disponibilita/finestra-esiti.redis'
import type { EsitoSondaServizio } from '../../../infrastructure/rentri/rentri-status.client'

/** Tetto di attesa di ogni comando Redis: con Redis muto il giro salta, non resta appeso. */
export const REDIS_STATO_ENTE_TIMEOUT_MS = 500
/** I dati della sonda scadono da soli: se la sonda si ferma, non resta un «ultimo esito» inventato. */
export const TTL_SONDA_S = 3600

/** Ultime sonde di un servizio, come le legge la valutazione. */
export interface SondaLetta {
  fallitiConsecutivi: number
  okConsecutivi: number
  warning: boolean
  /** Istante (ms) dell'ultima sonda che ha avuto una risposta valutabile; `null` se nessuna. */
  ultimaValidaMs: number | null
  ultimoEsito: EsitoSondaServizio | null
  ultimoEsitoMs: number | null
  warnings: string[]
  planned: string[]
}

export const SONDA_VUOTA: Readonly<SondaLetta> = Object.freeze({
  fallitiConsecutivi: 0,
  okConsecutivi: 0,
  warning: false,
  ultimaValidaMs: null,
  ultimoEsito: null,
  ultimoEsitoMs: null,
  warnings: [],
  planned: [],
})

export interface SondaDaRegistrare {
  esito: EsitoSondaServizio
  /** Istante in ms. */
  ora: number
  warnings: string[]
  planned: string[]
}

const ESITI: readonly string[] = ['OK', 'FALLITA', 'LENTA', 'NON_VALUTABILE']

class TimeoutStatoEnteError extends Error {
  constructor(operazione: string) {
    super(`Redis non ha risposto entro ${REDIS_STATO_ENTE_TIMEOUT_MS} ms (${operazione})`)
    this.name = 'TimeoutStatoEnteError'
  }
}

function conTimeout<T>(promessa: Promise<T>, operazione: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const scadenza = new Promise<never>((_, rifiuta) => {
    timer = setTimeout(
      () => rifiuta(new TimeoutStatoEnteError(operazione)),
      REDIS_STATO_ENTE_TIMEOUT_MS
    )
  })
  return Promise.race([promessa, scadenza]).finally(() => clearTimeout(timer))
}

function elenco(json: string | undefined): string[] {
  if (!json) return []
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Rilascio atomico: cancella la chiave solo se il valore e' ancora il nostro. */
const RILASCIO_LUA =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

/**
 * Stato in Redis della sonda e dei lock dei giri (K5).
 *
 * - `rentri:sonda:{S}:ultime` — HASH per servizio: contatori consecutivi, ultimo esito, testi dell'ente.
 *   Scade da solo dopo un'ora senza sonde.
 * - `rentri:stato-ente:lock:<giro>` — lock `SET NX PX` fra istanze, rilascio con confronto del token.
 *
 * Non tocca la finestra e lo stato del rilevatore passivo (K4): quelli stanno in `DisponibilitaRentriService`.
 */
@Injectable()
export class StatoEnteRedis implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StatoEnteRedis.name)
  private client?: Redis | Cluster

  constructor(private readonly redisConfig: RedisConfig) {}

  async onModuleInit(): Promise<void> {
    const redis: Redis | Cluster = this.redisConfig.createClient()
    redis.on('error', errore => {
      this.logger.warn(`Redis (stato ente): ${errore instanceof Error ? errore.message : errore}`)
    })
    this.client = redis
  }

  async onModuleDestroy(): Promise<void> {
    await conTimeout(Promise.resolve(this.client?.quit()), 'chiusura').catch(() => {
      this.client?.disconnect()
    })
  }

  private redis(): Redis | Cluster {
    if (!this.client) throw new Error('StatoEnteRedis non inizializzato')
    return this.client
  }

  static chiaveSonda(servizio: ServizioRentri): string {
    return `rentri:sonda:{${servizio}}:ultime`
  }
  static chiaveLock(giro: string): string {
    return `rentri:stato-ente:lock:${giro}`
  }

  /**
   * Stato scritto dal rilevatore (hash `{stato, dal}` di K4) letto in modo che un ERRORE di Redis si
   * propaghi: `leggiStato` di K4 lo maschera in `SCONOSCIUTO`, e K5 non deve confondere «Redis non
   * risponde» con «nessuno stato scritto». `null` = nessuno stato (o illeggibile nel contenuto).
   */
  async leggiStatoGrezzo(
    servizio: ServizioRentri
  ): Promise<{ stato: StatoEnte; dal: Date } | null> {
    const h = await conTimeout(
      this.redis().hgetall(FinestraEsitiRedis.chiaveStato(servizio)),
      `lettura stato ${servizio}`
    )
    if (!h || !h.stato || !h.dal) return null
    if (!(STATI_ENTE as readonly string[]).includes(h.stato)) return null
    const dal = new Date(h.dal)
    if (Number.isNaN(dal.getTime())) return null
    return { stato: h.stato as StatoEnte, dal }
  }

  /** Token del lock, o `null` se un'altra istanza ha gia' il giro. Un errore Redis si propaga. */
  async acquisisciLock(giro: string, ttlMs: number): Promise<string | null> {
    const token = randomUUID()
    const esito = await conTimeout(
      this.redis().set(StatoEnteRedis.chiaveLock(giro), token, 'PX', ttlMs, 'NX'),
      `lock ${giro}`
    )
    return esito === 'OK' ? token : null
  }

  /** Mai rifiuta: un lock che non si riesce a rilasciare scade da solo. */
  async rilasciaLock(giro: string, token: string): Promise<void> {
    try {
      await conTimeout(
        this.redis().eval(
          RILASCIO_LUA,
          1,
          StatoEnteRedis.chiaveLock(giro),
          token
        ) as Promise<number>,
        `rilascio ${giro}`
      )
    } catch (errore) {
      this.logger.warn(
        `Lock ${giro} non rilasciato (scade da solo): ${errore instanceof Error ? errore.message : errore}`
      )
    }
  }

  /**
   * Registra l'esito di una sonda aggiornando i contatori consecutivi. Va chiamata sotto il lock
   * della sonda (un solo scrittore alla volta): legge e riscrive in un'unica `MULTI`.
   *
   * - `OK`: ok+1, falliti 0; `LENTA`: ok 0, falliti 0, warning; `FALLITA`: falliti+1, ok 0;
   * - `NON_VALUTABILE` (nessuna sonda fatta, 401/403): azzera i contatori e NON aggiorna
   *   `ultimaValidaMs`: una sonda cieca non deve far credere che l'ente stia bene ne' che stia male.
   * - i testi dell'ente (`warnings`, `planned`) si aggiornano solo con una risposta (OK o LENTA).
   */
  async registraSonda(servizio: ServizioRentri, s: SondaDaRegistrare): Promise<void> {
    const chiave = StatoEnteRedis.chiaveSonda(servizio)
    const attuale = await this.leggiSonda(servizio)
    const campi: Record<string, string> = {
      ultimoEsito: s.esito,
      ultimoEsitoMs: String(s.ora),
    }
    switch (s.esito) {
      case 'OK':
        campi.falliti = '0'
        campi.ok = String(attuale.okConsecutivi + 1)
        campi.warning = '0'
        break
      case 'LENTA':
        campi.falliti = '0'
        campi.ok = '0'
        campi.warning = '1'
        break
      case 'FALLITA':
        campi.falliti = String(attuale.fallitiConsecutivi + 1)
        campi.ok = '0'
        campi.warning = '0'
        break
      case 'NON_VALUTABILE':
        campi.falliti = '0'
        campi.ok = '0'
        campi.warning = '0'
        break
    }
    if (s.esito !== 'NON_VALUTABILE') campi.ultimaValidaMs = String(s.ora)
    if (s.esito === 'OK' || s.esito === 'LENTA') {
      campi.warnings = JSON.stringify(s.warnings)
      campi.planned = JSON.stringify(s.planned)
    }
    const r = await conTimeout(
      this.redis().multi().hset(chiave, campi).expire(chiave, TTL_SONDA_S).exec(),
      `registra sonda ${servizio}`
    )
    const errore = r?.find(([e]) => e)?.[0]
    if (errore) throw errore
  }

  /** Ultime sonde del servizio; nessun dato (o chiave scaduta): `SONDA_VUOTA`. Un errore Redis si propaga. */
  async leggiSonda(servizio: ServizioRentri): Promise<SondaLetta> {
    const h = await conTimeout(
      this.redis().hgetall(StatoEnteRedis.chiaveSonda(servizio)),
      `lettura sonda ${servizio}`
    )
    if (!h || Object.keys(h).length === 0) return { ...SONDA_VUOTA }
    const intero = (v: string | undefined): number => {
      const n = Number(v)
      return Number.isInteger(n) && n >= 0 ? n : 0
    }
    const tempo = (v: string | undefined): number | null => {
      const n = Number(v)
      return v !== undefined && Number.isFinite(n) && n > 0 ? n : null
    }
    return {
      fallitiConsecutivi: intero(h.falliti),
      okConsecutivi: intero(h.ok),
      warning: h.warning === '1',
      ultimaValidaMs: tempo(h.ultimaValidaMs),
      ultimoEsito: ESITI.includes(h.ultimoEsito ?? '')
        ? (h.ultimoEsito as EsitoSondaServizio)
        : null,
      ultimoEsitoMs: tempo(h.ultimoEsitoMs),
      warnings: elenco(h.warnings),
      planned: elenco(h.planned),
    }
  }
}
