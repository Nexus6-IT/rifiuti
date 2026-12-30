// «Segna come risolto» su un arrivo scartato (4.5p): la voce lascia l'elenco e passa fra i risolti, con
// chi, quando e perche'. Non si cancella nulla, e la riconciliazione non la riapre piu'. Una nuova
// consegna della stessa fattura e' un altro evento: se viene scartata torna in elenco.
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { PREFISSO_SCARTATA } from './lettura-fatture-ricevute.service'

@Injectable()
export class RisolviArrivoScartatoService {
  constructor(private readonly prisma: PrismaService) {}

  async risolvi(tenantId: string, utenteId: string, id: string, motivo: string): Promise<void> {
    await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const [risolto] = await tx.$queryRaw<{ esito: string }[]>`
          UPDATE "eventi_sdi_ricevuti"
          SET risolto_il = now(), risolto_da = ${utenteId}::uuid, risolto_motivo = ${motivo}
          WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
            AND esito_elaborazione LIKE ${`${PREFISSO_SCARTATA}%`} AND risolto_il IS NULL
          RETURNING esito_elaborazione AS esito`
        if (!risolto) {
          const [gia] = await tx.$queryRaw<{ risolto: boolean }[]>`
            SELECT risolto_il IS NOT NULL AS risolto FROM "eventi_sdi_ricevuti"
            WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid`
          throw gia?.risolto
            ? new ConflictException({
                error: 'ARRIVO_GIA_RISOLTO',
                message: 'L’arrivo è già segnato come risolto.',
              })
            : new NotFoundException({
                error: 'ARRIVO_NON_TROVATO',
                message: 'Arrivo scartato non trovato.',
              })
        }
        await tx.activityLog.create({
          data: {
            tenantId,
            userId: utenteId,
            action: 'SDI_ARRIVO_SCARTATO_RISOLTO',
            description: 'Fatture ricevute: arrivo scartato segnato come risolto',
            metadata: {
              eventoId: id,
              scarto: risolto.esito.slice(PREFISSO_SCARTATA.length),
              motivo,
            },
          },
        })
      })
    )
  }
}
