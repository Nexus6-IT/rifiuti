/**
 * Azioni manuali sulla coda di trasmissione del registro a RENTRI (F2-9, D12).
 *
 * REGOLA CHIAVE: non si ritrasmette mai cio' che RENTRI potrebbe gia' avere. Un'annotazione torna
 * `DA_TRASMETTERE` solo se l'ultimo esito e' definitivo e negativo (`RIFIUTATA`) o se non e' mai
 * partita (`NON_TRASMISSIBILE`, dopo una correzione dei dati). `INCERTA`, `IN_INVIO`,
 * `ATTESA_ESITO`, `TRASMESSA` e `GIA_SU_RENTRI` non si toccano mai da qui: l'incerta si scioglie
 * solo con la verifica (D11). Ogni UPDATE porta lo stato di partenza nel `WHERE`.
 *
 * Ogni azione scrive l'audit nella STESSA transazione. L'audit ha conteggi e id, mai il corpo
 * inviato ne' testo libero dell'utente (D15).
 */
import { Injectable } from '@nestjs/common'
import type { Prisma, StatoTrasmissioneRentri } from '@prisma/client'
import { LoggerService } from '../../../core/logger/logger.service'
import { TenantContext } from '../../../core/context/tenant-context'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { RegistroNonTrovatoError } from '../../registro/registri.service'
import {
  MovimentoNonTrovatoError,
  RichiestaTrasmissioneNonValidaError,
  TrasmissioneNonModificabileError,
  richiediAmministratore,
} from './errori-azioni-rentri-registro'
import { NESSUNA_CATENA_DA_RICONCILIARE } from './catena-importata'

type Tx = Prisma.TransactionClient

export const MAX_MOVIMENTI_PER_ACCODAMENTO = 1000
export const MAX_INTERVALLO_DICHIARAZIONE = 10_000
const MAX_ID_IN_AUDIT = 200
const PROFONDITA_MASSIMA_CATENA = 1000

/** Stati da cui un'annotazione si puo' riportare in coda a mano. */
const RIACCODABILI: StatoTrasmissioneRentri[] = ['RIFIUTATA', 'NON_TRASMISSIBILE']

/**
 * Motivo con cui lo sblocco dell'import (I9) esclude dall'invio automatico le righe `DA_TRASMETTERE`: il giro
 * periodico non le prende, le rilascia «Trasmetti ora» quando sono scelte esplicitamente.
 */
export const MOTIVO_ESCLUSIONE_IMPORT = 'Importato: parte solo con Trasmetti ora'

export interface EsitoAccodamento {
  /** Righe nuove create `DA_TRASMETTERE`. */
  accodate: number
  /** Righe `RIFIUTATA`/`NON_TRASMISSIBILE` riportate `DA_TRASMETTERE`. */
  riaccodate: number
  /** Righe importate (I9) scelte e rilasciate dall'esclusione dello sblocco: partono col giro di questo «Trasmetti ora». */
  rilasciate?: number
  /** Predecessori non trasmessi delle correzioni, accodati insieme (compresi in accodate/riaccodate). */
  predecessori: number
  /** Annotazioni scelte ma non accodabili (gia' in coda, in volo, incerte o trasmesse). */
  saltate: number
  saltatePerStato: Partial<Record<StatoTrasmissioneRentri, number>>
  /** Annotazioni escluse dall'invio automatico: saltate (comprese in `saltate`, non in `saltatePerStato`). */
  saltateEscluse: number
  /**
   * Fase 3: motivi di salto che non sono uno stato di riga. Presente solo se non vuoto.
   * `PREDECESSORE_DA_RICONCILIARE`: correzione di un movimento importato non ancora riconciliato.
   */
  motiviSaltate?: { PREDECESSORE_DA_RICONCILIARE?: number }
}

export interface EsitoDichiarazione {
  dichiarate: number
  /** Movimenti dell'intervallo con una riga che non si tocca (in coda, in volo, incerta, trasmessa). */
  saltate: number
  saltatePerStato: Partial<Record<StatoTrasmissioneRentri, number>>
  /** Movimenti realmente presenti nell'intervallo. */
  movimentiNellIntervallo: number
}

/** Messaggio comune: annotazione su un registro chiuso su RENTRI (E3). */
export const MESSAGGIO_REGISTRO_CHIUSO =
  "Il registro è chiuso su RENTRI: l'annotazione resta nel registro locale ma non sarà trasmessa."

const unici = <T>(xs: T[]) => [...new Set(xs)]

@Injectable()
export class AccodaTrasmissioneRentriUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('AccodaTrasmissioneRentriUseCase')
  }

  private nelTenant<R>(tenantId: string, fn: (tx: Tx) => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, async () => await this.prisma.$transaction(fn))
  }

  private async registroDellAzienda(
    tx: Tx,
    tenantId: string,
    registroId: string,
    ammettiChiuso = false
  ) {
    // eREGI E3: stesso lock dei lotti e della chiusura, preso PRIMA di leggere i flag: o la
    // chiusura ha gia' prenotato (e qui si rifiuta) o questa transazione crea le righe prima del
    // suo conteggio e la chiusura le trova. Stessa chiave di `escludi`/`reincludi`.
    if (!ammettiChiuso) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro|' + registroId}))`
    }
    const registro = await tx.registroRifiuti.findFirst({
      where: { id: registroId, tenantId },
      select: { id: true, rentriChiusoIl: true, rentriChiusuraRichiestaIl: true },
    })
    if (!registro) throw new RegistroNonTrovatoError()
    // eREGI E3: la registrazione locale e' nostra e resta; verso un registro chiuso non si accoda.
    if (
      !ammettiChiuso &&
      (registro.rentriChiusoIl !== null || registro.rentriChiusuraRichiestaIl !== null)
    )
      throw new TrasmissioneNonModificabileError(MESSAGGIO_REGISTRO_CHIUSO)
  }

  /**
   * Accoda le annotazioni scelte (1..1000 del registro) e i predecessori non trasmessi delle
   * correzioni (la catena intera: l'ordine lo decide `selezionaLotto`).
   * @throws MovimentoNonTrovatoError se una non e' di questo registro/azienda (nulla viene accodato)
   */
  async accoda(
    tenantId: string,
    utenteId: string,
    registroId: string,
    movimentoIds: string[]
  ): Promise<EsitoAccodamento> {
    const scelti = unici(movimentoIds)
    if (scelti.length === 0 || scelti.length > MAX_MOVIMENTI_PER_ACCODAMENTO) {
      throw new RichiestaTrasmissioneNonValidaError(
        `Indica da 1 a ${MAX_MOVIMENTI_PER_ACCODAMENTO} annotazioni.`
      )
    }

    return this.nelTenant(tenantId, async tx => {
      await this.registroDellAzienda(tx, tenantId, registroId)
      const trovati = await tx.wasteMovement.findMany({
        where: { id: { in: scelti }, tenantId, registroId },
        select: { id: true, type: true, movimentoRettificatoId: true },
      })
      if (trovati.length !== scelti.length) throw new MovimentoNonTrovatoError()

      const {
        accodate,
        riaccodate,
        rilasciate,
        predecessoriAccodati,
        saltate,
        saltatePerStato,
        saltateEscluse,
        saltatePredecessoreDaRiconciliare,
        nuove,
        daRiportare,
        rilasciatiIds,
      } = await this.applicaAccodamento(
        tx,
        tenantId,
        utenteId,
        registroId,
        trovati,
        new Set(scelti)
      )

      const esito: EsitoAccodamento = {
        accodate,
        riaccodate,
        ...(rilasciate > 0 ? { rilasciate } : {}),
        predecessori: predecessoriAccodati,
        saltate,
        saltatePerStato,
        saltateEscluse,
        ...(saltatePredecessoreDaRiconciliare > 0
          ? {
              motiviSaltate: {
                PREDECESSORE_DA_RICONCILIARE: saltatePredecessoreDaRiconciliare,
              },
            }
          : {}),
      }
      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_ACCODATI',
          description: `Annotazioni accodate per RENTRI: ${accodate + riaccodate + rilasciate}, saltate: ${saltate}`,
          metadata: {
            registroId,
            ...esito,
            movimentoIds: [...nuove, ...daRiportare, ...rilasciatiIds].slice(0, MAX_ID_IN_AUDIT),
          },
        },
      })
      await this.auditRilascio(tx, tenantId, utenteId, registroId, rilasciatiIds)
      return esito
    })
  }

  /** I9: audit dedicato delle righe importate rilasciate dall'esclusione dello sblocco (nessuna riga se zero). */
  private async auditRilascio(
    tx: Tx,
    tenantId: string,
    utenteId: string,
    registroId: string,
    rilasciatiIds: string[]
  ): Promise<void> {
    if (rilasciatiIds.length === 0) return
    await tx.activityLog.create({
      data: {
        tenantId,
        userId: utenteId,
        action: 'RENTRI_REGISTRO_IMPORTATI_RILASCIATI',
        description: `Movimenti importati rilasciati per l'invio a RENTRI: ${rilasciatiIds.length}`,
        metadata: {
          registroId,
          rilasciate: rilasciatiIds.length,
          movimentoIds: rilasciatiIds.slice(0, MAX_ID_IN_AUDIT),
        },
      },
    })
  }

  /**
   * «Trasmetti gli importati fermi» (I9, ADMIN, con conferma): rilascia in ordine di protocollo le righe
   * importate ancora escluse dallo sblocco, fino a {@link MAX_MOVIMENTI_PER_ACCODAMENTO} per volta. E' lo
   * stesso rilascio di «Trasmetti ora» su quelle righe scelte una per una: l'invio resta soggetto
   * all'interruttore e al certificato, e l'ordine d'invio lo decide la prenotazione.
   * @throws RuoloNonAutorizzatoRentriError se il ruolo non e' amministratore
   * @throws RichiestaTrasmissioneNonValidaError senza `conferma: true`
   */
  async rilasciaImportatiFermi(
    tenantId: string,
    utenteId: string,
    ruolo: string,
    registroId: string,
    conferma: boolean
  ): Promise<EsitoAccodamento> {
    richiediAmministratore(ruolo)
    if (conferma !== true) {
      throw new RichiestaTrasmissioneNonValidaError(
        "Per trasmettere i movimenti importati fermi serve la conferma esplicita dell'operazione."
      )
    }
    return this.nelTenant(tenantId, async tx => {
      await this.registroDellAzienda(tx, tenantId, registroId)
      const fermi = await tx.movimentoTrasmissioneRentri.findMany({
        where: {
          tenantId,
          registroId,
          origine: 'IMPORTAZIONE',
          stato: 'DA_TRASMETTERE',
          esclusoIl: { not: null },
        },
        select: { movimentoId: true },
        orderBy: [
          { movimento: { progressiveYear: 'asc' } },
          { movimento: { progressiveNumber: 'asc' } },
        ],
        take: MAX_MOVIMENTI_PER_ACCODAMENTO,
      })
      const ids = fermi.map(f => f.movimentoId)
      const movimenti =
        ids.length > 0
          ? await tx.wasteMovement.findMany({
              where: { id: { in: ids }, tenantId, registroId },
              select: { id: true, type: true, movimentoRettificatoId: true },
            })
          : []
      const r =
        movimenti.length > 0
          ? await this.applicaAccodamento(
              tx,
              tenantId,
              utenteId,
              registroId,
              movimenti,
              new Set(ids)
            )
          : null
      const esito: EsitoAccodamento = {
        accodate: r?.accodate ?? 0,
        riaccodate: r?.riaccodate ?? 0,
        rilasciate: r?.rilasciate ?? 0,
        predecessori: r?.predecessoriAccodati ?? 0,
        saltate: r?.saltate ?? 0,
        saltatePerStato: r?.saltatePerStato ?? {},
        saltateEscluse: r?.saltateEscluse ?? 0,
      }
      await this.auditRilascio(tx, tenantId, utenteId, registroId, r?.rilasciatiIds ?? [])
      return esito
    })
  }

  /**
   * Cuore comune di `accoda` e `accodaStorico`: dato un insieme di movimenti di partenza, risale la
   * catena dei predecessori (stesso registro e azienda) e accoda tutto: crea le righe mancanti
   * (`MANUALE`) e riporta in coda solo `RIFIUTATA`/`NON_TRASMISSIBILE`. Le altre righe dei movimenti
   * `scelti` si contano come saltate; quelle dei predecessori no (gia' trasmesso o in volo e' ok).
   */
  private async applicaAccodamento(
    tx: Tx,
    tenantId: string,
    utenteId: string,
    registroId: string,
    partenza: Array<{
      id: string
      type: 'CARICO' | 'SCARICO'
      movimentoRettificatoId: string | null
    }>,
    scelti: Set<string>
  ) {
    const tutti = new Map(partenza.map(m => [m.id, m]))
    const predecessori = new Set<string>()
    let fronte = partenza.map(m => m.movimentoRettificatoId).filter((x): x is string => !!x)
    for (let giro = 0; fronte.length > 0 && giro < PROFONDITA_MASSIMA_CATENA; giro++) {
      const nuovi = unici(fronte).filter(id => !tutti.has(id))
      if (nuovi.length === 0) break
      const letti = await tx.wasteMovement.findMany({
        where: { id: { in: nuovi }, tenantId, registroId },
        select: { id: true, type: true, movimentoRettificatoId: true },
      })
      for (const m of letti) {
        tutti.set(m.id, m)
        predecessori.add(m.id)
      }
      fronte = letti.map(m => m.movimentoRettificatoId).filter((x): x is string => !!x)
    }

    const righe = await tx.movimentoTrasmissioneRentri.findMany({
      where: { tenantId, movimentoId: { in: [...tutti.keys()] } },
      select: { movimentoId: true, stato: true, esclusoIl: true, origine: true },
    })
    const statoDi = new Map(righe.map(r => [r.movimentoId, r.stato]))
    // I9: una riga importata esclusa dallo sblocco si rilascia solo se scelta; non e' un'esclusione dell'amministratore.
    const importateEscluse = new Set(
      righe
        .filter(
          r => r.origine === 'IMPORTAZIONE' && r.stato === 'DA_TRASMETTERE' && r.esclusoIl !== null
        )
        .map(r => r.movimentoId)
    )
    const escluse = new Set(righe.filter(r => r.esclusoIl !== null).map(r => r.movimentoId))

    // Fase 3: una correzione la cui catena passa da un importato `DA_RICONCILIARE` non si accoda
    // (ne' lei ne' i suoi predecessori: il predecessore importato ha gia' la sua riga bloccata).
    const daRiconciliare = (id: string): boolean => {
      const visti = new Set<string>()
      let corrente = tutti.get(id)?.movimentoRettificatoId ?? null
      while (corrente !== null && !visti.has(corrente)) {
        visti.add(corrente)
        if (statoDi.get(corrente) === 'DA_RICONCILIARE') return true
        corrente = tutti.get(corrente)?.movimentoRettificatoId ?? null
      }
      return false
    }

    const nuove: string[] = []
    const daRiportare: string[] = []
    const daRilasciare: string[] = []
    const saltatePerStato: Partial<Record<StatoTrasmissioneRentri, number>> = {}
    let saltate = 0
    let saltateEscluse = 0
    let saltatePredecessoreDaRiconciliare = 0
    let predecessoriAccodati = 0
    for (const id of tutti.keys()) {
      const stato = statoDi.get(id)
      const eScelto = scelti.has(id)
      if (stato !== 'DA_RICONCILIARE' && daRiconciliare(id)) {
        if (eScelto) {
          saltate++
          saltatePredecessoreDaRiconciliare++
        }
      } else if (importateEscluse.has(id)) {
        // Importata sbloccata (I9): la rilascia «Trasmetti ora» scegliendola. Se non e' scelta resta ferma.
        if (eScelto) daRilasciare.push(id)
      } else if (escluse.has(id)) {
        // Esclusa dall'invio automatico: si riabilita solo con la reinclusione (ADMIN).
        if (eScelto) {
          saltate++
          saltateEscluse++
        }
      } else if (stato === undefined) {
        nuove.push(id)
        if (!eScelto) predecessoriAccodati++
      } else if (RIACCODABILI.includes(stato)) {
        daRiportare.push(id)
        if (!eScelto) predecessoriAccodati++
      } else if (eScelto) {
        // Un predecessore gia' trasmesso o in volo non e' un problema: non si conta come saltato.
        saltate++
        saltatePerStato[stato] = (saltatePerStato[stato] ?? 0) + 1
      }
    }

    let accodate = 0
    if (nuove.length > 0) {
      const r = await tx.movimentoTrasmissioneRentri.createMany({
        data: nuove.map(id => ({
          tenantId,
          movimentoId: id,
          registroId,
          tipo: tutti.get(id)!.type,
          origine: 'MANUALE' as const,
          accodatoDa: utenteId,
        })),
        skipDuplicates: true,
      })
      accodate = r.count
      // Una riga comparsa nel frattempo (adozione automatica) non e' un errore: e' gia' in coda.
      saltate += nuove.length - r.count
    }
    let riaccodate = 0
    if (daRiportare.length > 0) {
      const r = await tx.movimentoTrasmissioneRentri.updateMany({
        where: { tenantId, movimentoId: { in: daRiportare }, stato: { in: RIACCODABILI } },
        data: {
          stato: 'DA_TRASMETTERE',
          bloccatoInvio: false,
          motivoBlocco: null,
          ultimoErrore: null,
          accodatoDa: utenteId,
        },
      })
      riaccodate = r.count
    }

    let rilasciate = 0
    if (daRilasciare.length > 0) {
      const r = await tx.movimentoTrasmissioneRentri.updateMany({
        where: {
          tenantId,
          movimentoId: { in: daRilasciare },
          origine: 'IMPORTAZIONE',
          stato: 'DA_TRASMETTERE',
          esclusoIl: { not: null },
        },
        data: { esclusoIl: null, esclusoDa: null, motivoEsclusione: null, accodatoDa: utenteId },
      })
      rilasciate = r.count
      // Il lock del registro (preso da `registroDellAzienda`) impedisce che la riga cambi fra lettura e
      // UPDATE: le righe scelte sono quelle rilasciate.
      this.logger.info('Righe importate rilasciate da Trasmetti ora', { tenantId, rilasciate })
    }

    return {
      accodate,
      riaccodate,
      rilasciate,
      predecessoriAccodati,
      saltate,
      saltatePerStato,
      saltateEscluse,
      saltatePredecessoreDaRiconciliare,
      nuove,
      daRiportare,
      rilasciatiIds: rilasciate > 0 ? daRilasciare : [],
    }
  }

  /**
   * "Trasmetti lo storico": accoda i movimenti dell'ANNO indicato che non hanno ancora una riga.
   * Non riporta in coda le rifiutate dell'anno; per le correzioni accoda anche i predecessori non
   * trasmessi (anche di anni precedenti), come `accoda`.
   * NB per l'API (Task 10): e' un'operazione massiva, il controller deve riservarla agli ADMIN (ruolo effettivo).
   * @throws RichiestaTrasmissioneNonValidaError senza `conferma: true` o con un anno non valido
   */
  async accodaStorico(
    tenantId: string,
    utenteId: string,
    registroId: string,
    anno: number,
    conferma: boolean
  ): Promise<EsitoAccodamento> {
    if (conferma !== true) {
      throw new RichiestaTrasmissioneNonValidaError(
        "Per trasmettere lo storico serve la conferma esplicita dell'operazione."
      )
    }
    if (!Number.isInteger(anno) || anno < 2000 || anno > 2100) {
      throw new RichiestaTrasmissioneNonValidaError('Anno non valido.')
    }
    return this.nelTenant(tenantId, async tx => {
      await this.registroDellAzienda(tx, tenantId, registroId)
      const inseriti = await tx.$queryRaw<Array<{ movimento_id: string }>>`
        INSERT INTO "movimenti_trasmissione_rentri"
          ("tenant_id", "movimento_id", "registro_id", "tipo", "origine", "accodato_da", "updated_at")
        SELECT m."tenant_id", m."id", m."registro_id", m."type", 'MANUALE', ${utenteId}::uuid, now()
        FROM "waste_movements" m
        WHERE m."tenant_id" = ${tenantId}::uuid
          AND m."registro_id" = ${registroId}::uuid
          AND m."progressive_year" = ${anno}
          AND m."import_source" IS NULL
          AND ${NESSUNA_CATENA_DA_RICONCILIARE}
          AND NOT EXISTS (
            SELECT 1 FROM "movimenti_trasmissione_rentri" t
            WHERE t."movimento_id" = m."id" AND t."tenant_id" = m."tenant_id")
        ORDER BY m."progressive_number"
        ON CONFLICT ("movimento_id") DO NOTHING
        RETURNING "movimento_id"`
      // Le correzioni dell'anno con un predecessore di anni precedenti: si accoda anche quello
      // ("come accoda"), altrimenti la correzione resterebbe in attesa per sempre.
      const correzioni = inseriti.length
        ? await tx.wasteMovement.findMany({
            where: {
              tenantId,
              registroId,
              id: { in: inseriti.map(r => r.movimento_id) },
              movimentoRettificatoId: { not: null },
            },
            select: { id: true, type: true, movimentoRettificatoId: true },
          })
        : []
      const pred =
        correzioni.length > 0
          ? await this.applicaAccodamento(tx, tenantId, utenteId, registroId, correzioni, new Set())
          : null
      const esito: EsitoAccodamento = {
        accodate: inseriti.length + (pred?.accodate ?? 0),
        riaccodate: pred?.riaccodate ?? 0,
        predecessori: pred?.predecessoriAccodati ?? 0,
        saltate: 0,
        saltatePerStato: {},
        saltateEscluse: 0,
      }
      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_ACCODATI',
          description: `Storico ${anno} accodato per RENTRI: ${inseriti.length} annotazioni`,
          metadata: {
            registroId,
            anno,
            storico: true,
            accodate: esito.accodate,
            predecessori: esito.predecessori,
            movimentoIds: inseriti.slice(0, MAX_ID_IN_AUDIT).map(r => r.movimento_id),
          },
        },
      })
      return esito
    })
  }

  /**
   * Toglie un'annotazione dalla coda: si cancella la riga solo se `DA_TRASMETTERE` e accodata a mano
   * (origine `MANUALE`). Un importato rilasciato (I9, origine `IMPORTAZIONE`, non escluso) torna invece
   * fermo, con audit `RENTRI_REGISTRO_IMPORTATO_FERMATO`. Una riga `AUTOMATICA`/`CORREZIONE` il job la riadotterebbe: per quella un
   * amministratore, passando `{ ruolo, motivo }`, ottiene invece l'esclusione dall'invio
   * automatico ({@link escludiDaInvioAutomatico}); senza ruolo ADMIN o senza motivo resta 409.
   * @throws TrasmissioneNonModificabileError (409) se la riga e' in un altro stato (intatta)
   * @throws MovimentoNonTrovatoError (404) se non c'e' nessuna riga per questa azienda
   */
  async togliDallaCoda(tenantId: string, utenteId: string, movimentoId: string): Promise<void> {
    await this.nelTenant(tenantId, async tx => {
      // I9: un importato gia' rilasciato (in coda, non ancora partito) non si cancella: torna fermo,
      // escluso col motivo dello sblocco, e riparte solo scegliendolo di nuovo. Stessa chiave di
      // `prenota`: una prenotazione in corso si completa prima e non vede la riga cambiare.
      const importata = await tx.movimentoTrasmissioneRentri.findFirst({
        where: { tenantId, movimentoId, origine: 'IMPORTAZIONE' },
        select: { registroId: true },
      })
      if (importata) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro|' + importata.registroId}))`
        const fermata = await tx.movimentoTrasmissioneRentri.updateMany({
          where: {
            tenantId,
            movimentoId,
            origine: 'IMPORTAZIONE',
            stato: 'DA_TRASMETTERE',
            bloccatoInvio: false,
            esclusoIl: null,
          },
          data: {
            esclusoIl: new Date(),
            esclusoDa: utenteId,
            motivoEsclusione: MOTIVO_ESCLUSIONE_IMPORT,
          },
        })
        if (fermata.count === 1) {
          await tx.activityLog.create({
            data: {
              tenantId,
              userId: utenteId,
              action: 'RENTRI_REGISTRO_IMPORTATO_FERMATO',
              description:
                'Movimento importato tolto dalla coda: torna fermo, parte solo con «Trasmetti ora»',
              metadata: { movimentoId },
            },
          })
          return
        }
      }
      // Solo le righe accodate a mano: le AUTOMATICHE/CORREZIONE le riadotterebbe il job.
      const r = await tx.movimentoTrasmissioneRentri.deleteMany({
        where: { tenantId, movimentoId, stato: 'DA_TRASMETTERE', origine: 'MANUALE' },
      })
      if (r.count === 0) {
        const esiste = await tx.movimentoTrasmissioneRentri.findFirst({
          where: { tenantId, movimentoId },
          select: { stato: true, origine: true, esclusoIl: true },
        })
        if (!esiste) throw new MovimentoNonTrovatoError()
        if (esiste.stato === 'DA_TRASMETTERE') {
          if (esiste.origine === 'IMPORTAZIONE' && esiste.esclusoIl) {
            throw new TrasmissioneNonModificabileError(
              'Movimento importato sbloccato: è fermo e parte solo con «Trasmetti ora»; finché non lo scegli non viene inviato.'
            )
          }
          if (esiste.esclusoIl) {
            throw new TrasmissioneNonModificabileError(
              "L'annotazione è già esclusa dall'invio automatico."
            )
          }
          throw new TrasmissioneNonModificabileError(
            "L'annotazione è stata accodata dall'invio automatico: se la togliessi, il prossimo giro la riaccoderebbe. Un amministratore può escluderla dall'invio automatico indicando il motivo."
          )
        }
        throw new TrasmissioneNonModificabileError(
          "L'annotazione non è più in coda: si può togliere solo prima dell'invio."
        )
      }
      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_TOLTO_DALLA_CODA',
          description: 'Annotazione tolta dalla coda di trasmissione a RENTRI',
          metadata: { movimentoId },
        },
      })
    })
  }

  /**
   * Esclude una singola annotazione dall'invio automatico (ADMIN, con motivo). La riga resta
   * `DA_TRASMETTERE` ma la prenotazione non la sceglie e l'adozione non la ricrea (esiste gia').
   * Un movimento senza riga (non ancora adottato) ottiene una riga esclusa. Vale SOLO per righe
   * `AUTOMATICA`/`CORREZIONE` in `DA_TRASMETTERE`: ogni altra (in volo, incerta, trasmessa,
   * rifiutata, manuale) e' 409 e non si tocca; il CHECK del database lo garantisce in piu'.
   * Il motivo sta sulla riga (come `motivo_blocco`); l'audit ne riporta solo la lunghezza.
   * @throws MovimentoNonTrovatoError, TrasmissioneNonModificabileError, RichiestaTrasmissioneNonValidaError
   */
  async escludiDaInvioAutomatico(
    tenantId: string,
    utenteId: string,
    ruolo: string,
    movimentoId: string,
    motivo: string
  ): Promise<void> {
    richiediAmministratore(ruolo)
    const testo = (motivo ?? '').trim()
    if (testo === '' || testo.length > 500) {
      throw new RichiestaTrasmissioneNonValidaError(
        "Indica il motivo dell'esclusione (al massimo 500 caratteri)."
      )
    }
    await this.nelTenant(tenantId, async tx => {
      const movimento = await tx.wasteMovement.findFirst({
        where: { id: movimentoId, tenantId },
        select: { id: true, registroId: true, type: true, movimentoRettificatoId: true },
      })
      if (!movimento) throw new MovimentoNonTrovatoError()
      // Stessa chiave di `prenota` (bloccante qui): una prenotazione in corso si completa prima, e
      // non vede una riga cambiare sotto i piedi ("Prenotazione incompleta").
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro|' + movimento.registroId}))`
      // NOT EXISTS e non solo ON CONFLICT: il trigger dei movimenti importati (Fase 3) scatta PRIMA del
      // controllo del conflitto e rifiuterebbe questa origine su un importato che ha gia' la sua
      // riga DA_RICONCILIARE; cosi' l'UPDATE sotto la tratta come un 409.
      // Nessuna riga: la si crea gia' esclusa. Una riga comparsa nel frattempo (adozione del job)
      // non e' un errore: l'UPDATE qui sotto decide in base al suo stato.
      // Una correzione la cui catena parte da un importato non riconciliato NON riceve una riga
      // (Q4): lo stesso filtro dell'adozione, cosi' l'esclusione non sporca la coda.
      await tx.$executeRaw`
        INSERT INTO "movimenti_trasmissione_rentri"
          ("tenant_id", "movimento_id", "registro_id", "tipo", "origine", "accodato_da", "updated_at")
        SELECT m."tenant_id", m."id", m."registro_id", m."type",
          (CASE WHEN m."movimento_rettificato_id" IS NOT NULL THEN 'CORREZIONE' ELSE 'AUTOMATICA' END)::"origine_trasmissione_rentri",
          ${utenteId}::uuid, now()
        FROM "waste_movements" m
        WHERE m."id" = ${movimento.id}::uuid AND m."tenant_id" = ${tenantId}::uuid
          AND ${NESSUNA_CATENA_DA_RICONCILIARE}
          AND NOT EXISTS (
            SELECT 1 FROM "movimenti_trasmissione_rentri" t
            WHERE t."movimento_id" = m."id" AND t."tenant_id" = m."tenant_id")
        ON CONFLICT ("movimento_id") DO NOTHING`
      const r = await tx.movimentoTrasmissioneRentri.updateMany({
        where: {
          tenantId,
          movimentoId,
          stato: 'DA_TRASMETTERE',
          bloccatoInvio: false,
          origine: { in: ['AUTOMATICA', 'CORREZIONE'] },
          esclusoIl: null,
        },
        data: { esclusoIl: new Date(), esclusoDa: utenteId, motivoEsclusione: testo },
      })
      if (r.count === 0) {
        const riga = await tx.movimentoTrasmissioneRentri.findFirst({
          where: { tenantId, movimentoId },
          select: { stato: true, origine: true, esclusoIl: true },
        })
        if (!riga) {
          if (movimento.movimentoRettificatoId) {
            throw new TrasmissioneNonModificabileError(
              "Correzione di un movimento importato: non si accoda finché l'importato non è riconciliato."
            )
          }
          throw new MovimentoNonTrovatoError()
        }
        if (riga.stato === 'DA_RICONCILIARE') {
          throw new TrasmissioneNonModificabileError(
            "Movimento importato da un altro programma: non si esclude, resta fuori dall'invio finché non è riconciliato."
          )
        }
        if (riga.origine === 'IMPORTAZIONE' && riga.esclusoIl) {
          throw new TrasmissioneNonModificabileError(
            'Movimento importato sbloccato: è fermo e parte solo con «Trasmetti ora»; non serve escluderlo.'
          )
        }
        if (riga.esclusoIl) {
          throw new TrasmissioneNonModificabileError(
            "L'annotazione è già esclusa dall'invio automatico."
          )
        }
        if (riga.stato === 'DA_TRASMETTERE' && riga.origine === 'IMPORTAZIONE') {
          throw new TrasmissioneNonModificabileError(
            'Movimento importato già rilasciato: è in coda e parte al prossimo invio. Per fermarlo usa «Togli dalla coda»: torna fermo e parte solo con «Trasmetti ora».'
          )
        }
        if (riga.stato === 'DA_TRASMETTERE' && riga.origine === 'MANUALE') {
          throw new TrasmissioneNonModificabileError(
            "L'annotazione è stata accodata a mano: usa «Togli dalla coda»."
          )
        }
        throw new TrasmissioneNonModificabileError(
          "L'annotazione non è più in coda: l'esclusione vale solo prima dell'invio."
        )
      }
      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_ESCLUSO_INVIO_AUTOMATICO',
          description: "Annotazione esclusa dall'invio automatico a RENTRI",
          metadata: { movimentoId, motivoLunghezza: testo.length },
        },
      })
    })
  }

  /**
   * Annulla l'esclusione (ADMIN). Una riga nata dall'esclusione (`tentativi = 0` e nessuna
   * transazione) si cancella e il job la riadotta se spetta (D3: nessuna riga nasce da qui). Una
   * riga con storia (tentativi o transazione) resta e perde solo le tre colonne `escluso_*`:
   * era gia' `DA_TRASMETTERE`, nessun nuovo percorso. Stato, blocco e origine stanno nel `WHERE`:
   * una riga che nel frattempo ha cambiato stato non si tocca.
   * @throws TrasmissioneNonModificabileError (409) se la riga non e' esclusa
   * @throws MovimentoNonTrovatoError (404) se non c'e' nessuna riga
   */
  async reincludiNellInvioAutomatico(
    tenantId: string,
    utenteId: string,
    ruolo: string,
    movimentoId: string
  ): Promise<void> {
    richiediAmministratore(ruolo)
    await this.nelTenant(tenantId, async tx => {
      const movimento = await tx.wasteMovement.findFirst({
        where: { id: movimentoId, tenantId },
        select: { registroId: true },
      })
      if (!movimento) throw new MovimentoNonTrovatoError()
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rentri-registro|' + movimento.registroId}))`
      const filtro = {
        tenantId,
        movimentoId,
        stato: 'DA_TRASMETTERE' as const,
        bloccatoInvio: false,
        origine: { in: ['AUTOMATICA', 'CORREZIONE'] as Array<'AUTOMATICA' | 'CORREZIONE'> },
        esclusoIl: { not: null },
      }
      // Riga nata dall'esclusione (mai prenotata): si cancella e il job la riadotta se spetta.
      let r = await tx.movimentoTrasmissioneRentri.deleteMany({
        where: { ...filtro, tentativi: 0, transazioneId: null },
      })
      if (r.count === 0) {
        // Riga con storia (es. RIFIUTATA e riaccodata, poi esclusa): e' gia' legittimamente
        // `DA_TRASMETTERE`, non un nuovo percorso. Si azzerano solo le colonne di esclusione, cosi'
        // tentativi, transazione e messaggi restano.
        r = await tx.movimentoTrasmissioneRentri.updateMany({
          where: filtro,
          data: { esclusoIl: null, esclusoDa: null, motivoEsclusione: null },
        })
      }
      if (r.count === 0) {
        const riga = await tx.movimentoTrasmissioneRentri.findFirst({
          where: { tenantId, movimentoId },
          select: { id: true, stato: true, origine: true, esclusoIl: true },
        })
        if (!riga) throw new MovimentoNonTrovatoError()
        if (riga.origine === 'IMPORTAZIONE' && riga.stato === 'DA_TRASMETTERE' && riga.esclusoIl) {
          // I9: l'importato sbloccato non ha un invio automatico a cui tornare; parte scegliendolo.
          throw new TrasmissioneNonModificabileError(
            'Movimento importato sbloccato: è fermo e parte solo con «Trasmetti ora»; sceglilo nel registro e premi «Trasmetti selezionati».'
          )
        }
        throw new TrasmissioneNonModificabileError(
          "L'annotazione non è esclusa dall'invio automatico."
        )
      }
      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_RIINCLUSO_INVIO_AUTOMATICO',
          description: "Annotazione reinclusa nell'invio automatico a RENTRI",
          metadata: { movimentoId },
        },
      })
    })
  }

  /**
   * Per chi arriva da un altro programma che ha gia' trasmesso (D12, riservato agli ADMIN): le
   * annotazioni dell'intervallo (anno, da..a) diventano `GIA_SU_RENTRI`, bloccate col motivo.
   * Solo su movimenti senza riga, `RIFIUTATA`/`NON_TRASMISSIBILE` o `DA_TRASMETTERE` esclusi dall'invio
   * automatico; le altre non si toccano.
   */
  async dichiaraGiaSuRentri(
    tenantId: string,
    utenteId: string,
    ruolo: string,
    registroId: string,
    anno: number,
    daProgressivo: number,
    aProgressivo: number,
    motivo: string
  ): Promise<EsitoDichiarazione> {
    richiediAmministratore(ruolo)
    const testo = (motivo ?? '').trim()
    if (testo === '' || testo.length > 500) {
      throw new RichiestaTrasmissioneNonValidaError(
        'Indica il motivo della dichiarazione (al massimo 500 caratteri).'
      )
    }
    if (
      !Number.isInteger(anno) ||
      !Number.isInteger(daProgressivo) ||
      !Number.isInteger(aProgressivo) ||
      daProgressivo < 1 ||
      aProgressivo < daProgressivo
    ) {
      throw new RichiestaTrasmissioneNonValidaError('Intervallo di numeri non valido.')
    }
    if (aProgressivo - daProgressivo + 1 > MAX_INTERVALLO_DICHIARAZIONE) {
      throw new RichiestaTrasmissioneNonValidaError(
        `L'intervallo non puo' superare ${MAX_INTERVALLO_DICHIARAZIONE} numeri.`
      )
    }

    return this.nelTenant(tenantId, async tx => {
      await this.registroDellAzienda(tx, tenantId, registroId, true)
      const movimenti = await tx.wasteMovement.findMany({
        where: {
          tenantId,
          registroId,
          progressiveYear: anno,
          progressiveNumber: { gte: daProgressivo, lte: aProgressivo },
        },
        select: { id: true, type: true },
      })
      const righe = await tx.movimentoTrasmissioneRentri.findMany({
        where: { tenantId, movimentoId: { in: movimenti.map(m => m.id) } },
        select: { movimentoId: true, stato: true, esclusoIl: true },
      })
      const statoDi = new Map(righe.map(r => [r.movimentoId, r.stato]))
      // Un'esclusa dall'invio automatico (DA_TRASMETTERE con esclusione) e' proprio il caso
      // "gia' inviata da un altro programma": si puo' dichiarare. Il resto delle guardie non cambia.
      const escluse = new Set(righe.filter(r => r.esclusoIl !== null).map(r => r.movimentoId))
      const dichiarabile = (id: string): boolean => {
        const s = statoDi.get(id)
        return (
          s !== undefined &&
          (RIACCODABILI.includes(s) || (s === 'DA_TRASMETTERE' && escluse.has(id)))
        )
      }

      const nuovi = movimenti.filter(m => !statoDi.has(m.id))
      const daRiportare = movimenti.filter(m => dichiarabile(m.id))
      const saltatePerStato: Partial<Record<StatoTrasmissioneRentri, number>> = {}
      for (const m of movimenti) {
        const s = statoDi.get(m.id)
        if (s !== undefined && !dichiarabile(m.id)) {
          saltatePerStato[s] = (saltatePerStato[s] ?? 0) + 1
        }
      }

      const dati = {
        stato: 'GIA_SU_RENTRI' as const,
        origine: 'DICHIARATA' as const,
        bloccatoInvio: true,
        motivoBlocco: testo,
        accodatoDa: utenteId,
      }
      let dichiarate = 0
      if (nuovi.length > 0) {
        const r = await tx.movimentoTrasmissioneRentri.createMany({
          data: nuovi.map(m => ({
            tenantId,
            movimentoId: m.id,
            registroId,
            tipo: m.type,
            ...dati,
          })),
          skipDuplicates: true,
        })
        dichiarate += r.count
      }
      if (daRiportare.length > 0) {
        const dove = {
          tenantId,
          movimentoId: { in: daRiportare.map(m => m.id) },
          OR: [
            { stato: { in: RIACCODABILI } },
            { stato: 'DA_TRASMETTERE' as const, esclusoIl: { not: null } },
          ],
        }
        // Il CHECK ammette l'esclusione solo con `DA_TRASMETTERE`: passando a GIA_SU_RENTRI si azzera.
        const azzera = { esclusoIl: null, esclusoDa: null, motivoEsclusione: null }
        // I9: su una riga importata l'origine `IMPORTAZIONE` non cambia mai (trigger): si cambiano solo
        // stato, blocco e motivo. Due UPDATE separati; il secondo vede solo le righe non ancora dichiarate.
        const { origine: _origine, ...senzaOrigine } = dati
        const importate = await tx.movimentoTrasmissioneRentri.updateMany({
          where: { ...dove, origine: 'IMPORTAZIONE' },
          data: { ...senzaOrigine, ...azzera },
        })
        const altre = await tx.movimentoTrasmissioneRentri.updateMany({
          where: { ...dove, origine: { not: 'IMPORTAZIONE' } },
          data: { ...dati, ...azzera },
        })
        dichiarate += importate.count + altre.count
      }
      // Comprende le righe comparse nel frattempo (adozione automatica): non dichiarate.
      const saltate = movimenti.length - dichiarate

      await tx.activityLog.create({
        data: {
          tenantId,
          userId: utenteId,
          action: 'RENTRI_REGISTRO_DICHIARATI',
          description: `Annotazioni dichiarate gia' su RENTRI: ${dichiarate} (anno ${anno}, dal n. ${daProgressivo} al n. ${aProgressivo})`,
          metadata: {
            registroId,
            anno,
            daProgressivo,
            aProgressivo,
            dichiarate,
            saltate,
            movimentoIds: [...nuovi, ...daRiportare].slice(0, MAX_ID_IN_AUDIT).map(m => m.id),
          },
        },
      })
      return { dichiarate, saltate, saltatePerStato, movimentiNellIntervallo: movimenti.length }
    })
  }
}
