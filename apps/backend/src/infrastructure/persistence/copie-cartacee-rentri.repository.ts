import { Injectable } from '@nestjs/common'
import {
  CopiaCartaceaRentri,
  FiltriCopieCartacee,
  ICopieCartaceeRentriRepository,
  MimeCopiaCartacea,
  NuovaCopiaCartacea,
  RuoloCopiaCartacea,
  StatoCopiaCartacea,
  VersoCopiaCartacea,
  risolviStatoCopiaCartacea,
} from '../../application/rentri/copie-cartacee-rentri.port'
import { PrismaService } from './prisma.service'

type Riga = NonNullable<Awaited<ReturnType<PrismaService['firCopiaCartaceaRentri']['findFirst']>>>

function aCopia(r: Riga): CopiaCartaceaRentri {
  return {
    id: r.id,
    tenantId: r.tenantId,
    firId: r.firId,
    numeroFir: r.numeroFir,
    verso: r.verso as VersoCopiaCartacea,
    ruolo: r.ruolo as RuoloCopiaCartacea,
    stato: r.stato as StatoCopiaCartacea,
    identificativoEnte: r.identificativoEnte,
    numIscrSito: r.numIscrSito,
    nomeFile: r.nomeFile,
    mime: r.mime as MimeCopiaCartacea | null,
    dimensioneByte: r.dimensioneByte,
    sha256: r.sha256,
    dataEmissione: r.dataEmissione,
    produttoreDenominazione: r.produttoreDenominazione,
    caricataIl: r.caricataIl,
    confermataIl: r.confermataIl,
    rilevataIl: r.rilevataIl,
    aggiornataIl: r.aggiornataIl,
  }
}

/**
 * Persistenza Prisma del registro delle copie cartacee (`fir_copie_cartacee_rentri`). Ogni query filtra anche per
 * tenant (oltre alla RLS); la FK composta `(fir, tenant)` impedisce di legare un FIR di un'altra azienda.
 */
@Injectable()
export class CopieCartaceeRentriPrismaRepository extends ICopieCartaceeRentriRepository {
  constructor(private readonly prisma: PrismaService) {
    super()
  }

  async registra(tenantId: string, dati: NuovaCopiaCartacea): Promise<CopiaCartaceaRentri> {
    return this.prisma.$transaction(async tx => {
      // Serializza le scritture della stessa copia (aggiornamento dell'utente + richiesta di conferma).
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${tenantId + '|' + dati.identificativoEnte}))`
      const gia = await tx.firCopiaCartaceaRentri.findFirst({
        where: {
          tenantId,
          identificativoEnte: dati.sostituisceIdentificativo ?? dati.identificativoEnte,
          verso: dati.verso,
          ruolo: dati.ruolo,
        },
      })
      const { stato, confermataIl } = risolviStatoCopiaCartacea(gia as never, dati)
      if (!gia) {
        const riga = await tx.firCopiaCartaceaRentri.create({
          data: {
            tenantId,
            firId: dati.firId ?? null,
            numeroFir: dati.numeroFir,
            verso: dati.verso,
            ruolo: dati.ruolo,
            stato,
            identificativoEnte: dati.identificativoEnte,
            numIscrSito: dati.numIscrSito ?? null,
            nomeFile: dati.nomeFile ?? null,
            mime: dati.mime ?? null,
            dimensioneByte: dati.dimensioneByte ?? null,
            sha256: dati.sha256 ?? null,
            dataEmissione: dati.dataEmissione ?? null,
            produttoreDenominazione: dati.produttoreDenominazione ?? null,
            caricataIl: dati.caricataIl ?? null,
            confermataIl,
          },
        })
        return aCopia(riga)
      }
      const riga = await tx.firCopiaCartaceaRentri.update({
        where: { id: gia.id },
        data: {
          numeroFir: dati.numeroFir,
          identificativoEnte: dati.identificativoEnte,
          stato,
          confermataIl,
          ...(dati.firId !== undefined ? { firId: dati.firId } : {}),
          ...(dati.numIscrSito !== undefined ? { numIscrSito: dati.numIscrSito } : {}),
          ...(dati.nomeFile !== undefined ? { nomeFile: dati.nomeFile } : {}),
          ...(dati.mime !== undefined ? { mime: dati.mime } : {}),
          ...(dati.dimensioneByte !== undefined ? { dimensioneByte: dati.dimensioneByte } : {}),
          ...(dati.sha256 !== undefined ? { sha256: dati.sha256 } : {}),
          ...(dati.dataEmissione !== undefined ? { dataEmissione: dati.dataEmissione } : {}),
          ...(dati.produttoreDenominazione !== undefined
            ? { produttoreDenominazione: dati.produttoreDenominazione }
            : {}),
          ...(dati.caricataIl !== undefined ? { caricataIl: dati.caricataIl } : {}),
          aggiornataIl: new Date(),
        },
      })
      return aCopia(riga)
    })
  }

  async trova(tenantId: string, id: string): Promise<CopiaCartaceaRentri | null> {
    const riga = await this.prisma.firCopiaCartaceaRentri.findFirst({ where: { tenantId, id } })
    return riga ? aCopia(riga) : null
  }

  async elenca(tenantId: string, filtri?: FiltriCopieCartacee): Promise<CopiaCartaceaRentri[]> {
    const righe = await this.prisma.firCopiaCartaceaRentri.findMany({
      where: {
        tenantId,
        ...(filtri?.verso ? { verso: filtri.verso } : {}),
        ...(filtri?.stato ? { stato: filtri.stato } : {}),
        ...(filtri?.numeroFir ? { numeroFir: filtri.numeroFir } : {}),
      },
      orderBy: [{ rilevataIl: 'desc' }, { ruolo: 'asc' }],
    })
    return righe.map(aCopia)
  }
}
