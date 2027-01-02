/**
 * Accesso ai dati delle coordinate delle sedi. Ogni metodo riceve il client (transazionale) del chiamante.
 * L'hash dell'indirizzo lo calcola SEMPRE il database (`indirizzo_sede_hash`): una sola definizione.
 * Le scritture non toccano `updated_at`: le coordinate non sono una modifica dell'anagrafica.
 */
import { Injectable } from '@nestjs/common'
import { Prisma, type OrigineCoordinate } from '@prisma/client'
import { DEPOSITO_IN_USO, trasportatoriDellAzienda } from '../zone/trasportatori-azienda'
import { normalizzaComune } from './comune-normalizzato'
import {
  personaFisica,
  type FiltroCoordinate,
  type Punto,
  type SedeCoordinate,
} from './coordinate.tipi'

type Tx = Prisma.TransactionClient

export interface SedePendente {
  id: string
  via: string
  civico: string
  cap: string
  comune: string
  provincia: string
  partitaIva: string | null
  origine: OrigineCoordinate | null
  aggiornateIl: Date | null
  hash: string
  /** Il punto (o la sua mancanza) riguarda l'indirizzo di adesso, non uno cambiato nel frattempo. */
  calcolata: boolean
}

/** Un indirizzo non trovato si richiede dopo questi giorni: OpenStreetMap intanto puo' averlo aggiunto. */
const GIORNI_NON_TROVATO = 90

const HASH_ATTUALE = Prisma.sql`indirizzo_sede_hash(s.via, s.civico, s.cap, s.comune, s.provincia)`

/**
 * Sedi da calcolare, attive o usate come deposito (come nella pagina delle coordinate): indirizzo mai
 * calcolato o cambiato; oppure, al massimo una volta l'ora, senza punto (i comuni possono arrivare dopo) o,
 * a geocodifica accesa, aziende ferme al centro del comune il cui indirizzo non risulta gia' «non trovato».
 * L'ora non si aspetta se `coordinate_aggiornate_il` e' NULL: il punto e' provvisorio e il servizio non e'
 * ancora stato interrogato (v. `scriviProvvisorio`). La P.IVA qui serve solo a non rimettere in coda le persone
 * fisiche: cio' che esce lo decide `indirizzoGeocodificabile`.
 */
const pendente = (geocodificaAttiva: boolean) => Prisma.sql`(s.attiva OR ${DEPOSITO_IN_USO}) AND (
  s.coordinate_indirizzo_hash IS DISTINCT FROM ${HASH_ATTUALE}
  OR ((s.coordinate_aggiornate_il IS NULL OR s.coordinate_aggiornate_il < now() - interval '1 hour') AND (
    s.coordinate_origine IS NULL
    OR (${geocodificaAttiva} AND s.coordinate_origine = 'CENTRO_COMUNE'
      AND dt.partita_iva ~ '^[0-9]{11}$'
      AND NOT EXISTS (
        SELECT 1 FROM cache_geocodifica c
        WHERE c.indirizzo_hash = ${HASH_ATTUALE} AND c.latitudine IS NULL
          AND c.created_at >= now() - make_interval(days => ${GIORNI_NON_TROVATO}::int))))))`

/** `alCentro` = ha gia' il centro del comune per l'indirizzo di adesso: manca solo l'affinamento. */
export interface SedeInCoda {
  id: string
  tenantId: string
  alCentro: boolean
}

const VISTA = {
  id: true,
  dittaId: true,
  denominazione: true,
  via: true,
  civico: true,
  cap: true,
  comune: true,
  provincia: true,
  latitudine: true,
  longitudine: true,
  coordinateOrigine: true,
  coordinateDaConfermare: true,
  ditta: { select: { ragioneSociale: true, partitaIva: true } },
} satisfies Prisma.SedeDittaSelect

type RigaVista = Prisma.SedeDittaGetPayload<{ select: typeof VISTA }>

@Injectable()
export class CoordinateSediRepository {
  // --- job ---------------------------------------------------------------------------------

  /**
   * Sedi da calcolare di TUTTE le aziende (client di sistema). Prima quelle mai calcolate, azzerate o
   * modificate dopo l'ultimo calcolo, poi quelle in attesa del servizio, poi i nuovi tentativi dal piu'
   * vecchio. Ogni sede elaborata fino in fondo, anche senza successo, prende il momento attuale: perde la
   * precedenza e va in fondo.
   */
  elencaPendenti(
    sistema: Pick<Prisma.TransactionClient, '$queryRaw'>,
    limite: number,
    geocodificaAttiva: boolean
  ): Promise<SedeInCoda[]> {
    return sistema.$queryRaw`
      SELECT s.id::text AS id, s.tenant_id::text AS "tenantId",
             (s.coordinate_origine IS NOT DISTINCT FROM 'CENTRO_COMUNE'
               AND s.coordinate_indirizzo_hash IS NOT DISTINCT FROM ${HASH_ATTUALE}) AS "alCentro"
      FROM sedi_ditte s
      JOIN ditte dt ON dt.id = s.ditta_id AND dt.tenant_id = s.tenant_id
      WHERE ${pendente(geocodificaAttiva)}
      ORDER BY (s.coordinate_indirizzo_hash IS DISTINCT FROM ${HASH_ATTUALE}
          AND (s.coordinate_aggiornate_il IS NULL
            OR s.updated_at AT TIME ZONE 'UTC' > s.coordinate_aggiornate_il)) DESC,
        s.coordinate_aggiornate_il NULLS FIRST, s.id
      LIMIT ${limite}`
  }

  /** Stato attuale di una sede, `null` se nel frattempo non e' piu' da calcolare. */
  async leggiPendente(
    tx: Tx,
    tenantId: string,
    sedeId: string,
    geocodificaAttiva: boolean
  ): Promise<SedePendente | null> {
    const [riga] = await tx.$queryRaw<SedePendente[]>`
      SELECT s.id::text AS id, s.via, s.civico, s.cap, s.comune, s.provincia,
             dt.partita_iva AS "partitaIva", s.coordinate_origine::text AS origine,
             s.coordinate_aggiornate_il AS "aggiornateIl",
             ${HASH_ATTUALE} AS hash,
             s.coordinate_indirizzo_hash IS NOT DISTINCT FROM ${HASH_ATTUALE} AS calcolata
      FROM sedi_ditte s
      JOIN ditte dt ON dt.id = s.ditta_id AND dt.tenant_id = s.tenant_id
      WHERE s.id = ${sedeId}::uuid AND s.tenant_id = ${tenantId}::uuid AND ${pendente(geocodificaAttiva)}`
    return riga ?? null
  }

  /** `undefined` = da cercare (mai cercato, o non trovato troppo tempo fa); `null` = non trovato. */
  async leggiCache(tx: Tx, hash: string): Promise<Punto | null | undefined> {
    const riga = await tx.cacheGeocodifica.findUnique({ where: { indirizzoHash: hash } })
    if (!riga) return undefined
    if (riga.latitudine !== null && riga.longitudine !== null) {
      return { lat: riga.latitudine.toNumber(), lon: riga.longitudine.toNumber() }
    }
    const scadenza = Date.now() - GIORNI_NON_TROVATO * 86_400_000
    return riga.createdAt.getTime() < scadenza ? undefined : null
  }

  async scriviCache(tx: Tx, hash: string, punto: Punto | null): Promise<void> {
    const valori = {
      latitudine: punto?.lat ?? null,
      longitudine: punto?.lon ?? null,
      createdAt: new Date(),
    }
    await tx.cacheGeocodifica.upsert({
      where: { indirizzoHash: hash },
      create: { indirizzoHash: hash, ...valori },
      update: valori,
    })
  }

  async centroDelComune(tx: Tx, comune: string, provincia: string): Promise<Punto | null> {
    const nome = normalizzaComune(comune)
    const dellaProvincia = await tx.istatComune.findMany({
      where: { provinciaSigla: provincia.trim().toUpperCase() },
      select: { code: true, name: true, sostituitoDa: true },
    })
    const omonimi = dellaProvincia.filter(c => normalizzaComune(c.name) === nome)
    // Con la riga attuale, quelle superate non contano: il loro centro puo' essere un altro.
    const attuali = omonimi.filter(c => !c.sostituitoDa)
    const codici = (attuali.length > 0 ? attuali : omonimi).map(c => c.code)
    if (codici.length === 0) return null
    const centro = await tx.coordinateComune.findFirst({
      where: { codiceIstat: { in: codici } },
      orderBy: { codiceIstat: 'asc' },
    })
    return centro ? { lat: centro.latitudine.toNumber(), lon: centro.longitudine.toNumber() } : null
  }

  /**
   * Scrive il risultato solo se la sede e' ancora come letta (v. `comeLetta`). Un punto messo a mano o un indirizzo cambiato durante la geocodifica vincono.
   */
  async scriviCalcolo(
    tx: Tx,
    tenantId: string,
    letta: SedePendente,
    punto: Punto | null,
    origine: OrigineCoordinate | null
  ): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET latitudine = ${punto?.lat ?? null}::numeric, longitudine = ${punto?.lon ?? null}::numeric,
          coordinate_origine = ${origine}::origine_coordinate,
          coordinate_indirizzo_hash = ${letta.hash}, coordinate_aggiornate_il = now(),
          coordinate_da_confermare = false
      WHERE ${this.comeLetta(tenantId, letta)}`
    return n === 1
  }

  /**
   * Centro del comune (o nessun punto) in attesa della geocodifica. Il momento resta NULL: la sede non
   * aspetta un'ora, e fra i nuovi tentativi passa per prima.
   */
  async scriviProvvisorio(
    tx: Tx,
    tenantId: string,
    letta: SedePendente,
    centro: Punto | null
  ): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET latitudine = ${centro?.lat ?? null}::numeric, longitudine = ${centro?.lon ?? null}::numeric,
          coordinate_origine = ${centro ? 'CENTRO_COMUNE' : null}::origine_coordinate,
          coordinate_indirizzo_hash = ${letta.hash}, coordinate_aggiornate_il = NULL,
          coordinate_da_confermare = false
      WHERE ${this.comeLetta(tenantId, letta)}`
    return n === 1
  }

  /** Indirizzo cambiato sotto un punto MANUALE: il punto resta, la sede e' da confermare. */
  async segnaDaConfermare(tx: Tx, tenantId: string, letta: SedePendente): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET coordinate_da_confermare = true, coordinate_indirizzo_hash = ${letta.hash},
          coordinate_aggiornate_il = now()
      WHERE ${this.comeLetta(tenantId, letta)}`
    return n === 1
  }

  /** Tentativo finito in errore: la sede resta da calcolare, ma passa in fondo alla coda. */
  async segnaTentativo(tx: Tx, tenantId: string, sedeId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE sedi_ditte s SET coordinate_aggiornate_il = now()
      WHERE s.id = ${sedeId}::uuid AND s.tenant_id = ${tenantId}::uuid`
  }

  /** Indirizzo, origine e momento dell'ultimo calcolo uguali a quelli letti: nessuno l'ha toccata. */
  private comeLetta(tenantId: string, letta: SedePendente): Prisma.Sql {
    return Prisma.sql`s.id = ${letta.id}::uuid AND s.tenant_id = ${tenantId}::uuid 
      AND ${HASH_ATTUALE} = ${letta.hash}
      AND s.coordinate_origine IS NOT DISTINCT FROM ${letta.origine}::origine_coordinate
      AND s.coordinate_aggiornate_il IS NOT DISTINCT FROM ${letta.aggiornateIl}::timestamptz`
  }

  // --- pagina delle coordinate ---------------------------------------------------------------

  /** Sedi attive delle ditte usate come produttore, e i depositi in uso dei trasportatori dell'azienda. */
  async elenca(tx: Tx, tenantId: string, filtro: FiltroCoordinate): Promise<SedeCoordinate[]> {
    const depositi = (await trasportatoriDellAzienda(tx, tenantId)).map(t => t.depositoSedeId)
    const usate: Prisma.SedeDittaWhereInput = {
      OR: [{ attiva: true, ditta: { produttori: { some: {} } } }, { id: { in: depositi } }],
    }
    const daSistemare: Prisma.SedeDittaWhereInput = {
      OR: [
        { coordinateOrigine: 'CENTRO_COMUNE' },
        { latitudine: null },
        { coordinateDaConfermare: true },
      ],
    }
    const righe = await tx.sedeDitta.findMany({
      where: { tenantId, AND: filtro === 'da-sistemare' ? [usate, daSistemare] : [usate] },
      orderBy: [{ ditta: { ragioneSociale: 'asc' } }, { comune: 'asc' }, { id: 'asc' }],
      select: VISTA,
    })
    return righe.map(vista)
  }

  async leggi(tx: Tx, tenantId: string, sedeId: string): Promise<SedeCoordinate | null> {
    const riga = await tx.sedeDitta.findFirst({ where: { id: sedeId, tenantId }, select: VISTA })
    return riga ? vista(riga) : null
  }

  async impostaManuale(tx: Tx, tenantId: string, sedeId: string, punto: Punto): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET latitudine = ${punto.lat}::numeric, longitudine = ${punto.lon}::numeric,
          coordinate_origine = 'MANUALE', coordinate_indirizzo_hash = ${HASH_ATTUALE},
          coordinate_aggiornate_il = now(), coordinate_da_confermare = false
      WHERE s.id = ${sedeId}::uuid AND s.tenant_id = ${tenantId}::uuid`
    return n === 1
  }

  async azzera(tx: Tx, tenantId: string, sedeId: string): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET latitudine = NULL, longitudine = NULL, coordinate_origine = NULL,
          coordinate_indirizzo_hash = NULL, coordinate_aggiornate_il = NULL,
          coordinate_da_confermare = false
      WHERE s.id = ${sedeId}::uuid AND s.tenant_id = ${tenantId}::uuid`
    return n === 1
  }
}

function vista(s: RigaVista): SedeCoordinate {
  return {
    sedeId: s.id,
    dittaId: s.dittaId,
    ragioneSociale: s.ditta.ragioneSociale,
    denominazione: s.denominazione,
    indirizzo: `${s.via} ${s.civico}, ${s.cap}`,
    comune: s.comune,
    provincia: s.provincia,
    latitudine: s.latitudine?.toNumber() ?? null,
    longitudine: s.longitudine?.toNumber() ?? null,
    origine: s.coordinateOrigine,
    daConfermare: s.coordinateDaConfermare,
    personaFisica: personaFisica(s.ditta.partitaIva),
  }
}
