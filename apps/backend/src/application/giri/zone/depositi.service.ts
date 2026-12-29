// Deposito di partenza dei mezzi, uno per trasportatore dell'azienda.
import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { trasportatoriDellAzienda, type TrasportatoreAzienda } from './trasportatori-azienda'
import {
  DepositoDatiNonValidiError,
  TrasportatoreSenzaDepositoError,
  type DepositoVista,
} from './zone.tipi'

type Tx = Prisma.TransactionClient

type Sede = {
  id: string
  denominazione: string | null
  via: string
  civico: string
  cap: string
  comune: string
  provincia: string
  attiva: boolean
}

const indirizzo = (s: Sede) => `${s.via} ${s.civico}, ${s.cap} ${s.comune} (${s.provincia})`

const etichetta = (s: Sede) =>
  s.denominazione ? `${s.denominazione} - ${indirizzo(s)}` : indirizzo(s)

@Injectable()
export class DepositiService {
  constructor(private readonly prisma: PrismaService) {}

  async elenca(tenantId: string): Promise<DepositoVista[]> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx =>
        this.viste(tx, tenantId, await trasportatoriDellAzienda(tx, tenantId))
      )
    )
  }

  /** `sedeId` null = si torna alla sede principale. */
  async imposta(
    tenantId: string,
    trasportatoreId: string,
    sedeId: string | null
  ): Promise<DepositoVista> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const trovato = (await trasportatoriDellAzienda(tx, tenantId)).find(
          t => t.id === trasportatoreId
        )
        if (!trovato) throw new TrasportatoreSenzaDepositoError()
        if (sedeId) {
          const sede = await tx.sedeDitta.findFirst({
            where: {
              id: sedeId,
              tenantId,
              attiva: true,
              ditta: { trasportatori: { some: { id: trasportatoreId } } },
            },
            select: { id: true },
          })
          if (!sede) throw new DepositoDatiNonValidiError()
        }
        await tx.trasportatore.updateMany({
          where: { id: trasportatoreId, tenantId },
          data: { depositoSedeId: sedeId },
        })
        const aggiornati = (await trasportatoriDellAzienda(tx, tenantId)).filter(
          t => t.id === trasportatoreId
        )
        const [vista] = await this.viste(tx, tenantId, aggiornati)
        return vista
      })
    )
  }

  private async viste(
    tx: Tx,
    tenantId: string,
    trasportatori: TrasportatoreAzienda[]
  ): Promise<DepositoVista[]> {
    const righe = await tx.trasportatore.findMany({
      where: { tenantId, id: { in: trasportatori.map(t => t.id) } },
      select: {
        id: true,
        depositoSedeId: true,
        ditta: {
          select: {
            ragioneSociale: true,
            sedi: { orderBy: [{ principale: 'desc' }, { comune: 'asc' }, { id: 'asc' }] },
          },
        },
      },
    })
    const scelti = new Map(trasportatori.map(t => [t.id, t.depositoSedeId]))
    return righe
      .map(r => {
        const sedeId = scelti.get(r.id)!
        const sede = r.ditta.sedi.find(s => s.id === sedeId)!
        return {
          trasportatoreId: r.id,
          ragioneSociale: r.ditta.ragioneSociale,
          sedeId,
          indirizzo: indirizzo(sede),
          predefinito: r.depositoSedeId === null,
          // La sede in uso resta in elenco anche se nel frattempo è stata disattivata.
          sediDisponibili: r.ditta.sedi
            .filter(s => s.attiva || s.id === sedeId)
            .map(s => ({ id: s.id, etichetta: etichetta(s) })),
        }
      })
      .sort((a, b) => a.ragioneSociale.localeCompare(b.ragioneSociale, 'it'))
  }
}
