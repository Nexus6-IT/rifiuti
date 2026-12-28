import { Injectable } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { TenantContext } from '../../../../core/context/tenant-context'
import { FirModificatoNelFrattempoError } from '../../../../core/domain/errors'
import { IFIRRepository } from '../../../../domain/fir/repositories/fir-repository.interface'
import { FIRPrismaRepository } from '../../../../infrastructure/persistence/fir-prisma.repository'
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service'
import { RENTRIApiClient } from '../../../../infrastructure/rentri/rentri-api.client'
import {
  RentriApiError,
  RispostaRentriInattesaError,
} from '../../../../infrastructure/rentri/rentri-http-resilienza'
import { RentriModalitaLegameService } from '../../../../infrastructure/rentri/rentri-modalita-legame.service'
import { normalizzaNumeroFir } from '../../copia-cartacea-condizioni'
import { leggiNumeriEnteDeiFir } from '../../scorta/numero-vidimato-per-emissione'
import { PREFISSO_ESITO_INCERTO } from '../../copie-cartacee-rentri.port'
import type { StatoCopiaDifferita } from '../copie-differite/copia-differita'
import { CaricaCopiaDifferitaUseCase } from '../copie-differite/carica-copia-differita.use-case'
import { CopieDifferiteRepository } from '../copie-differite/copie-differite.repository'
import {
  traduciErroreScansione,
  type EsitoCaricamentoScansione,
} from '../copie-differite/esito-caricamento-scansione'
import { inviiRegistroAttivi } from '../../registro/invii-registro-attivi'
import { PREDICATO_DA_TRASMETTERE } from '../../registro/scadenza-trasmissione-rentri'
import { TrasmettiLottoRegistroUseCase } from '../../registro/trasmetti-lotto-registro.use-case'
import type { PorteRiallineamento, StatoFirDigitale } from './esecutori'

/**
 * Le porte degli esecutori di riallineamento collegate ai casi d'uso e ai client esistenti (K8b).
 * Letture locali con Prisma (nel contesto dell'azienda, RLS); verso l'ente solo `GET /{numero_fir}` (lettura) e il
 * caso d'uso del registro (F2-9); l'adozione di un formulario usa gli STESSI metodi di dominio della sync e della
 * riconciliazione (`markRENTRISynced`, o `proporreLegameRENTRI` in modalita' IBRIDA). Il repository dei FIR si
 * risolve al primo uso (`ModuleRef`, fuori dal grafo di import) per non creare un ciclo con il modulo della sync.
 */
@Injectable()
export class PorteRiallineamentoRentri implements PorteRiallineamento {
  private firRepository: IFIRRepository | null = null

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: RENTRIApiClient,
    private readonly modalitaLegame: RentriModalitaLegameService,
    private readonly registro: TrasmettiLottoRegistroUseCase,
    private readonly moduleRef: ModuleRef,
    private readonly copieDifferite: CopieDifferiteRepository,
    private readonly caricaDifferita: CaricaCopiaDifferitaUseCase
  ) {}

  private repoFir(): IFIRRepository {
    if (!this.firRepository) {
      this.firRepository = this.moduleRef.get<IFIRRepository>(FIRPrismaRepository, {
        strict: false,
      })
    }
    return this.firRepository
  }

  async leggiFirDigitale(tenantId: string, firId: string): Promise<StatoFirDigitale | null> {
    return TenantContext.run({ tenantId }, async () => {
      const fir = await this.prisma.fIR.findFirst({
        where: { id: firId, tenantId },
        select: {
          status: true,
          rentriSyncStatus: true,
          rentriNumeroFir: true,
          rentriNumeroFirProposto: true,
          rentriTransazioneInAttesa: true,
          rentriSyncAvviatoAt: true,
          rentriLastSyncErrorCode: true,
        },
      })
      if (!fir) return null
      const vidimato = await this.prisma.rentriNumeroVidimato.findFirst({
        where: { tenantId, firId, stato: 'USATO' },
        select: { numeroFir: true },
      })
      return {
        status: fir.status,
        syncStatus: fir.rentriSyncStatus,
        numeroFir: fir.rentriNumeroFir,
        numeroProposto: fir.rentriNumeroFirProposto,
        modalita: (await this.modalitaLegame.getForTenant(tenantId)).modalitaLegame,
        transazioneInAttesa: fir.rentriTransazioneInAttesa,
        syncAvviatoAt: fir.rentriSyncAvviatoAt,
        erroreCodice: fir.rentriLastSyncErrorCode,
        numeroVidimato: vidimato?.numeroFir ?? null,
      }
    })
  }

  async firAnnullato(tenantId: string, firId: string): Promise<boolean> {
    return TenantContext.run({ tenantId }, async () => {
      const fir = await this.prisma.fIR.findFirst({
        where: { id: firId, tenantId },
        select: { status: true },
      })
      return fir?.status === 'CANCELLED'
    })
  }

  async formularioPressoEnte(tenantId: string, numeroFir: string): Promise<boolean> {
    try {
      await this.client.leggiFormulario(tenantId, numeroFir)
      return true
    } catch (errore) {
      // Il client traduce un 404 in `RispostaRentriInattesaError` (non ritentabile, diverso dal 403): e' la risposta
      // «questo formulario non esiste». Un 403 o un errore transitorio non vuol dire «non c'e'»: si propaga.
      if (
        (errore instanceof RispostaRentriInattesaError || errore instanceof RentriApiError) &&
        errore.status === 404
      ) {
        return false
      }
      throw errore
    }
  }

  async adottaFormulario(tenantId: string, firId: string, numeroFir: string): Promise<boolean> {
    return TenantContext.run({ tenantId }, async () => {
      const repo = this.repoFir()
      const fir = await repo.findById(firId)
      if (!fir || fir.tenantId !== tenantId) throw new Error('FIR non trovato per l’adozione')
      // Solo un FIR con la trasmissione chiusa male: mai uno in corso (la sync lo porta a INCERTA da sola) o gia' legato.
      const stato = fir.rentriSyncStatus.getStatus()
      if (stato === 'SYNCING' || stato === 'SYNCED' || stato === 'PENDING') return false
      const correlazione = `riallineamento-${randomUUID()}`
      const { modalitaLegame } = await this.modalitaLegame.getForTenant(tenantId)
      if (modalitaLegame === 'IBRIDA') fir.proporreLegameRENTRI(numeroFir, undefined, correlazione)
      else fir.markRENTRISynced(numeroFir, undefined, correlazione)
      try {
        // La riga deve essere ancora quella letta: se la sync o un utente l'ha toccata nel frattempo non si scrive.
        await repo.save(fir, { verificaVersione: true })
      } catch (errore) {
        if (errore instanceof FirModificatoNelFrattempoError) return false
        throw errore
      }
      return true
    })
  }

  async copiaCartaceaRegistrata(tenantId: string, firId: string): Promise<boolean> {
    return TenantContext.run({ tenantId }, async () => {
      // Anche una copia rimasta senza FIR (caricata prima che il numero vidimato si riconoscesse) vale per il numero.
      const ente = (await leggiNumeriEnteDeiFir(this.prisma, tenantId, [firId])).get(firId)
      const delFir = ente
        ? { OR: [{ firId }, { firId: null, numeroFir: normalizzaNumeroFir(ente.numeroFir) }] }
        : { firId }
      const copie = await this.prisma.firCopiaCartaceaRentri.findMany({
        where: {
          tenantId,
          ...delFir,
          verso: 'CARICATA',
          stato: { in: ['CARICATA', 'CONFERMATA'] },
        },
        select: { identificativoEnte: true },
      })
      return copie.some(c => !c.identificativoEnte.startsWith(PREFISSO_ESITO_INCERTO))
    })
  }

  async scansioneDifferita(
    tenantId: string,
    firId: string
  ): Promise<{ id: string; stato: StatoCopiaDifferita } | null> {
    const perFir = await this.copieDifferite.perFir(tenantId, [firId])
    const s = perFir.get(firId)
    return s ? { id: s.id, stato: s.stato } : null
  }

  async caricaScansioneDifferita(
    tenantId: string,
    scansioneId: string
  ): Promise<EsitoCaricamentoScansione> {
    try {
      await this.caricaDifferita.execute(tenantId, scansioneId)
      return { ok: true }
    } catch (errore) {
      // Il caso d'uso ha gia' segnato `IN_ERRORE` col codice. Qui solo codice e messaggio FISSI: mai il testo
      // dell'errore (puo' portare con se' il file) ne' il file.
      return traduciErroreScansione(errore)
    }
  }

  async annullaScansioniDifferite(tenantId: string, firId: string): Promise<void> {
    await this.copieDifferite.annullaPerFir(tenantId, firId)
  }

  async chiudiScansioneGiaRegistrata(tenantId: string, firId: string): Promise<void> {
    await this.copieDifferite.chiudiGiaRegistrata(tenantId, firId)
  }

  async annotazioniDaTrasmettere(tenantId: string, registroId: string): Promise<number> {
    return this.contaAnnotazioni(tenantId, registroId, Prisma.empty)
  }

  async annotazioniDaPersona(tenantId: string, registroId: string): Promise<number> {
    return this.contaAnnotazioni(
      tenantId,
      registroId,
      Prisma.sql`AND t."stato"::text IN ('RIFIUTATA', 'NON_TRASMISSIBILE', 'INCERTA')`
    )
  }

  private async contaAnnotazioni(
    tenantId: string,
    registroId: string,
    extra: Prisma.Sql
  ): Promise<number> {
    return TenantContext.run({ tenantId }, async () => {
      // Limite: la chiusura piu' recente dei periodi dell'azienda (contratto K8a). Senza periodi chiusi, nulla.
      const periodo = await this.prisma.rentriContinuitaPeriodo.aggregate({
        where: { tenantId, chiusoIl: { not: null } },
        _max: { chiusoIl: true },
      })
      const entro = periodo._max.chiusoIl
      if (!entro) return 0
      const righe = await this.prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
        SELECT COUNT(*)::bigint AS "n"
          FROM "waste_movements" m
          JOIN "registri_rifiuti" r ON r."id" = m."registro_id" AND r."tenant_id" = m."tenant_id"
          LEFT JOIN "waste_movements" p
            ON p."id" = m."movimento_rettificato_id" AND p."tenant_id" = m."tenant_id"
          LEFT JOIN "movimenti_trasmissione_rentri" t
            ON t."movimento_id" = m."id" AND t."tenant_id" = m."tenant_id"
         WHERE m."tenant_id" = ${tenantId}::uuid
           AND m."registro_id" = ${registroId}::uuid
           AND r."rentri_chiuso_il" IS NULL
           AND (t."id" IS NULL OR t."escluso_il" IS NULL)
           AND (${PREDICATO_DA_TRASMETTERE} OR t."stato"::text IN ('IN_INVIO', 'ATTESA_ESITO'))
           AND m."created_at" <= ${entro}
           ${extra}`)
      return Number(righe[0]?.n ?? 0)
    })
  }

  async trasmettiRegistro(tenantId: string, registroId: string): Promise<void> {
    await TenantContext.run({ tenantId }, async () => {
      await this.registro.trasmettiRegistro(tenantId, registroId)
    })
  }

  inviiRegistroAttivi(): boolean {
    return inviiRegistroAttivi()
  }
}
