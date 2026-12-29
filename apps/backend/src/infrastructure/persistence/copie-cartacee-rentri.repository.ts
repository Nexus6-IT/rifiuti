import { Injectable } from '@nestjs/common'
import {
  CopiaCartaceaRentri,
  EsitoPrenotazioneInvio,
  FiltriCopieCartacee,
  ICopieCartaceeRentriRepository,
  MimeCopiaCartacea,
  NuovaCopiaCartacea,
  PrenotazioneInvio,
  ProvenienzaCopiaCartacea,
  RichiestaInvioCopia,
  TracciaRegistrazione,
  RuoloCopiaCartacea,
  StatoCopiaCartacea,
  VersoCopiaCartacea,
  adozioneSuperata,
  identificativoProvvisorio,
  risolviStatoCopiaCartacea,
  valutaPrenotazioneInvio,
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
    provenienza: r.provenienza as ProvenienzaCopiaCartacea | null,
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

  async registra(
    tenantId: string,
    dati: NuovaCopiaCartacea,
    traccia?: TracciaRegistrazione
  ): Promise<CopiaCartaceaRentri> {
    return this.prisma.$transaction(async tx => {
      // Serializza le scritture della stessa copia (aggiornamento dell'utente + richiesta di conferma).
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${tenantId + '|' + dati.identificativoEnte}))`
      const trovaPer = (identificativoEnte: string) =>
        tx.firCopiaCartaceaRentri.findFirst({
          where: { tenantId, identificativoEnte, verso: dati.verso, ruolo: dati.ruolo },
        })
      // Se un'altra richiesta l'ha gia' registrata con l'identificativo vero si aggiorna quella, non se ne crea una
      // seconda: la riga provvisoria, se c'e' ancora, si libera.
      const definitiva = await trovaPer(dati.identificativoEnte)
      const provvisoria = dati.sostituisceIdentificativo
        ? await trovaPer(dati.sostituisceIdentificativo)
        : null
      // Prima di liberare la provvisoria: se la copia e' di un altro file, il nostro invio resta senza esito.
      if (definitiva && adozioneSuperata(definitiva, dati)) return aCopia(definitiva)
      if (traccia) {
        await tx.activityLog.create({ data: { tenantId, firId: dati.firId ?? null, ...traccia } })
      }
      if (definitiva && provvisoria && definitiva.id !== provvisoria.id) {
        await tx.firCopiaCartaceaRentri.update({
          where: { id: provvisoria.id },
          data: { caricataIl: null, aggiornataIl: new Date() },
        })
      }
      const gia = definitiva ?? provvisoria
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
            provenienza: dati.provenienza ?? null,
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
          ...(dati.provenienza !== undefined ? { provenienza: dati.provenienza } : {}),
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

  async prenotaInvio(
    tenantId: string,
    richiesta: RichiestaInvioCopia
  ): Promise<EsitoPrenotazioneInvio> {
    return this.prisma.$transaction(async tx => {
      // Uno per volta fra gli invii dello stesso FIR: chi arriva dopo legge la prenotazione di chi e' arrivato prima.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}|invio|${richiesta.numeroFir}`}))`
      const righe = await tx.firCopiaCartaceaRentri.findMany({
        where: { tenantId, verso: 'CARICATA', numeroFir: richiesta.numeroFir },
      })
      const adesso = new Date()
      const rifiuto = valutaPrenotazioneInvio(righe.map(aCopia), richiesta, adesso)
      if (rifiuto) return rifiuto

      const identificativo = identificativoProvvisorio(righe, richiesta)
      const chiave = {
        identificativoEnte: identificativo,
        verso: 'CARICATA',
        ruolo: 'TRASPORTATORE',
      }
      const dati = {
        firId: richiesta.firId,
        numeroFir: richiesta.numeroFir,
        numIscrSito: richiesta.numIscrSito,
        nomeFile: richiesta.nomeFile,
        mime: richiesta.mime,
        dimensioneByte: richiesta.dimensioneByte,
        sha256: richiesta.sha256,
        dataEmissione: richiesta.dataEmissione,
        produttoreDenominazione: richiesta.produttoreDenominazione,
        caricataIl: adesso,
        aggiornataIl: adesso,
      }
      const esistente = righe.find(r => r.identificativoEnte === identificativo)
      const precedente = esistente?.caricataIl ?? null
      await tx.firCopiaCartaceaRentri.upsert({
        where: { tenantId_identificativoEnte_verso_ruolo: { tenantId, ...chiave } },
        create: { tenantId, ...chiave, stato: 'CARICATA', ...dati, rilevataIl: adesso },
        // `rilevataIl` resta quella del primo tentativo ancora senza esito; da libera la riga riparte da capo.
        update: { ...dati, ...(precedente ? {} : { rilevataIl: adesso }) },
      })
      return {
        esito: 'PRENOTATA' as const,
        prenotazione: {
          identificativo,
          numeroFir: richiesta.numeroFir,
          presaIl: adesso,
          precedente,
          sedePrecedente: esistente?.numIscrSito ?? null,
        },
      }
    })
  }

  async liberaInvio(tenantId: string, prenotazione: PrenotazioneInvio): Promise<void> {
    await this.prisma.firCopiaCartaceaRentri.updateMany({
      where: {
        tenantId,
        identificativoEnte: prenotazione.identificativo,
        verso: 'CARICATA',
        caricataIl: prenotazione.presaIl,
      },
      data: {
        caricataIl: prenotazione.precedente,
        ...(prenotazione.sedePrecedente ? { numIscrSito: prenotazione.sedePrecedente } : {}),
        aggiornataIl: new Date(),
      },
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
