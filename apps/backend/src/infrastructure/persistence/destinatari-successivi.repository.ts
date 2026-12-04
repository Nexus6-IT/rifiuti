import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import {
  DestinatarioSuccessivo,
  EsitoAggiuntaDestinatario,
  IDestinatariSuccessiviRepository,
  NuovoDestinatarioSuccessivo,
} from '../../application/rentri/destinatari-successivi.port'
import { PrismaService } from './prisma.service'

type Riga = NonNullable<
  Awaited<ReturnType<PrismaService['firDestinatarioSuccessivo']['findFirst']>>
>

function aDominio(r: Riga): DestinatarioSuccessivo {
  return {
    id: r.id,
    tenantId: r.tenantId,
    firId: r.firId,
    ordine: r.ordine,
    destinatarioId: r.destinatarioId,
    sedeId: r.sedeId,
    denominazione: r.denominazione,
    codiceFiscale: r.codiceFiscale,
    numIscrSito: r.numIscrSito,
    indirizzo: r.indirizzo,
    corpo: r.corpo as Record<string, unknown>,
    eventoInvioId: r.eventoInvioId,
    annullato: r.annullatoIl !== null,
    createdAt: r.createdAt,
  }
}

/**
 * Persistenza Prisma dei destinatari successivi di un FIR (`fir_destinatari_successivi`). Ogni query filtra anche
 * per tenant (oltre alla RLS); la FK composta `(fir, tenant)` impedisce di legare un FIR di un'altra azienda.
 */
@Injectable()
export class DestinatariSuccessiviPrismaRepository extends IDestinatariSuccessiviRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async aggiungi(
    tenantId: string,
    firId: string,
    dati: NuovoDestinatarioSuccessivo
  ): Promise<EsitoAggiuntaDestinatario> {
    return this.prisma.$transaction(async tx => {
      // Il lock sulla riga del FIR serializza le scritture concorrenti (invio + riconciliazione): senza, due
      // transazioni calcolerebbero lo stesso `ordine`. `FOR NO KEY UPDATE`: non blocca i movimenti del registro.
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      const esistenti = await tx.firDestinatarioSuccessivo.findMany({
        where: { firId, tenantId },
        select: { id: true, ordine: true, eventoInvioId: true },
      })
      const gia = esistenti.find(x => x.eventoInvioId === dati.eventoInvioId)
      if (gia) {
        const riga = await tx.firDestinatarioSuccessivo.findFirstOrThrow({
          where: { id: gia.id, tenantId },
        })
        return { creato: false, destinatario: aDominio(riga) }
      }
      const riga = await tx.firDestinatarioSuccessivo.create({
        data: {
          tenantId,
          firId,
          ordine: Math.max(0, ...esistenti.map(x => x.ordine)) + 1,
          destinatarioId: dati.destinatarioId,
          sedeId: dati.sedeId,
          denominazione: dati.denominazione,
          codiceFiscale: dati.codiceFiscale,
          numIscrSito: dati.numIscrSito,
          indirizzo: dati.indirizzo,
          corpo: dati.corpo as Prisma.InputJsonValue,
          eventoInvioId: dati.eventoInvioId,
        },
      })
      return { creato: true, destinatario: aDominio(riga) }
    })
  }

  async elenca(tenantId: string, firId: string): Promise<DestinatarioSuccessivo[]> {
    const righe = await this.prisma.firDestinatarioSuccessivo.findMany({
      where: { tenantId, firId },
      orderBy: { ordine: 'asc' },
    })
    return righe.map(aDominio)
  }

  async annullaUltimo(tenantId: string, firId: string): Promise<boolean> {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      const ultimo = await tx.firDestinatarioSuccessivo.findFirst({
        where: { tenantId, firId, annullatoIl: null },
        orderBy: { ordine: 'desc' },
        select: { id: true },
      })
      if (!ultimo) return false
      await tx.firDestinatarioSuccessivo.updateMany({
        where: { id: ultimo.id, tenantId, annullatoIl: null },
        data: { annullatoIl: new Date() },
      })
      return true
    })
  }
}
