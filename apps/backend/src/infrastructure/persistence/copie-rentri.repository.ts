import { Injectable } from '@nestjs/common'
import {
  CopiaRentri,
  ICopieRentriRepository,
  NuovaCopia,
  RuoloCopia,
  StatoCopia,
} from '../../application/rentri/copie-rentri.port'
import { PrismaService } from './prisma.service'

type Riga = NonNullable<Awaited<ReturnType<PrismaService['firCopiaRentri']['findFirst']>>>

function aCopia(r: Riga): CopiaRentri {
  return {
    id: r.id,
    tenantId: r.tenantId,
    firId: r.firId,
    numeroFir: r.numeroFir,
    ruolo: r.ruolo as RuoloCopia,
    stato: r.stato as StatoCopia,
    identificativoEnte: r.identificativoEnte,
    numIscrSito: r.numIscrSito,
    xfirSha256: r.xfirSha256,
    caricataIl: r.caricataIl,
    confermataIl: r.confermataIl,
    rilevataIl: r.rilevataIl,
    aggiornataIl: r.aggiornataIl,
  }
}

/**
 * Persistenza Prisma del registro delle copie digitali (`fir_copie_rentri`). Ogni query filtra anche per tenant
 * (oltre alla RLS); la FK composta `(fir, tenant)` impedisce di legare un FIR di un'altra azienda.
 */
@Injectable()
export class CopieRentriPrismaRepository extends ICopieRentriRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async registra(tenantId: string, dati: NuovaCopia): Promise<CopiaRentri> {
    return this.prisma.$transaction(async tx => {
      // Serializza le scritture dello stesso FIR (riconciliazione + richiesta dell'utente).
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${dati.firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      const gia = await tx.firCopiaRentri.findFirst({
        where: { tenantId, firId: dati.firId, ruolo: dati.ruolo },
      })
      if (!gia) {
        const riga = await tx.firCopiaRentri.create({
          data: {
            tenantId,
            firId: dati.firId,
            numeroFir: dati.numeroFir,
            ruolo: dati.ruolo,
            stato: dati.stato,
            identificativoEnte: dati.identificativoEnte,
            numIscrSito: dati.numIscrSito ?? null,
            xfirSha256: dati.xfirSha256 ?? null,
            caricataIl: dati.caricataIl ?? null,
            confermataIl: dati.confermataIl ?? null,
          },
        })
        return aCopia(riga)
      }
      // Una presa visione gia' data non si ritira da qui.
      const mantieni = gia.stato === 'CONFERMATA' && dati.stato === 'DA_CONFERMARE'
      const stato = mantieni ? gia.stato : dati.stato
      const riga = await tx.firCopiaRentri.update({
        where: { id: gia.id },
        data: {
          numeroFir: dati.numeroFir,
          stato,
          identificativoEnte: dati.identificativoEnte,
          ...(dati.numIscrSito !== undefined ? { numIscrSito: dati.numIscrSito } : {}),
          ...(dati.xfirSha256 !== undefined ? { xfirSha256: dati.xfirSha256 } : {}),
          ...(dati.caricataIl !== undefined ? { caricataIl: dati.caricataIl } : {}),
          // Se resta CONFERMATA la data non si azzera (CHECK `conferma_coerente`).
          ...(dati.confermataIl !== undefined && !(mantieni && dati.confermataIl === null)
            ? { confermataIl: dati.confermataIl }
            : {}),
          aggiornataIl: new Date(),
        },
      })
      return aCopia(riga)
    })
  }

  async elenca(tenantId: string, firId: string): Promise<CopiaRentri[]> {
    const righe = await this.prisma.firCopiaRentri.findMany({
      where: { tenantId, firId },
      orderBy: [{ rilevataIl: 'asc' }, { ruolo: 'asc' }],
    })
    return righe.map(aCopia)
  }

  async elencaDaConfermare(tenantId: string): Promise<CopiaRentri[]> {
    const righe = await this.prisma.firCopiaRentri.findMany({
      where: { tenantId, stato: 'DA_CONFERMARE' },
      orderBy: { rilevataIl: 'asc' },
    })
    return righe.map(aCopia)
  }
}
