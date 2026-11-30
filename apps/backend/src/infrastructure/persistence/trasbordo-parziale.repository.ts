import { Injectable } from '@nestjs/common'
import {
  FiglioTrasbordoParziale,
  ITrasbordoParzialeRepository,
  OrigineTrasbordoParziale,
} from '../../application/rentri/trasbordo-parziale.port'
import { PrismaService } from './prisma.service'

/**
 * Persistenza Prisma del legame figlio -> origine di un trasbordo parziale (colonne `rentri_trasbordo_origine_*`
 * di `firs`). Ogni query filtra anche per tenant (oltre alla RLS); la FK composta `(origine, tenant)` impedisce di
 * legare FIR di aziende diverse.
 */
@Injectable()
export class TrasbordoParzialePrismaRepository extends ITrasbordoParzialeRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async collega(
    tenantId: string,
    figlioFirId: string,
    origine: OrigineTrasbordoParziale
  ): Promise<void> {
    // UN SOLO UPDATE condizionato: collega solo se il figlio non ha ancora un'origine, oppure ha la stessa
    // (idempotenza). Un'origine diversa non si riassegna mai: `count` 0 e il legame non coincide = errore.
    // Niente `versione`: sono colonne fuori dall'aggregate, che il suo `save` non riscrive mai.
    const { count } = await this.prisma.fIR.updateMany({
      where: {
        id: figlioFirId,
        tenantId,
        OR: [
          { rentriTrasbordoOrigineFirId: null },
          { rentriTrasbordoOrigineFirId: origine.origineFirId },
        ],
      },
      data: {
        rentriTrasbordoOrigineFirId: origine.origineFirId,
        rentriTrasbordoOrigineNumero: origine.origineNumero,
        rentriTrasbordoCausale: origine.causale,
      },
    })
    if (count === 0) {
      throw new Error(
        `Impossibile legare il FIR ${figlioFirId} all'origine ${origine.origineFirId}: FIR inesistente o gia legato a un altro FIR d'origine`
      )
    }
  }

  async leggiOrigine(tenantId: string, firId: string): Promise<OrigineTrasbordoParziale | null> {
    const r = await this.prisma.fIR.findFirst({
      where: { id: firId, tenantId },
      select: {
        rentriTrasbordoOrigineFirId: true,
        rentriTrasbordoOrigineNumero: true,
        rentriTrasbordoCausale: true,
      },
    })
    if (!r?.rentriTrasbordoOrigineFirId) return null
    return {
      origineFirId: r.rentriTrasbordoOrigineFirId,
      origineNumero: r.rentriTrasbordoOrigineNumero ?? '',
      causale: r.rentriTrasbordoCausale ?? '',
    }
  }

  async elencaFigli(tenantId: string, origineFirId: string): Promise<FiglioTrasbordoParziale[]> {
    const righe = await this.prisma.fIR.findMany({
      // Anche gli ANNULLATI, col flag: l'ente puo' annullare un figlio gia' dichiarato sull'origine (e allora conta
      // ancora nel residuo), quindi la decisione sta nel chiamante, che sa cosa l'ente ha ricevuto.
      where: { tenantId, rentriTrasbordoOrigineFirId: origineFirId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        firNumber: true,
        rentriNumeroFir: true,
        rentriStatoFormulario: true,
        quantity: true,
        unit: true,
        status: true,
        rentriTrasbordoCausale: true,
      },
    })
    return righe.map(r => ({
      firId: r.id,
      numeroProgressivo: r.firNumber ?? null,
      numeroFirRentri: r.rentriNumeroFir,
      statoFormularioRentri: r.rentriStatoFormulario,
      quantita: Number(r.quantity),
      unitaMisura: r.unit,
      causale: r.rentriTrasbordoCausale ?? '',
      annullato: r.status === 'CANCELLED',
    }))
  }
}
