import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { createHash } from 'crypto'
import {
  EsitoSalvataggioXfir,
  EsitoValidazioneXfirArchiviato,
  IXfirRentriRepository,
  NuovoXfir,
  OrigineXfir,
  XfirArchiviato,
  XfirArchiviatoSintesi,
} from '../../application/rentri/xfir-rentri.port'
import { PrismaService } from './prisma.service'

type Riga = NonNullable<Awaited<ReturnType<PrismaService['firXfirRentri']['findFirst']>>>
type RigaSintesi = Omit<Riga, 'contenuto'>

/** Colonne di un elenco: tutto tranne lo ZIP, che puo' pesare megabyte e non serve per elencare. */
const SENZA_CONTENUTO = {
  id: true,
  tenantId: true,
  firId: true,
  numeroFir: true,
  sha256: true,
  dimensione: true,
  nomeFile: true,
  statoFormulario: true,
  scaricatoIl: true,
  origine: true,
  riscarico: true,
  esitoValidazione: true,
  validatoIl: true,
  createdAt: true,
} as const

function aSintesi(r: RigaSintesi): XfirArchiviatoSintesi {
  return {
    id: r.id,
    tenantId: r.tenantId,
    firId: r.firId,
    numeroFir: r.numeroFir,
    sha256: r.sha256,
    dimensione: r.dimensione,
    nomeFile: r.nomeFile,
    statoFormulario: r.statoFormulario,
    scaricatoIl: r.scaricatoIl,
    origine: r.origine as OrigineXfir,
    riscarico: r.riscarico,
    esitoValidazione: (r.esitoValidazione as EsitoValidazioneXfirArchiviato | null) ?? null,
    validatoIl: r.validatoIl,
  }
}

/**
 * Persistenza Prisma dell'archivio xFIR (`fir_xfir_rentri`). Ogni query filtra anche per tenant (oltre alla RLS); la
 * FK composta `(fir, tenant)` impedisce di legare un FIR di un'altra azienda.
 */
@Injectable()
export class XfirRentriPrismaRepository extends IXfirRentriRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async salva(tenantId: string, firId: string, dati: NuovoXfir): Promise<EsitoSalvataggioXfir> {
    return this.prisma.$transaction(async tx => {
      // Serializza i salvataggi dello stesso FIR (riconciliazione + richiesta manuale): senza, due transazioni
      // vedrebbero entrambe «nessuna riga» e una cadrebbe sul vincolo unico.
      await tx.$queryRaw`
        SELECT 1 FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
        FOR NO KEY UPDATE`
      // Con piu' righe dello stesso hash (riscarichi) vale la piu' recente: l'ultima copia scaricata.
      const gia = await tx.firXfirRentri.findFirst({
        where: { tenantId, firId, sha256: dati.sha256 },
        orderBy: { riscarico: 'desc' },
        select: dati.riscaricoDopoAlterazione
          ? { id: true, riscarico: true, sha256: true, contenuto: true }
          : { id: true, riscarico: true },
      })
      let riscarico = 0
      if (gia && dati.riscaricoDopoAlterazione) {
        const g = gia as { id: string; riscarico: number; sha256: string; contenuto: Uint8Array }
        const integro = createHash('sha256').update(g.contenuto).digest('hex') === g.sha256
        if (integro) {
          const riga = await tx.firXfirRentri.findUniqueOrThrow({
            where: { id: g.id },
            select: SENZA_CONTENUTO,
          })
          return { creato: false, xfir: aSintesi(riga), integro: true }
        }
        riscarico = g.riscarico + 1
      } else if (gia) {
        const riga = await tx.firXfirRentri.update({
          where: { id: gia.id },
          data: { scaricatoIl: new Date(), statoFormulario: dati.statoFormulario },
          select: SENZA_CONTENUTO,
        })
        return { creato: false, xfir: aSintesi(riga) }
      }
      const riga = await tx.firXfirRentri.create({
        data: {
          tenantId,
          firId,
          numeroFir: dati.numeroFir,
          contenuto: dati.contenuto,
          sha256: dati.sha256,
          dimensione: dati.contenuto.length,
          nomeFile: dati.nomeFile,
          statoFormulario: dati.statoFormulario,
          origine: dati.origine,
          riscarico,
        },
        select: SENZA_CONTENUTO,
      })
      return { creato: true, xfir: aSintesi(riga) }
    })
  }

  async ultimo(tenantId: string, firId: string): Promise<XfirArchiviato | null> {
    const riga = await this.prisma.firXfirRentri.findFirst({
      where: { tenantId, firId },
      orderBy: [{ scaricatoIl: 'desc' }, { createdAt: 'desc' }],
    })
    if (!riga) return null
    return { ...aSintesi(riga), contenuto: Buffer.from(riga.contenuto) }
  }

  async leggi(tenantId: string, firId: string, xfirId: string): Promise<XfirArchiviato | null> {
    const riga = await this.prisma.firXfirRentri.findFirst({
      where: { id: xfirId, tenantId, firId },
    })
    if (!riga) return null
    return { ...aSintesi(riga), contenuto: Buffer.from(riga.contenuto) }
  }

  async haVersioneConStato(
    tenantId: string,
    firId: string,
    stati: readonly string[]
  ): Promise<boolean> {
    const n = await this.prisma.firXfirRentri.count({
      where: { tenantId, firId, statoFormulario: { in: [...stati] } },
      take: 1,
    })
    return n > 0
  }

  async elenca(tenantId: string, firId: string): Promise<XfirArchiviatoSintesi[]> {
    const righe = await this.prisma.firXfirRentri.findMany({
      where: { tenantId, firId },
      orderBy: [{ scaricatoIl: 'desc' }, { createdAt: 'desc' }],
      select: SENZA_CONTENUTO,
    })
    return righe.map(aSintesi)
  }

  async registraEsito(
    tenantId: string,
    firId: string,
    xfirId: string,
    esito: EsitoValidazioneXfirArchiviato
  ): Promise<boolean> {
    const { count } = await this.prisma.firXfirRentri.updateMany({
      where: { id: xfirId, tenantId, firId },
      data: {
        esitoValidazione: esito as unknown as Prisma.InputJsonValue,
        validatoIl: new Date(),
      },
    })
    return count > 0
  }
}
