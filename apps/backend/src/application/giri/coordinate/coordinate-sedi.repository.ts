/**
 * Accesso ai dati delle coordinate delle sedi. Ogni metodo riceve il client (transazionale) del chiamante.
 * L'hash dell'indirizzo lo calcola SEMPRE il database (`indirizzo_sede_hash`): una sola definizione.
 * Le scritture non toccano `updated_at`: le coordinate non sono una modifica dell'anagrafica.
 */
import { Injectable } from '@nestjs/common'
import { Prisma, type OrigineCoordinate } from '@prisma/client'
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
  hash: string
}

const HASH_ATTUALE = Prisma.sql`indirizzo_sede_hash(s.via, s.civico, s.cap, s.comune, s.provincia)`
const PENDENTE = Prisma.sql`s.attiva AND s.coordinate_indirizzo_hash IS DISTINCT FROM ${HASH_ATTUALE}`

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

  /** Sedi attive con l'indirizzo mai calcolato o cambiato, di TUTTE le aziende (client di sistema). */
  elencaPendenti(
    sistema: Pick<Prisma.TransactionClient, '$queryRaw'>,
    limite: number
  ): Promise<{ id: string; tenantId: string }[]> {
    return sistema.$queryRaw`
      SELECT s.id::text AS id, s.tenant_id::text AS "tenantId"
      FROM sedi_ditte s
      WHERE ${PENDENTE}
      ORDER BY s.updated_at, s.id
      LIMIT ${limite}`
  }

  /** Stato attuale di una sede, `null` se nel frattempo non e' piu' da calcolare. */
  async leggiPendente(tx: Tx, tenantId: string, sedeId: string): Promise<SedePendente | null> {
    const [riga] = await tx.$queryRaw<SedePendente[]>`
      SELECT s.id::text AS id, s.via, s.civico, s.cap, s.comune, s.provincia,
             d.partita_iva AS "partitaIva", s.coordinate_origine::text AS origine,
             ${HASH_ATTUALE} AS hash
      FROM sedi_ditte s
      JOIN ditte d ON d.id = s.ditta_id AND d.tenant_id = s.tenant_id
      WHERE s.id = ${sedeId}::uuid AND s.tenant_id = ${tenantId}::uuid AND ${PENDENTE}`
    return riga ?? null
  }

  /** `undefined` = mai cercato; `null` = cercato e non trovato. */
  async leggiCache(tx: Tx, hash: string): Promise<Punto | null | undefined> {
    const riga = await tx.cacheGeocodifica.findUnique({ where: { indirizzoHash: hash } })
    if (!riga) return undefined
    return riga.latitudine !== null && riga.longitudine !== null
      ? { lat: riga.latitudine.toNumber(), lon: riga.longitudine.toNumber() }
      : null
  }

  async scriviCache(tx: Tx, hash: string, punto: Punto | null): Promise<void> {
    await tx.cacheGeocodifica.createMany({
      data: [
        { indirizzoHash: hash, latitudine: punto?.lat ?? null, longitudine: punto?.lon ?? null },
      ],
      skipDuplicates: true,
    })
  }

  async centroDelComune(tx: Tx, comune: string, provincia: string): Promise<Punto | null> {
    const nome = normalizzaComune(comune)
    const dellaProvincia = await tx.istatComune.findMany({
      where: { provinciaSigla: provincia.trim().toUpperCase() },
      select: { code: true, name: true },
    })
    const codici = dellaProvincia.filter(c => normalizzaComune(c.name) === nome).map(c => c.code)
    if (codici.length === 0) return null
    const centro = await tx.coordinateComune.findFirst({
      where: { codiceIstat: { in: codici } },
      orderBy: { codiceIstat: 'asc' },
    })
    return centro ? { lat: centro.latitudine.toNumber(), lon: centro.longitudine.toNumber() } : null
  }

  /**
   * Scrive il risultato solo se la sede e' ancora come letta: indirizzo uguale, stessa origine, ancora da
   * calcolare. Un punto messo a mano o un indirizzo cambiato durante la geocodifica vincono.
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

  /** Indirizzo cambiato sotto un punto MANUALE: il punto resta, la sede e' da confermare. */
  async segnaDaConfermare(tx: Tx, tenantId: string, letta: SedePendente): Promise<boolean> {
    const n = await tx.$executeRaw`
      UPDATE sedi_ditte s
      SET coordinate_da_confermare = true, coordinate_indirizzo_hash = ${letta.hash},
          coordinate_aggiornate_il = now()
      WHERE ${this.comeLetta(tenantId, letta)}`
    return n === 1
  }

  private comeLetta(tenantId: string, letta: SedePendente): Prisma.Sql {
    return Prisma.sql`s.id = ${letta.id}::uuid AND s.tenant_id = ${tenantId}::uuid AND ${PENDENTE}
      AND ${HASH_ATTUALE} = ${letta.hash}
      AND s.coordinate_origine IS NOT DISTINCT FROM ${letta.origine}::origine_coordinate`
  }

  // --- pagina delle coordinate ---------------------------------------------------------------

  /** Sedi attive delle ditte usate come produttore. */
  async elenca(tx: Tx, tenantId: string, filtro: FiltroCoordinate): Promise<SedeCoordinate[]> {
    const righe = await tx.sedeDitta.findMany({
      where: {
        tenantId,
        attiva: true,
        ditta: { produttori: { some: {} } },
        ...(filtro === 'da-sistemare' && {
          OR: [
            { coordinateOrigine: 'CENTRO_COMUNE' },
            { latitudine: null },
            { coordinateDaConfermare: true },
          ],
        }),
      },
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
          coordinate_indirizzo_hash = NULL, coordinate_da_confermare = false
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
