import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { TenantContext } from '../../../../core/context/tenant-context'
import {
  RIALLINEAMENTO_STATI,
  type RiallineamentoStato,
  type RiallineamentoTipo,
} from '../../../../domain/rentri/continuita/codici'
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service'
import { PREDICATO_DA_TRASMETTERE } from '../../registro/scadenza-trasmissione-rentri'
import { identificativiTenant } from '../../soggetto-tenant-rentri'
import type { PeriodoContinuita } from '../periodi-continuita.repository'
import {
  PeriodoContinuitaApertoError,
  TransizioneVoceNonAmmessaError,
  VoceInEsecuzioneError,
  VoceRiallineamentoNonTrovataError,
} from './riallineamento-errori'

/** Una voce dell'elenco di riallineamento (`rentri_riallineamenti`). */
export interface VoceRiallineamentoRiga {
  id: string
  tenantId: string
  periodoId: string
  tipo: RiallineamentoTipo
  oggettoTipo: string
  oggettoId: string
  stato: RiallineamentoStato
  /** Giorno (mezzanotte UTC) della scadenza INDICATIVA; null = nessuna. */
  scadenza: Date | null
  tentativi: number
  bloccataFino: Date | null
  ultimoErroreCodice: string | null
  ultimoErrore: string | null
  /** Motivo di una chiusura decisa da una persona («non dovuta»). */
  motivoChiusura: string | null
  chiusaDa: string | null
  createdAt: Date
  updatedAt: Date
}

export interface NuovaVoce {
  tipo: RiallineamentoTipo
  oggettoTipo: string
  oggettoId: string
  scadenza: Date | null
}

/** Soggetto di un FIR come serve a riconoscere l'azienda. */
export interface SoggettoFir {
  codiceFiscale: string | null
  partitaIva: string | null
}

/** Un FIR nato nel periodo (`firs.continuita_periodo_id`), con quel che serve a decidere le voci. */
export interface FirDelPeriodo {
  id: string
  annullato: boolean
  cerCode: string
  caratteristichePericolo: string | null
  produttore: SoggettoFir
  trasportatori: SoggettoFir[]
  destinatario: SoggettoFir
}

/** Registro con annotazioni rimaste in coda o sospese nel periodo. */
export interface RegistroDaTrasmettere {
  registroId: string
  annotazionePiuVecchia: Date
}

export interface CandidatiElenco {
  identificativiAzienda: string[]
  fir: FirDelPeriodo[]
  /** FIR digitali ancora incerti o in sospeso alla chiusura (`FIR_DIGITALE_DA_VERIFICARE`). */
  firDigitali: string[]
  registri: RegistroDaTrasmettere[]
}

export interface EsitoGenerazione {
  /** Voci nate in questa chiamata (le gia' presenti non contano). */
  nate: number
  /** Tutte le voci del periodo dopo la generazione. */
  totale: number
  /** Vero se questa chiamata ha segnato `elenco_completo_il` (prima volta). */
  elencoSegnato: boolean
}

/** Fallimenti dopo i quali l'ente non ha creato nessun formulario (n3 del ricontrollo K8a). */
const ERRORI_RIFIUTO_DEFINITIVO = [
  'RENTRI_VALIDATION_ERROR',
  'RENTRI_FORBIDDEN',
  'RENTRI_CERTIFICATO_MANCANTE',
] as const

const TERMINALI: readonly RiallineamentoStato[] = ['FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE']
const APERTE = RIALLINEAMENTO_STATI.filter(s => !TERMINALI.includes(s))

/** Riga della voce con in piu' il riferimento per l'ordinamento (data di trasporto del FIR, se la voce e' di un FIR). */
export interface VoceConRiferimento extends VoceRiallineamentoRiga {
  riferimento: Date | null
}

/**
 * Voci di riallineamento (K8a). Ogni metodo gira nel `TenantContext` dell'azienda indicata (RLS ENABLE+FORCE).
 * Gli UPDATE sono mirati e NON mettono colonne chiave (id, tenant_id) nel SET: il trigger BEFORE dei periodi prende
 * `FOR UPDATE` solo in quel caso (rilievo R2 della review K3).
 */
@Injectable()
export class RiallineamentiRepository {
  constructor(private readonly prisma: PrismaService) {}

  async trovaPeriodo(tenantId: string, periodoId: string): Promise<PeriodoContinuita | null> {
    return this.nelTenant(tenantId, async () => {
      const r = await this.prisma.rentriContinuitaPeriodo.findFirst({
        where: { id: periodoId, tenantId },
      })
      return r
        ? { ...r, statoEnteAllApertura: r.statoEnteAllApertura as Record<string, string> }
        : null
    })
  }

  /** Il periodo piu' recente (aperto compreso) dell'azienda, o null. */
  async ultimoPeriodo(tenantId: string): Promise<PeriodoContinuita | null> {
    return this.nelTenant(tenantId, async () => {
      const r = await this.prisma.rentriContinuitaPeriodo.findFirst({
        where: { tenantId },
        orderBy: { apertoIl: 'desc' },
      })
      return r
        ? { ...r, statoEnteAllApertura: r.statoEnteAllApertura as Record<string, string> }
        : null
    })
  }

  /**
   * Cio' che nel periodo puo' generare una voce: i FIR nati in continuita' (anche annullati), i registri con
   * annotazioni rimaste in coda o sospese e gli identificativi dell'azienda. Solo lettura.
   */
  async leggiCandidati(tenantId: string, periodo: PeriodoContinuita): Promise<CandidatiElenco> {
    if (!periodo.chiusoIl) throw new PeriodoContinuitaApertoError()
    const chiusoIl = periodo.chiusoIl
    return this.nelTenant(tenantId, async () => {
      const identificativiAzienda = await identificativiTenant(this.prisma, tenantId)
      const righe = await this.prisma.fIR.findMany({
        where: { tenantId, continuitaPeriodoId: periodo.id },
        select: {
          id: true,
          status: true,
          cerCode: true,
          wasteHazardClasses: true,
          producerCodiceFiscale: true,
          producerPartitaIva: true,
          carrierCodiceFiscale: true,
          carrierPartitaIva: true,
          receiverCodiceFiscale: true,
          receiverPartitaIva: true,
          transportersAggiuntivi: { select: { codiceFiscale: true, partitaIva: true } },
        },
        orderBy: { id: 'asc' },
      })
      const fir: FirDelPeriodo[] = righe.map(f => ({
        id: f.id,
        annullato: f.status === 'CANCELLED',
        cerCode: f.cerCode,
        caratteristichePericolo: f.wasteHazardClasses,
        produttore: { codiceFiscale: f.producerCodiceFiscale, partitaIva: f.producerPartitaIva },
        trasportatori: [
          { codiceFiscale: f.carrierCodiceFiscale, partitaIva: f.carrierPartitaIva },
          ...f.transportersAggiuntivi.map(t => ({
            codiceFiscale: t.codiceFiscale,
            partitaIva: t.partitaIva,
          })),
        ],
        destinatario: { codiceFiscale: f.receiverCodiceFiscale, partitaIva: f.receiverPartitaIva },
      }))

      // FIR digitali (nessun periodo) che alla chiusura sono ancora incerti o in sospeso: trasmissione in corso o
      // fallita, transazione accettata e non letta fino all'esito, oppure nessun numero ma almeno un tentativo.
      // Non e' la fotografia «all'apertura» del piano: conta cio' che resta incerto quando si chiude. Mai i bloccati
      // all'invio (importati) ne' i FIR mossi dopo la chiusura.
      const digitali = await this.prisma.fIR.findMany({
        where: {
          tenantId,
          continuitaPeriodoId: null,
          bloccatoInvio: false,
          status: { notIn: ['DRAFT', 'AWAITING_PRODUCER', 'CANCELLED'] },
          updatedAt: { lte: chiusoIl },
          // n3 del ricontrollo K8a: un fallimento definitivo (contenuto rifiutato, permessi, certificato mancante)
          // non lascia nulla da verificare presso l'ente. Gli esiti incerti (INCERTA, senza numero, esito non
          // acquisito) restano candidati. Il NULL va dichiarato: `notIn` da solo scarta le righe senza codice.
          AND: [
            {
              OR: [
                { rentriLastSyncErrorCode: null },
                { rentriLastSyncErrorCode: { notIn: [...ERRORI_RIFIUTO_DEFINITIVO] } },
              ],
            },
            {
              OR: [
                { rentriSyncStatus: { in: ['SYNCING', 'FAILED'] } },
                { rentriTransazioneInAttesa: { not: null } },
                { rentriNumeroFir: null, rentriSyncAttempts: { gt: 0 } },
              ],
            },
          ],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      })

      // Annotazioni ferme nel periodo: quelle «da trasmettere» del termine E0 (stesso predicato) PIU' quelle in
      // `IN_INVIO`/`ATTESA_ESITO` (lotti sospesi dalla pausa dei job: per E0 sono in corso, qui sono da riallineare).
      // Nate nel periodo o con la riga mossa nel periodo, ma non dopo la chiusura; mai le escluse dall'invio da un
      // ADMIN ne' i registri chiusi su RENTRI. La data piu' vecchia e' quella delle SOLE annotazioni del periodo: la
      // scadenza della voce puo' essere piu' tarda del termine E0 reale del registro (lo copre l'avviso E0).
      const registriRighe = await this.prisma.$queryRaw<
        Array<{ registroId: string; piuVecchia: Date }>
      >`
        SELECT m."registro_id"::text AS "registroId", MIN(m."registration_date") AS "piuVecchia"
          FROM "waste_movements" m
          JOIN "registri_rifiuti" r ON r."id" = m."registro_id" AND r."tenant_id" = m."tenant_id"
          LEFT JOIN "waste_movements" p
            ON p."id" = m."movimento_rettificato_id" AND p."tenant_id" = m."tenant_id"
          LEFT JOIN "movimenti_trasmissione_rentri" t
            ON t."movimento_id" = m."id" AND t."tenant_id" = m."tenant_id"
         WHERE m."tenant_id" = ${tenantId}::uuid
           AND r."rentri_chiuso_il" IS NULL
           AND (t."id" IS NULL OR t."escluso_il" IS NULL)
           AND (${PREDICATO_DA_TRASMETTERE} OR t."stato"::text IN ('IN_INVIO', 'ATTESA_ESITO'))
           AND m."created_at" <= ${chiusoIl}
           AND (t."id" IS NULL OR t."updated_at" <= ${chiusoIl})
           AND (m."created_at" >= ${periodo.apertoIl} OR t."updated_at" >= ${periodo.apertoIl})
         GROUP BY m."registro_id"
         ORDER BY m."registro_id"`
      return {
        identificativiAzienda,
        fir,
        firDigitali: digitali.map(f => f.id),
        registri: registriRighe.map(r => ({
          registroId: r.registroId,
          annotazionePiuVecchia: r.piuVecchia,
        })),
      }
    })
  }

  /**
   * I periodi CHIUSI con almeno un FIR annullato (dopo la chiusura, per il periodo) senza la voce
   * `NUMERO_DA_ANNULLARE`: il numero vidimato resta consumato (L7) e nessuno lo ricorderebbe. K8b la chiama a ogni
   * giro per azienda e ricostruisce questi periodi (`CostruisciElencoUseCase.ricostruisciPerAnnulliMancanti`).
   */
  async periodiConAnnulliSenzaVoce(tenantId: string): Promise<string[]> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT p."id"::text AS "id"
          FROM "rentri_continuita_periodi" p
          JOIN "firs" f ON f."continuita_periodo_id" = p."id" AND f."tenant_id" = p."tenant_id"
         WHERE p."tenant_id" = ${tenantId}::uuid AND p."chiuso_il" IS NOT NULL
           AND f."status"::text = 'CANCELLED'
           AND NOT EXISTS (
             SELECT 1 FROM "rentri_riallineamenti" v
              WHERE v."tenant_id" = f."tenant_id" AND v."periodo_id" = p."id"
                AND v."tipo"::text = 'NUMERO_DA_ANNULLARE' AND v."oggetto_id" = f."id")
         ORDER BY 1`
      return righe.map(r => r.id)
    })
  }

  /**
   * Inserisce le voci con `ON CONFLICT DO NOTHING` SENZA target (copre sia l'unico per periodo sia l'unico parziale
   * sulle voci aperte) e segna `elenco_completo_il` una volta sola, nella stessa transaction. Rigenerare non crea
   * doppioni.
   */
  async generaElenco(
    tenantId: string,
    periodoId: string,
    voci: readonly NuovaVoce[]
  ): Promise<EsitoGenerazione> {
    return this.nelTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        let nate = 0
        if (voci.length > 0) {
          const res = await tx.rentriRiallineamento.createMany({
            data: voci.map(v => ({
              tenantId,
              periodoId,
              tipo: v.tipo,
              oggettoTipo: v.oggettoTipo,
              oggettoId: v.oggettoId,
              scadenza: v.scadenza,
            })),
            skipDuplicates: true,
          })
          nate = res.count
        }
        // La voce del registro aperta di un periodo precedente assorbe quella nuova (unico parziale): la sua scadenza
        // non puo' essere piu' tarda di quella nuova (le voci non terminali la lasciano cambiare, trigger K3).
        for (const v of voci) {
          if (v.tipo !== 'TRASMISSIONE_REGISTRO' || !v.scadenza) continue
          await tx.$executeRaw`
            UPDATE "rentri_riallineamenti"
               SET "scadenza" = LEAST("scadenza", ${v.scadenza}::date), "updated_at" = now()
             WHERE "tenant_id" = ${tenantId}::uuid AND "tipo"::text = 'TRASMISSIONE_REGISTRO'
               AND "oggetto_id" = ${v.oggettoId}::uuid
               AND "stato"::text NOT IN ('FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE')
               AND ("scadenza" IS NULL OR "scadenza" > ${v.scadenza}::date)`
        }
        // UPDATE mirato: solo `elenco_completo_il` nel SET (niente id/tenant_id, rilievo R2 di K3).
        const segnati = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_continuita_periodi"
             SET "elenco_completo_il" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${periodoId}::uuid
             AND "chiuso_il" IS NOT NULL AND "elenco_completo_il" IS NULL
          RETURNING "id"::text AS "id"`
        const totale = await tx.rentriRiallineamento.count({ where: { tenantId, periodoId } })
        return { nate, totale, elencoSegnato: segnati.length > 0 }
      })
    )
  }

  /**
   * Le voci da mostrare per un periodo: quelle del periodo e le voci ANCORA APERTE dei periodi precedenti
   * (un'esecuzione non finita prima di una nuova continuita' resta da completare: §5.3).
   */
  async elencaPerPeriodo(
    tenantId: string,
    periodo: PeriodoContinuita
  ): Promise<VoceConRiferimento[]> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.rentriRiallineamento.findMany({
        where: {
          tenantId,
          OR: [
            { periodoId: periodo.id },
            {
              stato: { in: [...APERTE] },
              periodo: { apertoIl: { lt: periodo.apertoIl } },
            },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
      const idFir = righe.filter(r => r.oggettoTipo === 'FIR').map(r => r.oggettoId)
      const date = idFir.length
        ? await this.prisma.fIR.findMany({
            where: { tenantId, id: { in: idFir } },
            select: { id: true, transportDate: true },
          })
        : []
      const trasporto = new Map(date.map(f => [f.id, f.transportDate]))
      return righe.map(r => ({
        ...r,
        tipo: r.tipo as RiallineamentoTipo,
        stato: r.stato as RiallineamentoStato,
        riferimento: r.oggettoTipo === 'FIR' ? (trasporto.get(r.oggettoId) ?? null) : null,
      }))
    })
  }

  /**
   * ADMIN: la voce non e' dovuta. Da ogni stato non terminale; una voce IN_CORSO con il lock ancora valido non si
   * chiude (un'esecuzione automatica ci sta lavorando). La transition e' una sola UPDATE condizionata.
   * Chi chiude e' in `chiusa_da`, il motivo in `motivo_chiusura` (stesso UPDATE) e nell'audit (`activity_logs`).
   */
  async segnaNonDovuta(
    tenantId: string,
    id: string,
    userId: string,
    motivo: string
  ): Promise<VoceRiallineamentoRiga> {
    return this.nelTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const righe = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "stato" = 'NON_DOVUTA', "chiusa_da" = ${userId}::uuid, "motivo_chiusura" = ${motivo},
                 "bloccata_fino" = NULL, "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${id}::uuid
             AND ("stato"::text IN ('DA_FARE', 'IN_ERRORE')
                  OR ("stato"::text = 'IN_CORSO' AND ("bloccata_fino" IS NULL OR "bloccata_fino" < now())))
          RETURNING "id"::text AS "id"`
        if (righe.length === 0)
          await this.spiegaRifiuto(tx, tenantId, id, 'segnare come non dovuta')
        const voce = await tx.rentriRiallineamento.findFirstOrThrow({ where: { id, tenantId } })
        await tx.activityLog.create({
          data: {
            tenantId,
            userId,
            action: 'RENTRI_RIALLINEAMENTO_NON_DOVUTA',
            description: 'Voce di riallineamento RENTRI segnata come non dovuta',
            metadata: { voceId: id, tipo: voce.tipo, oggettoId: voce.oggettoId, motivo },
          },
        })
        return this.comeRiga(voce)
      })
    )
  }

  /**
   * «Riprova»: la voce in errore torna da fare con i tentativi azzerati (altri 5 giri), ripulita del lock. Solo da
   * `IN_ERRORE` (il trigger K3 ammette `IN_ERRORE -> DA_FARE`).
   */
  async riprova(tenantId: string, id: string, userId: string): Promise<VoceRiallineamentoRiga> {
    return this.nelTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const righe = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "stato" = 'DA_FARE', "tentativi" = 0, "bloccata_fino" = NULL, "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${id}::uuid AND "stato"::text = 'IN_ERRORE'
          RETURNING "id"::text AS "id"`
        if (righe.length === 0) await this.spiegaRifiuto(tx, tenantId, id, 'riprovare')
        const voce = await tx.rentriRiallineamento.findFirstOrThrow({ where: { id, tenantId } })
        await tx.activityLog.create({
          data: {
            tenantId,
            userId,
            action: 'RENTRI_RIALLINEAMENTO_RIPROVA',
            description: 'Voce di riallineamento RENTRI rimessa in coda',
            metadata: { voceId: id, tipo: voce.tipo, oggettoId: voce.oggettoId },
          },
        })
        return this.comeRiga(voce)
      })
    )
  }

  /** Perche' l'UPDATE condizionata non ha toccato nulla: voce inesistente, terminale, non in errore o in esecuzione. */
  private async spiegaRifiuto(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id: string,
    azione: string
  ): Promise<never> {
    const voce = await tx.rentriRiallineamento.findFirst({ where: { id, tenantId } })
    if (!voce) throw new VoceRiallineamentoNonTrovataError()
    if (voce.stato === 'IN_CORSO') throw new VoceInEsecuzioneError()
    throw new TransizioneVoceNonAmmessaError(voce.stato, azione)
  }

  private comeRiga(r: {
    id: string
    tenantId: string
    periodoId: string
    tipo: string
    oggettoTipo: string
    oggettoId: string
    stato: string
    scadenza: Date | null
    tentativi: number
    bloccataFino: Date | null
    ultimoErroreCodice: string | null
    ultimoErrore: string | null
    motivoChiusura: string | null
    chiusaDa: string | null
    createdAt: Date
    updatedAt: Date
  }): VoceRiallineamentoRiga {
    return { ...r, tipo: r.tipo as RiallineamentoTipo, stato: r.stato as RiallineamentoStato }
  }

  /** `TenantContext` esplicito: la RLS opera sull'azienda indicata. */
  private nelTenant<R>(tenantId: string, fn: () => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, fn)
  }
}
