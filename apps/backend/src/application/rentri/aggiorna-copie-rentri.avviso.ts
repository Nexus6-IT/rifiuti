import { Injectable, OnModuleDestroy } from '@nestjs/common'
import type { Cluster, Redis } from 'ioredis'
import { RedisConfig } from '../../infrastructure/cache/redis.config'
import { LoggerService } from '../../core/logger/logger.service'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import type { RuoloCopia } from './copie-rentri.port'

/** Una copia che l'ente ci mostra e di cui non c'e' un FIR locale: si riferisce, non si registra. */
export interface CopiaSenzaFirLocale {
  numeroFir: string
  identificativoEnte: string
  ruolo: RuoloCopia
}

/**
 * Le copie digitali senza FIR locale lette dall'ultimo giro. Non hanno una riga propria (`fir_copie_rentri` richiede
 * il FIR) e non si vuole una tabella nuova: si tengono qui, sostituite a ogni giro completo. Le copie cartacee senza
 * FIR locale stanno gia' in `fir_copie_cartacee_rentri` (`fir_id` nullo).
 */
export interface IVistaSenzaFirLocale {
  salva(tenantId: string, copie: readonly CopiaSenzaFirLocale[]): Promise<void>
  /** `null` = vista mai salvata o scaduta (non si sa): diverso da `[]` = «nessuna copia senza FIR». */
  leggi(tenantId: string): Promise<CopiaSenzaFirLocale[] | null>
  /**
   * La firma dei conteggi dell'ULTIMO avviso mandato all'azienda, tenuta qui e non solo nella notifica: se l'utente
   * cancella la notifica, o la pulizia dopo 30 giorni la toglie, a parita' di conteggi non si riavvisa.
   */
  leggiFirma(tenantId: string): Promise<string | null>
  salvaFirma(tenantId: string, firma: string): Promise<void>
  /** Giri digitali INCOMPLETI di fila per l'azienda (l'ente rifiuta le letture): restituisce il nuovo totale. */
  incrementaGiriIncompleti(tenantId: string): Promise<number>
  azzeraGiriIncompleti(tenantId: string): Promise<void>
}

export const chiaveVistaSenzaFirLocale = (tenantId: string): string =>
  `rentri:copie-digitali:senza-fir:${tenantId}`

export const chiaveFirmaAvviso = (tenantId: string): string =>
  `rentri:copie-avviso:firma:${tenantId}`

export const chiaveGiriIncompleti = (tenantId: string): string =>
  `rentri:copie-digitali:giri-incompleti:${tenantId}`

/**
 * Dopo tanti giri digitali incompleti di fila (4 = 24 ore con il giro ogni 6) si smette di aspettare le digitali:
 * si avvisa sulle sole cartacee, con le digitali «non disponibili».
 */
export const SOGLIA_GIRI_DIGITALI_INCOMPLETI = 4

/** Piu' della pulizia delle notifiche (30 giorni): la firma deve sopravvivere alla notifica che descrive. */
export const TTL_FIRMA_AVVISO_S = 90 * 24 * 3600

/** Il giro e' ogni 6 ore: se per una settimana nessun giro riesce, la vista non e' piu' affidabile e sparisce. */
export const TTL_VISTA_SENZA_FIR_S = 7 * 24 * 3600

/** In memoria del processo: SOLO per i test. In produzione una memoria per processo divergerebbe (job e API). */
export class VistaSenzaFirLocaleInMemoria implements IVistaSenzaFirLocale {
  private readonly dati = new Map<string, { copie: CopiaSenzaFirLocale[]; scade: number }>()
  private readonly firme = new Map<string, string>()
  private readonly incompleti = new Map<string, number>()

  async salva(tenantId: string, copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    this.dati.set(tenantId, {
      copie: copie.map(c => ({ ...c })),
      scade: Date.now() + TTL_VISTA_SENZA_FIR_S * 1000,
    })
  }

  async leggi(tenantId: string): Promise<CopiaSenzaFirLocale[] | null> {
    const v = this.dati.get(tenantId)
    if (!v || v.scade <= Date.now()) return null
    return v.copie.map(c => ({ ...c }))
  }

  async leggiFirma(tenantId: string): Promise<string | null> {
    return this.firme.get(tenantId) ?? null
  }

  async salvaFirma(tenantId: string, firma: string): Promise<void> {
    this.firme.set(tenantId, firma)
  }

  async incrementaGiriIncompleti(tenantId: string): Promise<number> {
    const n = (this.incompleti.get(tenantId) ?? 0) + 1
    this.incompleti.set(tenantId, n)
    return n
  }

  async azzeraGiriIncompleti(tenantId: string): Promise<void> {
    this.incompleti.delete(tenantId)
  }
}

/**
 * Predefinita quando nessuno passa una vista (script e test che costruiscono i use case a mano): niente Redis,
 * quindi niente vista. Lancia, cosi' chi legge risponde con un elenco vuoto e un avviso e chi avvisa salta il giro:
 * non esiste una memoria locale che diverge in silenzio dalle altre istanze.
 */
export class VistaSenzaFirLocaleNonDisponibile implements IVistaSenzaFirLocale {
  private nonDisponibile(): never {
    throw new Error('Vista delle copie senza FIR locale non disponibile: Redis non configurato')
  }

  async salva(_tenantId: string, _copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    this.nonDisponibile()
  }

  async leggi(_tenantId: string): Promise<CopiaSenzaFirLocale[] | null> {
    return this.nonDisponibile()
  }

  async leggiFirma(_tenantId: string): Promise<string | null> {
    return this.nonDisponibile()
  }

  async salvaFirma(_tenantId: string, _firma: string): Promise<void> {
    this.nonDisponibile()
  }

  async incrementaGiriIncompleti(_tenantId: string): Promise<number> {
    return this.nonDisponibile()
  }

  async azzeraGiriIncompleti(_tenantId: string): Promise<void> {
    this.nonDisponibile()
  }
}

export const VISTA_SENZA_FIR_PREDEFINITA = new VistaSenzaFirLocaleNonDisponibile()

type ClienteRedisMinimo = Pick<Redis | Cluster, 'get' | 'set' | 'incr' | 'expire' | 'del'>

/** Su Redis: `SET chiave json EX 7gg`, nessuna migration. Con Redis giu' lancia: lo gestiscono i chiamanti. */
export class VistaSenzaFirLocaleRedis implements IVistaSenzaFirLocale {
  constructor(private readonly cliente: () => ClienteRedisMinimo) {}

  async salva(tenantId: string, copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    await this.cliente().set(
      chiaveVistaSenzaFirLocale(tenantId),
      JSON.stringify(copie),
      'EX',
      TTL_VISTA_SENZA_FIR_S
    )
  }

  async leggi(tenantId: string): Promise<CopiaSenzaFirLocale[] | null> {
    const grezzo = await this.cliente().get(chiaveVistaSenzaFirLocale(tenantId))
    if (!grezzo) return null
    try {
      const v = JSON.parse(grezzo) as unknown
      return Array.isArray(v) ? (v as CopiaSenzaFirLocale[]) : null
    } catch {
      return null
    }
  }

  async leggiFirma(tenantId: string): Promise<string | null> {
    return (await this.cliente().get(chiaveFirmaAvviso(tenantId))) ?? null
  }

  async salvaFirma(tenantId: string, firma: string): Promise<void> {
    await this.cliente().set(chiaveFirmaAvviso(tenantId), firma, 'EX', TTL_FIRMA_AVVISO_S)
  }

  async incrementaGiriIncompleti(tenantId: string): Promise<number> {
    const redis = this.cliente()
    const n = await redis.incr(chiaveGiriIncompleti(tenantId))
    await redis.expire(chiaveGiriIncompleti(tenantId), TTL_VISTA_SENZA_FIR_S)
    return n
  }

  async azzeraGiriIncompleti(tenantId: string): Promise<void> {
    await this.cliente().del(chiaveGiriIncompleti(tenantId))
  }
}

export const VISTA_SENZA_FIR_LOCALE = Symbol('VISTA_SENZA_FIR_LOCALE')

/** Provider Nest: UNA vista su Redis per tutto il processo (use case, controller, job), client creato in modo pigro. */
@Injectable()
export class VistaSenzaFirLocaleProvider implements IVistaSenzaFirLocale, OnModuleDestroy {
  private client: Redis | Cluster | null = null
  private readonly delega = new VistaSenzaFirLocaleRedis(() => this.cliente())

  constructor(private readonly redisConfig: RedisConfig) {}

  salva(tenantId: string, copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    return this.delega.salva(tenantId, copie)
  }

  leggi(tenantId: string): Promise<CopiaSenzaFirLocale[] | null> {
    return this.delega.leggi(tenantId)
  }

  leggiFirma(tenantId: string): Promise<string | null> {
    return this.delega.leggiFirma(tenantId)
  }

  salvaFirma(tenantId: string, firma: string): Promise<void> {
    return this.delega.salvaFirma(tenantId, firma)
  }

  incrementaGiriIncompleti(tenantId: string): Promise<number> {
    return this.delega.incrementaGiriIncompleti(tenantId)
  }

  azzeraGiriIncompleti(tenantId: string): Promise<void> {
    return this.delega.azzeraGiriIncompleti(tenantId)
  }

  private cliente(): ClienteRedisMinimo {
    if (!this.client) {
      const nuovo = this.redisConfig.createClient()
      // Un errore di connessione non e' un'eccezione non gestita: i comandi falliscono e i chiamanti lo sanno.
      nuovo.on('error', () => undefined)
      this.client = nuovo
    }
    return this.client as ClienteRedisMinimo
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client) await this.client.quit().catch(() => undefined)
  }
}

export interface ConteggiCopieDaGestire {
  /** Copie digitali con FIR locale ancora da confermare; `null` = non disponibile (l'ente non risponde). */
  digitaliDaConfermare: number | null
  /** Copie cartacee ricevute con FIR locale ancora da confermare. */
  cartaceeDaConfermare: number
  /** Copie (digitali e cartacee) che l'ente mostra e di cui non c'e' un FIR locale. */
  senzaFirLocale: number
}

const PREFISSO_FIRMA = 'copie-rentri:'

export const firmaConteggi = (c: ConteggiCopieDaGestire): string =>
  `${PREFISSO_FIRMA}${c.digitaliDaConfermare ?? '?'}.${c.cartaceeDaConfermare}.${c.senzaFirLocale}`

const FIRMA_ZERO = firmaConteggi({
  digitaliDaConfermare: 0,
  cartaceeDaConfermare: 0,
  senzaFirLocale: 0,
})

const plurale = (n: number, uno: string, molti: string): string => `${n} ${n === 1 ? uno : molti}`

/**
 * L'avviso agli ADMIN delle copie RENTRI da gestire (Q2 = A): una notifica per azienda a ogni CAMBIO dei conteggi,
 * mai una a ogni giro, con soli conteggi (nessun dato del FIR).
 *
 * La firma dei conteggi sta in `related_entity_type` della notifica: l'ultima notifica dell'azienda dice che cosa
 * si e' gia' comunicato, senza tabelle ne' Redis. Quando tutto torna a posto la firma delle notifiche precedenti
 * si azzera, cosi' un problema nuovo con gli stessi numeri avvisa di nuovo. Un lock di transazione per azienda
 * rende il giro idempotente se due giri partono insieme (job e «Controlla le copie» dell'utente).
 */
export class AvvisoCopieRentri {
  constructor(
    private readonly prisma: PrismaService,
    readonly vista: IVistaSenzaFirLocale,
    private readonly logger: Pick<LoggerService, 'warn'>
  ) {}

  /**
   * Le notifiche create (0 se i conteggi non sono cambiati). Va chiamato nel contesto dell'azienda.
   *
   * Che cosa si e' gia' comunicato lo dicono DUE fonti, e basta che una combaci per non riavvisare:
   * la firma salvata in Redis (sopravvive alla cancellazione o alla pulizia della notifica) e l'ultima notifica
   * dell'azienda, anche se gia' letta (copre Redis che non risponde). Un cambio vero avvisa sempre, anche in calo.
   *
   * Redis resta FUORI dalla transazione del database (timeout di 5 secondi, lock tenuto): la vista e la firma si
   * leggono prima, la firma si scrive solo DOPO un commit riuscito (se il commit fallisce il giro dopo avvisa). Il
   * lock di transazione continua a rendere idempotente il confronto con l'ultima notifica: due giri insieme non
   * producono due avvisi anche se hanno letto la stessa firma vecchia. Costo: la vista puo' essere piu' vecchia di
   * un istante (corretta al giro dopo). Se la vista manca o e' scaduta (`null`) non si sa quante siano le copie senza
   * FIR: nessun avviso e firma intatta. Con `digitaliNonDisponibili` (l'ente non completa il giro digitale da molte
   * ore) si avvisa sulle sole cartacee e le digitali risultano «non disponibili».
   */
  async valuta(tenantId: string, opzioni?: { digitaliNonDisponibili?: boolean }): Promise<number> {
    const soloCartacee = opzioni?.digitaliNonDisponibili === true
    const orfaneDigitali = soloCartacee ? [] : await this.vista.leggi(tenantId)
    if (orfaneDigitali === null) {
      this.logger.warn('Copie RENTRI da gestire: vista non disponibile, nessun avviso', {
        tenantId,
      })
      return 0
    }
    const firmaSalvata = await this.leggiFirmaSalvata(tenantId)

    const esito = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`copie_rentri_avviso:${tenantId}`}, 0))`
      const [digitaliDaConfermare, cartaceeDaConfermare, cartaceeOrfane] = await Promise.all([
        soloCartacee
          ? Promise.resolve(null)
          : tx.firCopiaRentri.count({ where: { tenantId, stato: 'DA_CONFERMARE' } }),
        tx.firCopiaCartaceaRentri.count({
          where: { tenantId, verso: 'RICEVUTA', stato: 'DA_CONFERMARE', firId: { not: null } },
        }),
        tx.firCopiaCartaceaRentri.count({
          where: { tenantId, verso: 'RICEVUTA', stato: 'DA_CONFERMARE', firId: null },
        }),
      ])
      const conteggi: ConteggiCopieDaGestire = {
        digitaliDaConfermare,
        cartaceeDaConfermare,
        senzaFirLocale: orfaneDigitali.length + cartaceeOrfane,
      }
      const firma = firmaConteggi(conteggi)

      if (firma === FIRMA_ZERO) {
        await tx.notification.updateMany({
          where: {
            tenantId,
            type: 'COPIE_RENTRI_DA_GESTIRE',
            relatedEntityType: { not: FIRMA_ZERO },
          },
          data: { relatedEntityType: FIRMA_ZERO },
        })
        return { creati: 0, firmaDaSalvare: FIRMA_ZERO }
      }

      const ultima = await tx.notification.findFirst({
        where: { tenantId, type: 'COPIE_RENTRI_DA_GESTIRE' },
        orderBy: { createdAt: 'desc' },
        select: { relatedEntityType: true },
      })
      if (firma === firmaSalvata || firma === ultima?.relatedEntityType) {
        return { creati: 0, firmaDaSalvare: null }
      }

      const admin = await tx.user.findMany({
        where: { tenantId, role: 'ADMIN', disabilitatoIl: null },
        select: { id: true },
      })
      if (admin.length === 0) {
        this.logger.warn('Copie RENTRI da gestire: nessun ADMIN a cui scrivere', { tenantId })
        return { creati: 0, firmaDaSalvare: null }
      }
      const parti = [
        conteggi.digitaliDaConfermare === null
          ? 'copie digitali non disponibili'
          : plurale(conteggi.digitaliDaConfermare, 'copia digitale', 'copie digitali') +
            ' da confermare',
        plurale(conteggi.cartaceeDaConfermare, 'copia cartacea', 'copie cartacee') +
          ' da confermare',
        `${plurale(conteggi.senzaFirLocale, 'copia', 'copie')} senza FIR in WasteFlow`,
      ]
      await tx.notification.createMany({
        data: admin.map(u => ({
          tenantId,
          userId: u.id,
          type: 'COPIE_RENTRI_DA_GESTIRE' as const,
          title: 'Copie RENTRI da gestire',
          message: `${parti.join('; ')}.`,
          severity: 'WARNING' as const,
          relatedEntityType: firma,
          actionUrl: '/rentri/copie-cartacee?scheda=da-gestire',
          isRead: false,
        })),
      })
      return { creati: admin.length, firmaDaSalvare: firma }
    })

    // Dopo il commit: se la transazione fallisce qui non si arriva, e il giro dopo riavvisa.
    if (esito.firmaDaSalvare) await this.salvaFirma(tenantId, esito.firmaDaSalvare)
    return esito.creati
  }

  private async leggiFirmaSalvata(tenantId: string): Promise<string | null> {
    try {
      return await this.vista.leggiFirma(tenantId)
    } catch {
      return null // Redis non risponde: resta l'ultima notifica
    }
  }

  private async salvaFirma(tenantId: string, firma: string): Promise<void> {
    try {
      await this.vista.salvaFirma(tenantId, firma)
    } catch (errore) {
      this.logger.warn('Firma dell avviso delle copie RENTRI non salvata', {
        tenantId,
        errore: errore instanceof Error ? errore.message : String(errore),
      })
    }
  }
}
