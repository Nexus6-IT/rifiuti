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
  leggi(tenantId: string): Promise<CopiaSenzaFirLocale[]>
}

export const chiaveVistaSenzaFirLocale = (tenantId: string): string =>
  `rentri:copie-digitali:senza-fir:${tenantId}`

/** Il giro e' ogni 6 ore: se per una settimana nessun giro riesce, la vista non e' piu' affidabile e sparisce. */
export const TTL_VISTA_SENZA_FIR_S = 7 * 24 * 3600

/** In memoria del processo: SOLO per i test. In produzione una memoria per processo divergerebbe (job e API). */
export class VistaSenzaFirLocaleInMemoria implements IVistaSenzaFirLocale {
  private readonly dati = new Map<string, { copie: CopiaSenzaFirLocale[]; scade: number }>()

  async salva(tenantId: string, copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    this.dati.set(tenantId, {
      copie: copie.map(c => ({ ...c })),
      scade: Date.now() + TTL_VISTA_SENZA_FIR_S * 1000,
    })
  }

  async leggi(tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    const v = this.dati.get(tenantId)
    if (!v || v.scade <= Date.now()) return []
    return v.copie.map(c => ({ ...c }))
  }
}

/**
 * Predefinita quando nessuno passa una vista (script e test che costruiscono i use case a mano): niente Redis,
 * quindi niente vista. Lancia, cosi' chi legge risponde con un elenco vuoto e un avviso e chi avvisa salta il giro:
 * non esiste una memoria locale che diverge in silenzio dalle altre istanze.
 */
export class VistaSenzaFirLocaleNonDisponibile implements IVistaSenzaFirLocale {
  async salva(_tenantId: string, _copie: readonly CopiaSenzaFirLocale[]): Promise<void> {
    throw new Error('Vista delle copie senza FIR locale non disponibile: Redis non configurato')
  }

  async leggi(_tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    throw new Error('Vista delle copie senza FIR locale non disponibile: Redis non configurato')
  }
}

export const VISTA_SENZA_FIR_PREDEFINITA = new VistaSenzaFirLocaleNonDisponibile()

type ClienteRedisMinimo = Pick<Redis | Cluster, 'get' | 'set'>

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

  async leggi(tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    const grezzo = await this.cliente().get(chiaveVistaSenzaFirLocale(tenantId))
    if (!grezzo) return []
    try {
      const v = JSON.parse(grezzo) as unknown
      return Array.isArray(v) ? (v as CopiaSenzaFirLocale[]) : []
    } catch {
      return []
    }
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

  leggi(tenantId: string): Promise<CopiaSenzaFirLocale[]> {
    return this.delega.leggi(tenantId)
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
  /** Copie digitali con FIR locale ancora da confermare. */
  digitaliDaConfermare: number
  /** Copie cartacee ricevute con FIR locale ancora da confermare. */
  cartaceeDaConfermare: number
  /** Copie (digitali e cartacee) che l'ente mostra e di cui non c'e' un FIR locale. */
  senzaFirLocale: number
}

const PREFISSO_FIRMA = 'copie-rentri:'

export const firmaConteggi = (c: ConteggiCopieDaGestire): string =>
  `${PREFISSO_FIRMA}${c.digitaliDaConfermare}.${c.cartaceeDaConfermare}.${c.senzaFirLocale}`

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

  /** Le notifiche create (0 se i conteggi non sono cambiati). Va chiamato nel contesto dell'azienda. */
  async valuta(tenantId: string): Promise<number> {
    const orfaneDigitali = await this.vista.leggi(tenantId)
    return await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`copie_rentri_avviso:${tenantId}`}, 0))`
      const [digitaliDaConfermare, cartaceeDaConfermare, cartaceeOrfane] = await Promise.all([
        tx.firCopiaRentri.count({ where: { tenantId, stato: 'DA_CONFERMARE' } }),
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
        return 0
      }

      const ultima = await tx.notification.findFirst({
        where: { tenantId, type: 'COPIE_RENTRI_DA_GESTIRE' },
        orderBy: { createdAt: 'desc' },
        select: { relatedEntityType: true },
      })
      if (ultima?.relatedEntityType === firma) return 0

      const admin = await tx.user.findMany({
        where: { tenantId, role: 'ADMIN' },
        select: { id: true },
      })
      if (admin.length === 0) {
        this.logger.warn('Copie RENTRI da gestire: nessun ADMIN a cui scrivere', { tenantId })
        return 0
      }
      const parti = [
        plurale(conteggi.digitaliDaConfermare, 'copia digitale', 'copie digitali') +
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
      return admin.length
    })
  }
}
