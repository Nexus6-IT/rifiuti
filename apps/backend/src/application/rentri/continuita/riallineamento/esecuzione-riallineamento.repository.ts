import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { TenantContext } from '../../../../core/context/tenant-context'
import {
  type RiallineamentoStato,
  type RiallineamentoTipo,
} from '../../../../domain/rentri/continuita/codici'
import { PrismaSistemaService } from '../../../../infrastructure/persistence/prisma-sistema.service'
import { PREFISSO_ESITO_INCERTO } from '../../copie-cartacee-rentri.port'
import { PrismaService } from '../../../../infrastructure/persistence/prisma.service'

/** Dopo questi errori la voce resta `IN_ERRORE` e passa all'utente («Riprova», §5.3). */
export const MAX_TENTATIVI_VOCE = 5

/**
 * Tipi di voce che il job guarda (`OPERAZIONE_SOSPESA` non la tocca mai). `NUMERO_DA_ANNULLARE` e' a gesto e non ha
 * esecutore: il job ne applica solo il controllo locale, che scarta la scansione salvata del FIR annullato (P3a).
 */
export const TIPI_GESTITI_DAL_JOB: readonly RiallineamentoTipo[] = [
  'FIR_DIGITALE_DA_VERIFICARE',
  'TRASMISSIONE_PERICOLOSO',
  'TRASMISSIONE_REGISTRO',
  'COPIA_CARTACEA',
  'NUMERO_DA_ANNULLARE',
]

/** Tipi con un esecutore automatico: si leggono a parte, cosi' le voci a gesto (tante) non li nascondono. */
const TIPI_AUTOMATICI: readonly RiallineamentoTipo[] = [
  'FIR_DIGITALE_DA_VERIFICARE',
  'TRASMISSIONE_REGISTRO',
]

/**
 * Tipi la cui voce `IN_ERRORE` passa ancora dal controllo locale (mai dall'esecutore): li chiude un gesto dell'utente
 * altrove (copia caricata a mano, FIR annullato), e senza rileggerli resterebbero in errore per sempre.
 */
const TIPI_IN_ERRORE_DA_RIVEDERE: readonly RiallineamentoTipo[] = ['COPIA_CARTACEA']

/** Una voce aperta come serve all'esecuzione. */
export interface VoceEsecuzione {
  id: string
  tenantId: string
  periodoId: string
  tipo: RiallineamentoTipo
  oggettoTipo: string
  oggettoId: string
  stato: RiallineamentoStato
  scadenza: Date | null
  tentativi: number
  bloccataFino: Date | null
  /** Data di trasporto del FIR (per l'ordine dei pericolosi), se la voce e' di un FIR. */
  riferimento: Date | null
}

/** Esito di una chiusura: `PERSA` = la voce non e' piu' nostra (chiusa da altri o lock scaduto e ripreso). */
export type EsitoScrittura = 'SCRITTA' | 'PERSA'

export interface ChiusuraVoce {
  stato: 'FATTA' | 'FATTA_ALTROVE' | 'NON_DOVUTA'
  /** Prova o motivo di sistema (max 500 caratteri), in `motivo_chiusura`. */
  motivo: string
}

export interface ErroreVoce {
  codice: string
  messaggio: string
  /** `true` = serve una persona: la voce va subito `IN_ERRORE` senza aspettare i 5 tentativi. */
  definitivo?: boolean
}

const tronca = (testo: string, max: number): string =>
  testo.length > max ? `${testo.slice(0, max - 1)}…` : testo

/** Una violazione dei trigger K3 (transizione non ammessa, voce terminale che non cambia): `23514`. */
function eViolazioneTransizione(errore: unknown): boolean {
  const e = errore as { code?: string; meta?: { code?: string }; message?: string } | null
  if (!e) return false
  return e.code === '23514' || e.meta?.code === '23514' || /23514/.test(e.message ?? '')
}

/**
 * Accesso ai dati dell'esecuzione del riallineamento (K8b). Separato dal repository di K8a (elenco, scadenze, azioni
 * dell'utente) perche' qui c'e' solo il ciclo di vita della voce: presa in carico con lock a scadenza, esito,
 * rilascio. Ogni scrittura e' una UPDATE condizionata dal possesso del lock (`bloccata_fino` = valore messo da chi ha
 * preso la voce): se la voce e' stata chiusa da altri (per esempio «non dovuta» su un lock scaduto) l'UPDATE non
 * tocca nulla e il chiamante lo sa (`PERSA`).
 */
@Injectable()
export class EsecuzioneRiallineamentoRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sistema: PrismaSistemaService
  ) {}

  /**
   * Aziende con almeno una voce da guardare (da fare o con il lock scaduto), ordine stabile per id. Con sole voci
   * `IN_ERRORE` un'azienda entra solo se c'e' qualcosa da chiudere (vedi {@link tenantConErroriRisolti}): le voci in
   * errore restano finche' l'utente non agisce e occuperebbero per sempre un posto nella rotazione.
   */
  async tenantConVociAperte(adesso: Date): Promise<string[]> {
    const [aperte, risolte] = await Promise.all([
      this.sistema.rentriRiallineamento.findMany({
        where: {
          tipo: { in: [...TIPI_GESTITI_DAL_JOB] },
          OR: [
            { stato: 'DA_FARE' },
            { stato: 'IN_CORSO', OR: [{ bloccataFino: null }, { bloccataFino: { lt: adesso } }] },
          ],
        },
        select: { tenantId: true },
        distinct: ['tenantId'],
        orderBy: { tenantId: 'asc' },
        take: 5000,
      }),
      this.tenantConErroriRisolti(),
    ])
    return [...new Set([...aperte.map(r => r.tenantId), ...risolte])].sort()
  }

  /**
   * Aziende con una voce {@link TIPI_IN_ERRORE_DA_RIVEDERE} in errore che il controllo locale puo' chiudere: FIR
   * annullato, scansione gia' caricata, o copia registrata per il FIR (anche senza FIR, dal numero vidimato). Le stesse
   * condizioni di `CONTROLLI_LOCALI.COPIA_CARTACEA`.
   */
  private async tenantConErroriRisolti(): Promise<string[]> {
    const righe = await this.sistema.$queryRaw<Array<{ tenant: string }>>`
      SELECT DISTINCT r."tenant_id"::text AS "tenant"
        FROM "rentri_riallineamenti" r
        JOIN "firs" f ON f."id" = r."oggetto_id" AND f."tenant_id" = r."tenant_id"
       WHERE r."stato"::text = 'IN_ERRORE'
         AND r."tipo"::text = ANY(${[...TIPI_IN_ERRORE_DA_RIVEDERE]}::text[])
         AND (f."status"::text = 'CANCELLED'
              OR EXISTS (
                SELECT 1 FROM "rentri_copie_cartacee_differite" d
                 WHERE d."tenant_id" = r."tenant_id" AND d."fir_id" = f."id" AND d."stato" = 'CARICATA')
              OR EXISTS (
                SELECT 1 FROM "fir_copie_cartacee_rentri" c
                 WHERE c."tenant_id" = r."tenant_id" AND c."verso" = 'CARICATA'
                   AND c."identificativo_ente" NOT LIKE ${`${PREFISSO_ESITO_INCERTO}%`}
                   AND (c."fir_id" = f."id"
                        OR (c."fir_id" IS NULL AND c."numero_fir" IN (
                              SELECT upper(regexp_replace(v."numero_fir", '[[:space:]/_-]', '', 'g'))
                                FROM "rentri_numeri_vidimati" v
                               WHERE v."tenant_id" = r."tenant_id" AND v."fir_id" = f."id"
                                 AND v."stato"::text = 'USATO')))))
       ORDER BY 1
       LIMIT 5000`
    return righe.map(r => r.tenant)
  }

  /**
   * Aziende con un periodo chiuso senza elenco completo o con un FIR annullato dopo la chiusura senza la sua voce
   * `NUMERO_DA_ANNULLARE` (contratto K8a): vanno ricostruiti a ogni giro.
   */
  async tenantConElenchiDaRigenerare(): Promise<string[]> {
    const righe = await this.sistema.$queryRaw<Array<{ tenant: string }>>`
      SELECT DISTINCT p."tenant_id"::text AS "tenant"
        FROM "rentri_continuita_periodi" p
       WHERE p."chiuso_il" IS NOT NULL
         AND (p."elenco_completo_il" IS NULL
              OR EXISTS (
                SELECT 1 FROM "firs" f
                 WHERE f."continuita_periodo_id" = p."id" AND f."tenant_id" = p."tenant_id"
                   AND f."status"::text = 'CANCELLED'
                   AND NOT EXISTS (
                     SELECT 1 FROM "rentri_riallineamenti" v
                      WHERE v."tenant_id" = f."tenant_id" AND v."periodo_id" = p."id"
                        AND v."tipo"::text = 'NUMERO_DA_ANNULLARE' AND v."oggetto_id" = f."id")))
       ORDER BY 1
       LIMIT 5000`
    return righe.map(r => r.tenant)
  }

  /** I periodi chiusi dell'azienda senza `elenco_completo_il` (la chiusura non e' riuscita a costruirlo). */
  async periodiChiusiSenzaElenco(tenantId: string): Promise<string[]> {
    return this.nelTenant(tenantId, async () => {
      const righe = await this.prisma.rentriContinuitaPeriodo.findMany({
        where: { tenantId, chiusoIl: { not: null }, elencoCompletoIl: null },
        select: { id: true },
        orderBy: { apertoIl: 'asc' },
      })
      return righe.map(r => r.id)
    })
  }

  /**
   * Le voci dell'azienda da guardare, dei tipi gestiti dal job: da fare, con il lock scaduto e le `IN_ERRORE` che un
   * gesto dell'utente puo' avere risolto (solo per il controllo locale: non si rieseguono).
   */
  async vociAperte(tenantId: string, adesso: Date): Promise<VoceEsecuzione[]> {
    return this.nelTenant(tenantId, async () => {
      const aperta = [
        { stato: 'DA_FARE' as const },
        {
          stato: 'IN_CORSO' as const,
          OR: [{ bloccataFino: null }, { bloccataFino: { lt: adesso } }],
        },
      ]
      // Automatiche e a gesto in due letture: oltre 500 voci a gesto non devono nascondere le automatiche (M6).
      const leggi = (where: Prisma.RentriRiallineamentoWhereInput) =>
        this.prisma.rentriRiallineamento.findMany({
          where: { tenantId, ...where },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 500,
        })
      const [automatiche, aGesto, inErrore] = await Promise.all([
        leggi({ tipo: { in: [...TIPI_AUTOMATICI] }, OR: aperta }),
        leggi({
          tipo: { in: TIPI_GESTITI_DAL_JOB.filter(t => !TIPI_AUTOMATICI.includes(t)) },
          OR: aperta,
        }),
        leggi({ tipo: { in: [...TIPI_IN_ERRORE_DA_RIVEDERE] }, stato: 'IN_ERRORE' }),
      ])
      const righe = [...automatiche, ...aGesto, ...inErrore]
      const idFir = righe.filter(r => r.oggettoTipo === 'FIR').map(r => r.oggettoId)
      const date = idFir.length
        ? await this.prisma.fIR.findMany({
            where: { tenantId, id: { in: idFir } },
            select: { id: true, transportDate: true },
          })
        : []
      const trasporto = new Map(date.map(f => [f.id, f.transportDate]))
      return righe.map(r => ({
        id: r.id,
        tenantId: r.tenantId,
        periodoId: r.periodoId,
        tipo: r.tipo as RiallineamentoTipo,
        oggettoTipo: r.oggettoTipo,
        oggettoId: r.oggettoId,
        stato: r.stato as RiallineamentoStato,
        scadenza: r.scadenza,
        tentativi: r.tentativi,
        bloccataFino: r.bloccataFino,
        riferimento: r.oggettoTipo === 'FIR' ? (trasporto.get(r.oggettoId) ?? null) : null,
      }))
    })
  }

  /**
   * Presa in carico atomica: `DA_FARE` o `IN_CORSO` con il lock scaduto diventano `IN_CORSO` con un nuovo lock.
   * `FOR UPDATE SKIP LOCKED`: due giri insieme non prendono la stessa voce. Ritorna il valore del lock (token di
   * possesso) o `null` se la voce non e' disponibile.
   */
  async prendiInCarico(
    tenantId: string,
    voceId: string,
    durataLockMs: number
  ): Promise<Date | null> {
    return this.nelTenant(tenantId, async () => {
      const lock = new Date(Date.now() + durataLockMs)
      const righe = await this.prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE "rentri_riallineamenti"
           SET "stato" = 'IN_CORSO', "bloccata_fino" = ${lock}, "updated_at" = now(),
               -- Riprendere un IN_CORSO scaduto (worker caduto) conta come un tentativo: il tetto vale anche qui (M5).
               "tentativi" = "tentativi" + CASE WHEN "stato"::text = 'IN_CORSO' THEN 1 ELSE 0 END
         WHERE "id" = (
           SELECT "id" FROM "rentri_riallineamenti"
            WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${voceId}::uuid
              AND ("stato"::text = 'DA_FARE'
                   OR ("stato"::text = 'IN_CORSO' AND ("bloccata_fino" IS NULL OR "bloccata_fino" < now())))
              FOR UPDATE SKIP LOCKED)
           AND "tenant_id" = ${tenantId}::uuid
        RETURNING "id"::text AS "id"`
      return righe.length === 1 ? lock : null
    })
  }

  /** Chiude la voce che abbiamo in carico (`FATTA`, `FATTA_ALTROVE`, `NON_DOVUTA`), chiusa da sistema. */
  async chiudi(
    tenantId: string,
    voceId: string,
    lock: Date,
    chiusura: ChiusuraVoce
  ): Promise<EsitoScrittura> {
    return this.nelTenant(tenantId, async () => {
      try {
        const righe = await this.prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "stato" = ${chiusura.stato}::rentri_riallineamento_stato,
                 "motivo_chiusura" = ${tronca(chiusura.motivo, 500)},
                 "bloccata_fino" = NULL, "ultimo_errore_codice" = NULL, "ultimo_errore" = NULL,
                 "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${voceId}::uuid
             AND "stato"::text = 'IN_CORSO' AND "bloccata_fino" = ${lock}
          RETURNING "id"::text AS "id"`
        return righe.length === 1 ? 'SCRITTA' : 'PERSA'
      } catch (errore) {
        // Contratto K8a: «non dovuta» puo' chiudere una voce con il lock scaduto; il nostro esito arriva tardi.
        if (eViolazioneTransizione(errore)) return 'PERSA'
        throw errore
      }
    })
  }

  /**
   * Un errore: `IN_CORSO -> IN_ERRORE` se definitivo o al quinto tentativo, altrimenti torna `DA_FARE` con un
   * tentativo in piu'. Ogni errore passa da `IN_CORSO` (`DA_FARE -> IN_ERRORE` e' vietata dal trigger K3).
   */
  async registraErrore(
    tenantId: string,
    voceId: string,
    lock: Date,
    errore: ErroreVoce
  ): Promise<{ esito: EsitoScrittura; stato: RiallineamentoStato | null }> {
    return this.nelTenant(tenantId, async () => {
      try {
        const righe = await this.prisma.$queryRaw<Array<{ stato: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "tentativi" = "tentativi" + 1,
                 "stato" = CASE WHEN ${errore.definitivo === true} OR "tentativi" + 1 >= ${MAX_TENTATIVI_VOCE}
                                THEN 'IN_ERRORE'::rentri_riallineamento_stato
                                ELSE 'DA_FARE'::rentri_riallineamento_stato END,
                 "bloccata_fino" = NULL,
                 "ultimo_errore_codice" = ${tronca(errore.codice, 100)},
                 "ultimo_errore" = ${tronca(errore.messaggio, 500)},
                 "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${voceId}::uuid
             AND "stato"::text = 'IN_CORSO' AND "bloccata_fino" = ${lock}
          RETURNING "stato"::text AS "stato"`
        return righe.length === 1
          ? { esito: 'SCRITTA' as const, stato: righe[0].stato as RiallineamentoStato }
          : { esito: 'PERSA' as const, stato: null }
      } catch (e) {
        if (eViolazioneTransizione(e)) return { esito: 'PERSA' as const, stato: null }
        throw e
      }
    })
  }

  /** Niente da fare adesso (in attesa di altro, nessun errore): torna `DA_FARE` senza contare un tentativo. */
  async rilascia(tenantId: string, voceId: string, lock: Date): Promise<EsitoScrittura> {
    return this.nelTenant(tenantId, async () => {
      try {
        const righe = await this.prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "stato" = 'DA_FARE', "bloccata_fino" = NULL, "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${voceId}::uuid
             AND "stato"::text = 'IN_CORSO' AND "bloccata_fino" = ${lock}
          RETURNING "id"::text AS "id"`
        return righe.length === 1 ? 'SCRITTA' : 'PERSA'
      } catch (e) {
        if (eViolazioneTransizione(e)) return 'PERSA'
        throw e
      }
    })
  }

  /**
   * Chiusura locale senza passare da `IN_CORSO` (nessuna chiamata all'ente): `DA_FARE` o `IN_ERRORE` diventano
   * terminali direttamente (transizioni ammesse dal trigger K3). Serve ai controlli locali (FIR annullato, copia
   * cartacea gia' registrata), che valgono anche per le voci a gesto.
   */
  async chiudiLocale(
    tenantId: string,
    voceId: string,
    chiusura: ChiusuraVoce
  ): Promise<EsitoScrittura> {
    return this.nelTenant(tenantId, async () => {
      try {
        const righe = await this.prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "rentri_riallineamenti"
             SET "stato" = ${chiusura.stato}::rentri_riallineamento_stato,
                 "motivo_chiusura" = ${tronca(chiusura.motivo, 500)},
                 "bloccata_fino" = NULL, "updated_at" = now()
           WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${voceId}::uuid
             AND "stato"::text IN ('DA_FARE', 'IN_ERRORE')
          RETURNING "id"::text AS "id"`
        return righe.length === 1 ? 'SCRITTA' : 'PERSA'
      } catch (e) {
        if (eViolazioneTransizione(e)) return 'PERSA'
        throw e
      }
    })
  }

  private nelTenant<R>(tenantId: string, fn: () => Promise<R>): Promise<R> {
    return TenantContext.run({ tenantId }, fn)
  }
}
