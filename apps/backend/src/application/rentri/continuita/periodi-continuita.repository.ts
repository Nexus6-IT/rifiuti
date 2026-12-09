import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantContext } from '../../../core/context/tenant-context'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { ContinuitaGiaAttivaError, ContinuitaNonAttivaError } from './continuita-errori'

/** Periodo di continuita' RENTRI di un'azienda (`rentri_continuita_periodi`). */
export interface PeriodoContinuita {
  id: string
  tenantId: string
  apertoIl: Date
  /** Null = aperto dal sistema. */
  apertoDa: string | null
  motivoApertura: string
  /** Copia dello stato dell'ente per servizio all'apertura: l'evidenza per quell'azienda. */
  statoEnteAllApertura: Record<string, string>
  chiusoIl: Date | null
  chiusoDa: string | null
  motivoChiusura: string | null
  elencoCompletoIl: Date | null
}

export interface DatiApertura {
  apertoDa: string
  motivo: string
  statoEnte: Record<string, string>
}

export interface DatiChiusura {
  chiusoDa: string
  motivo: string | null
}

export const AZIONE_CONTINUITA_ATTIVATA = 'RENTRI_CONTINUITA_ATTIVATA'
export const AZIONE_CONTINUITA_DISATTIVATA = 'RENTRI_CONTINUITA_DISATTIVATA'

/** Violazione dell'unico parziale «un solo periodo aperto per azienda» (Prisma P2002 o SQLSTATE 23505). */
function eViolazioneUnico(errore: unknown): boolean {
  if (errore instanceof Prisma.PrismaClientKnownRequestError) return errore.code === 'P2002'
  return (errore as { code?: unknown } | null)?.code === '23505'
}

/**
 * Periodi di continuita' (K6). Ogni metodo gira nel `TenantContext` dell'azienda indicata (RLS ENABLE+FORCE
 * sulla tabella: un'azienda non vede il periodo di un'altra) e scrive l'audit generale (`activity_logs`) nella
 * STESSA transaction del cambio: un cambio senza traccia non esiste.
 */
@Injectable()
export class PeriodiContinuitaRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Il periodo aperto dell'azienda, o null. */
  async trovaAperto(tenantId: string): Promise<PeriodoContinuita | null> {
    return this.nelTenant(tenantId, async () => {
      const riga = await this.prisma.rentriContinuitaPeriodo.findFirst({
        where: { tenantId, chiusoIl: null },
      })
      return riga ? this.comeDominio(riga) : null
    })
  }

  /** Gli ultimi periodi (aperto compreso), dal piu' recente. */
  async elenca(tenantId: string, limite = 10): Promise<PeriodoContinuita[]> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.rentriContinuitaPeriodo.findMany({
        where: { tenantId },
        orderBy: { apertoIl: 'desc' },
        take: limite,
      })
      return righe.map(r => this.comeDominio(r))
    })
  }

  /** Apre un periodo. `ContinuitaGiaAttivaError` se ce n'e' gia' uno aperto. */
  async apri(tenantId: string, dati: DatiApertura): Promise<PeriodoContinuita> {
    return this.nelTenant(tenantId, async () => {
      try {
        return await this.prisma.$transaction(async tx => {
          const riga = await tx.rentriContinuitaPeriodo.create({
            data: {
              tenantId,
              apertoDa: dati.apertoDa,
              motivoApertura: dati.motivo,
              statoEnteAllApertura: dati.statoEnte,
            },
          })
          await tx.activityLog.create({
            data: {
              tenantId,
              userId: dati.apertoDa,
              action: AZIONE_CONTINUITA_ATTIVATA,
              description: 'Continuità RENTRI attivata',
              metadata: { periodoId: riga.id, motivo: dati.motivo, statoEnte: dati.statoEnte },
            },
          })
          return this.comeDominio(riga)
        })
      } catch (errore) {
        if (eViolazioneUnico(errore)) throw new ContinuitaGiaAttivaError()
        throw errore
      }
    })
  }

  /** Chiude il periodo aperto. `ContinuitaNonAttivaError` se non ce n'e'. */
  async chiudi(tenantId: string, dati: DatiChiusura): Promise<PeriodoContinuita> {
    return this.nelTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        // Una sola chiusura: la condizione `chiuso_il IS NULL` nell'UPDATE decide fra due richieste insieme.
        // `now()` del database (non l'orologio dell'applicazione): il CHECK `chiuso_il >= aperto_il` lo
        // confronta con `aperto_il`, che e' dello stesso orologio.
        const chiusi = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE rentri_continuita_periodi
             SET chiuso_il = GREATEST(now(), aperto_il), chiuso_da = ${dati.chiusoDa}::uuid,
                 motivo_chiusura = ${dati.motivo}
           WHERE tenant_id = ${tenantId}::uuid AND chiuso_il IS NULL
          RETURNING id::text AS id`
        if (chiusi.length === 0) throw new ContinuitaNonAttivaError()
        const riga = await tx.rentriContinuitaPeriodo.findFirstOrThrow({
          where: { id: chiusi[0].id, tenantId },
        })
        await tx.activityLog.create({
          data: {
            tenantId,
            userId: dati.chiusoDa,
            action: AZIONE_CONTINUITA_DISATTIVATA,
            description: 'Continuità RENTRI disattivata',
            metadata: { periodoId: riga.id, motivo: dati.motivo },
          },
        })
        return this.comeDominio(riga)
      })
    )
  }

  /** `TenantContext` esplicito: la RLS opera sull'azienda indicata, mai su quella lasciata da altri. */
  private nelTenant<R>(tenantId: string, fn: () => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, fn)
  }

  private comeDominio(r: {
    id: string
    tenantId: string
    apertoIl: Date
    apertoDa: string | null
    motivoApertura: string
    statoEnteAllApertura: Prisma.JsonValue
    chiusoIl: Date | null
    chiusoDa: string | null
    motivoChiusura: string | null
    elencoCompletoIl: Date | null
  }): PeriodoContinuita {
    return { ...r, statoEnteAllApertura: r.statoEnteAllApertura as Record<string, string> }
  }
}
