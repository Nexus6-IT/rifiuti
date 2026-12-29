import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { SedeNonTrovataError } from '../../../core/domain/errors'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { CoordinateSediRepository } from './coordinate-sedi.repository'
import type { FiltroCoordinate, Punto, SedeCoordinate } from './coordinate.tipi'

/** Pagina delle coordinate: elenco, punto messo a mano, ricalcolo. Non chiama mai la geocodifica. */
@Injectable()
export class CoordinateSediService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: CoordinateSediRepository
  ) {}

  elenca(tenantId: string, filtro: FiltroCoordinate): Promise<SedeCoordinate[]> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(tx => this.repo.elenca(tx, tenantId, filtro))
    )
  }

  impostaManuale(tenantId: string, sedeId: string, punto: Punto): Promise<SedeCoordinate> {
    return this.modifica(tenantId, sedeId, tx =>
      this.repo.impostaManuale(tx, tenantId, sedeId, punto)
    )
  }

  /** Azzera il punto: la sede torna in coda e la calcola il prossimo giro del job. */
  ricalcola(tenantId: string, sedeId: string): Promise<SedeCoordinate> {
    return this.modifica(tenantId, sedeId, tx => this.repo.azzera(tx, tenantId, sedeId))
  }

  private modifica(
    tenantId: string,
    sedeId: string,
    scrivi: (tx: Prisma.TransactionClient) => Promise<boolean>
  ): Promise<SedeCoordinate> {
    return nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        if (!(await scrivi(tx))) throw new SedeNonTrovataError()
        const vista = await this.repo.leggi(tx, tenantId, sedeId)
        if (!vista) throw new SedeNonTrovataError()
        return vista
      })
    )
  }
}
