/**
 * FIR Prisma Repository - Infrastructure Layer
 * Implementazione concreta del repository FIR con Prisma ORM
 */

import { ABBONAMENTO_OPERATIVO_DEL_GRUPPO } from '../../application/billing/contratto-gruppo.service'
import { Injectable, Logger } from '@nestjs/common'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import {
  FIRStatus as PrismaFIRStatus,
  RENTRISyncStatus as PrismaRENTRISyncStatus,
  RentriOrigineLegame as PrismaRentriOrigineLegame,
  RentriStatoFormulario as PrismaRentriStatoFormulario,
} from '@prisma/client'
import {
  FIR,
  FIRStato,
  FirmaDigitale,
  FirmeDigitali,
  RentriOrigineLegame,
  StatoFormulario,
  ProvenienzaRifiuto,
  TipoTratta,
} from '../../domain/fir/aggregates/fir.aggregate'
import {
  IFIRRepository,
  FIRSearchFilters,
  OpzioniElencoFir,
  OpzioniSalvataggioFir,
  OpzioniEmissioneConNumerazione,
} from '../../domain/fir/repositories/fir-repository.interface'
import {
  IFIRModificaBozzaRepository,
  AuditModificaBozza,
} from '../../domain/fir/repositories/fir-modifica-bozza.port'
import { UnitaMisura } from '../../domain/fir/value-objects/quantita'
import { RENTRISyncStatus } from '../../domain/fir/rentri-sync-status.vo'
import {
  FirAnnullatoNelFrattempoError,
  FirModificatoNelFrattempoError,
  FirNonTrovatoError,
  FirNonModificabileError,
  FormularioGiaAgganciatoError,
  FirGiaGeneratoDalRitiroError,
  RitiroNonProgrammatoError,
  RitiroNonTrovatoError,
  FirmaSenzaUtenteError,
  FirNonPiuInBozzaError,
} from '../../core/domain/errors'
import { formattaNumeroFir } from '../../domain/fir/numero-fir'
import {
  STATI_FIR_EMESSI,
  STATI_FIR_IN_BOZZA,
  STATO_FIR_ANNULLATO,
  STATO_RENTRI_ANNULLATO,
} from '../../domain/fir/stati-fir'
import type {
  AnagraficaCandidata,
  IFirCollegaParteRepository,
  LetturaCandidati,
  LetturaCollegamentoParte,
  RuoloParteFir,
} from '../../application/fir/use-cases/collega-parte-registro.use-case'
import { PrismaService } from './prisma.service'
import { consumaProssimoDisponibileCon } from './rentri-scorta.repository'
import { scortaRentriVuota } from '../../domain/rentri/scorta-rentri-vuota'
import { ContinuitaCambiataError } from '../../application/rentri/continuita/continuita-errori'
import {
  ClienteScortaLettura,
  leggiNumeriEnteDeiFir,
} from '../../application/rentri/scorta/numero-vidimato-per-emissione'
import { PrismaSistemaService } from './prisma-sistema.service'
import { escludiPiattaforma } from '../../core/context/azienda-piattaforma'

@Injectable()
export class FIRPrismaRepository
  implements IFIRRepository, IFIRModificaBozzaRepository, IFirCollegaParteRepository
{
  private static readonly logger = new Logger(FIRPrismaRepository.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly sistema: PrismaSistemaService
  ) {}

  // Ruoli usati dalle firme del CICLO DI VITA (questo repository), in italiano
  // e volutamente distinti dai ruoli inglesi ('PRODUCER'/'CARRIER'/'RECEIVER')
  // usati dal sottosistema crittografico (SignatureFIRRepository / QES): le due
  // famiglie di firme condividono la tabella `fir_signatures` ma NON devono
  // collidere sullo stesso (firId, role), altrimenti il controllo di idempotenza
  // dell'altro repository salterebbe la firma qualificata reale.
  private static readonly RUOLO_PRODUTTORE = 'PRODUTTORE'
  private static readonly RUOLO_TRASPORTATORE = 'TRASPORTATORE'
  private static readonly RUOLO_DESTINATARIO = 'DESTINATARIO'

  // Metodo dichiarato per le firme "applicative" del ciclo di vita: NON è una
  // firma digitale qualificata a norma (nessun valore legale probatorio) — è
  // solo un'attestazione firmatario+certificato inserita a mano dall'operatore.
  // Valore volutamente diverso da 'ECDSA-SHA256'/'RSA-SHA256' (quelli sono
  // riservati alle firme crittografiche reali del sottosistema QES).
  private static readonly LIFECYCLE_SIGNATURE_METHOD = 'APPLICATIVA-NON-QUALIFICATA'

  // Carica sempre i trasportatori aggiuntivi (tratte intermodali) ordinati, così
  // che lo snapshot del FIR sia completo ovunque venga ricostruito l'aggregate.
  // Include anche `signatures`: senza questa relazione le firme del ciclo di
  // vita (_firme) tornerebbero sempre vuote al reload, anche se scritte
  // correttamente da `save` (era esattamente il difetto — vedi persistSignatures).
  // Cast ad any: la relazione è disponibile dopo `prisma generate` sullo schema
  // aggiornato (modello FIRTransporter/FIRSignature).
  private static readonly FIR_INCLUDE: any = {
    transportersAggiuntivi: { orderBy: { ordine: 'asc' } },
    signatures: { orderBy: { signedAt: 'asc' } },
    // Continuita' RENTRI (K10): solo l'istante di apertura del periodo in cui il FIR e' nato.
    continuitaPeriodo: { select: { apertoIl: true } },
  }

  // Mappatura stato dominio (italiano) <-> enum Prisma `FIRStatus` (inglese).
  // Il dominio resta in italiano; la persistenza usa l'enum del DB. Senza questa
  // mappatura Prisma rifiuta il valore (es. "BOZZA" non e' un FIRStatus valido).
  private static readonly STATO_TO_DB: Record<FIRStato, PrismaFIRStatus> = {
    [FIRStato.BOZZA]: PrismaFIRStatus.DRAFT,
    [FIRStato.EMESSO]: PrismaFIRStatus.AWAITING_CARRIER,
    [FIRStato.IN_TRANSITO]: PrismaFIRStatus.AWAITING_RECEIVER,
    [FIRStato.CONSEGNATO]: PrismaFIRStatus.COMPLETED,
    [FIRStato.ANNULLATO]: PrismaFIRStatus.CANCELLED,
  }

  private static readonly DB_TO_STATO: Record<string, FIRStato> = {
    [PrismaFIRStatus.DRAFT]: FIRStato.BOZZA,
    [PrismaFIRStatus.AWAITING_PRODUCER]: FIRStato.BOZZA,
    [PrismaFIRStatus.AWAITING_CARRIER]: FIRStato.EMESSO,
    [PrismaFIRStatus.AWAITING_RECEIVER]: FIRStato.IN_TRANSITO,
    [PrismaFIRStatus.COMPLETED]: FIRStato.CONSEGNATO,
    [PrismaFIRStatus.SYNCED_TO_RENTRI]: FIRStato.CONSEGNATO,
    [PrismaFIRStatus.CANCELLED]: FIRStato.ANNULLATO,
  }

  private statoToDb(stato: FIRStato): PrismaFIRStatus {
    return FIRPrismaRepository.STATO_TO_DB[stato] ?? PrismaFIRStatus.DRAFT
  }

  private statoFromDb(status: string): FIRStato {
    return FIRPrismaRepository.DB_TO_STATO[status] ?? FIRStato.BOZZA
  }

  async findById(id: string): Promise<FIR | null> {
    // Usa il client RLS-aware: con TenantContext attivo l'estensione inietta il
    // `tenantId` reale (findFirst), evitando di restituire FIR di altri tenant
    // tramite un id noto. Senza contesto (job di sistema) è un no-op = by-id.
    const record = await this.prisma.db.fIR.findFirst({
      where: { id },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })

    if (!record) return null

    await this.aggiungiNumeriVidimati(this.prisma.db as unknown as ClienteScortaLettura, [record])
    return this.toDomain(record)
  }

  /**
   * Numero vidimato consumato (K10, sola lettura): una query per elenco, mai una per FIR. Il dato sta in
   * `_numeroVidimatoConsumato` del record, che `toDomain` passa all'aggregate. Non tocca le letture di
   * sistema (rotta pubblica, job): non serve a loro.
   */
  private async aggiungiNumeriVidimati(
    cliente: ClienteScortaLettura,
    records: Array<{ id: string; tenantId: string; _numeroVidimatoConsumato?: string | null }>
  ): Promise<void> {
    if (records.length === 0) return
    const perAzienda = new Map<string, string[]>()
    for (const r of records)
      perAzienda.set(r.tenantId, [...(perAzienda.get(r.tenantId) ?? []), r.id])
    for (const [tenantId, ids] of perAzienda) {
      const numeri = await leggiNumeriEnteDeiFir(cliente, tenantId, ids)
      for (const r of records) {
        if (r.tenantId === tenantId)
          r._numeroVidimatoConsumato = numeri.get(r.id)?.numeroFir ?? null
      }
    }
  }

  async findByIdPublic(id: string): Promise<FIR | null> {
    // Sistema: rotta pubblica senza contesto, l'azienda del FIR si conosce solo dopo la lettura
    // (l'id del FIR e' la capability: si restituisce solo cio' che l'endpoint gia' espone).
    const record = await this.sistema.fIR.findUnique({
      where: { id },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })

    if (!record) return null

    return this.toDomain(record)
  }

  async findByNumeroProgressivo(numeroProgressivo: string): Promise<FIR | null> {
    // firNumber è unico solo con tenantId: la ricerca per solo numero resta
    // best-effort finché l'aggregate FIR non porta un tenantId reale (vedi nota
    // in fondo al file).
    const record = await this.prisma.fIR.findFirst({
      where: { firNumber: numeroProgressivo },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })

    if (!record) return null

    return this.toDomain(record)
  }

  async findByTenant(
    tenantId: string,
    filters?: FIRSearchFilters,
    opzioni?: OpzioniElencoFir
  ): Promise<FIR[]> {
    const where: any = {
      tenantId: tenantId,
    }

    if (filters?.stato) {
      where.status = this.statoToDb(filters.stato as FIRStato)
    }

    if (filters?.cerCode) {
      where.cerCode = filters.cerCode
    }

    if (filters?.numero) {
      const cerca = { contains: filters.numero, mode: 'insensitive' }
      where.OR = [{ firNumber: cerca }, { rentriNumeroFir: cerca }]
    }

    if (filters?.dataFrom || filters?.dataTo) {
      where.createdAt = {}
      if (filters.dataFrom) where.createdAt.gte = filters.dataFrom
      if (filters.dataTo) where.createdAt.lte = filters.dataTo
    }

    const records = await this.prisma.fIR.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })

    await this.aggiungiNumeriVidimati(this.prisma as unknown as ClienteScortaLettura, records)
    return this.ricostruisciElenco(records, opzioni)
  }

  async findByIds(ids: string[], tenantId: string, opzioni?: OpzioniElencoFir): Promise<FIR[]> {
    if (ids.length === 0) return []

    const records = await this.prisma.fIR.findMany({
      where: { id: { in: ids }, tenantId },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })

    await this.aggiungiNumeriVidimati(this.prisma as unknown as ClienteScortaLettura, records)
    return this.ricostruisciElenco(records, opzioni)
  }

  /**
   * Ricostruisce un elenco di FIR. Di default una riga non ricostruibile fa fallire l'elenco (come
   * prima). Con `opzioni.onNonLeggibile` la riga viene saltata, segnalata a Bugsink (tag firId e
   * tenantId) e notificata al chiamante, che la mostra all'utente.
   */
  private ricostruisciElenco(records: any[], opzioni?: OpzioniElencoFir): FIR[] {
    if (!opzioni?.onNonLeggibile) {
      return records.map((r: any) => this.toDomain(r))
    }
    const risultato: FIR[] = []
    for (const r of records) {
      try {
        risultato.push(this.toDomain(r))
      } catch (error) {
        FIRPrismaRepository.logger.error(
          `FIR ${String(r?.id)} non ricostruibile, saltato dall'elenco: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
        segnalaErroreJob('fir-non-ricostruibile', error, {
          firId: String(r?.id),
          tenantId: String(r?.tenantId),
        })
        opzioni.onNonLeggibile(String(r?.id))
      }
    }
    return risultato
  }

  /**
   * Prenota la trasmissione RENTRI di un FIR con un solo UPDATE condizionato: la
   * condizione sta nel WHERE, quindi due processi concorrenti non possono vincere
   * entrambi (il secondo UPDATE rilegge la riga dopo il commit del primo e non la
   * trova più prenotabile). Prenotabile: non legato, non annullato (né in locale né
   * all'ente) e in PENDING/FAILED, oppure in SYNCING ma fermo da prima di
   * `sogliaStallo` (o senza data di avvio). Restituisce true se ha vinto.
   */
  async prenotaTrasmissioneRentri(
    firId: string,
    tenantId: string,
    ora: Date,
    sogliaStallo: Date,
    // Solo per i test di concorrenza: permette di tenere la prenotazione dentro una
    // transaction aperta. In produzione si usa il client del repository.
    client: Prisma.TransactionClient = this.prisma
  ): Promise<boolean> {
    if (!(ora.getTime() > sogliaStallo.getTime())) {
      // Con la soglia nel futuro rispetto a "ora" ogni SYNCING risulterebbe scaduto,
      // compresa una prenotazione appena fatta da un altro processo.
      throw new Error('prenotaTrasmissioneRentri: ora deve essere successiva a sogliaStallo')
    }
    const righe = await client.$executeRaw`
      UPDATE firs
      SET rentri_sync_status = 'SYNCING'::rentri_sync_status,
          rentri_sync_avviato_at = ${ora}
      WHERE id = ${firId}::uuid
        AND tenant_id = ${tenantId}::uuid
        AND rentri_numero_fir IS NULL
        AND status <> 'CANCELLED'::fir_status
        AND rentri_stato_formulario::text IS DISTINCT FROM ${STATO_RENTRI_ANNULLATO}
        AND (
          rentri_sync_status IN ('PENDING'::rentri_sync_status, 'FAILED'::rentri_sync_status)
          OR (
            rentri_sync_status = 'SYNCING'::rentri_sync_status
            AND (rentri_sync_avviato_at IS NULL OR rentri_sync_avviato_at < ${sogliaStallo})
          )
        )`
    return righe > 0
  }

  /**
   * Scrive subito la transazione accettata dall'ente (fuori dal ciclo di save
   * dell'aggregate): se il processo muore prima di leggerne l'esito, il recupero la
   * trova. Solo su un FIR ancora in SYNCING, cioè prenotato da chi sta scrivendo.
   */
  async registraTransazioneInAttesa(
    firId: string,
    tenantId: string,
    transazioneId: string,
    avviatoAt: Date
  ): Promise<boolean> {
    // `avviatoAt` è il testimone del tentativo: se nel frattempo la prenotazione è
    // passata a un altro processo (soglia scaduta e riprenotata), la scrittura non
    // deve sovrascrivere la sua transazione e chi chiama lo viene a sapere.
    const righe = await this.prisma.$executeRaw`
      UPDATE firs
      SET rentri_transazione_in_attesa = ${transazioneId},
          rentri_transazione_id = ${transazioneId}
      WHERE id = ${firId}::uuid
        AND tenant_id = ${tenantId}::uuid
        AND rentri_sync_status = 'SYNCING'::rentri_sync_status
        AND rentri_sync_avviato_at = ${avviatoAt}`
    return righe > 0
  }

  /**
   * FIR da riprendere, su tutti i tenant: serve al job di sistema di recupero, per
   * questo non filtra per tenant. Sono:
   * - SYNCING oltre la soglia di stallo (o senza data di avvio);
   * - PENDING emessi, mai avviati (`rentri_sync_avviato_at` nullo), non legati, non
   *   annullati, di aziende in AUTOMATICA o IBRIDA e fermi da oltre la soglia: un FIR
   *   riaperto a PENDING mentre Redis era giu' resterebbe senza job per sempre, ma solo se
   *   aggiornati dopo `pendingAggiornatiDopo` (tetto di eta').
   * I SYNCING vengono per primi: un PENDING che fallisce sempre prima della prenotazione
   *   non deve affamare il recupero degli stalli. Fra i PENDING vengono prima quelli
   *   aggiornati piu' di recente (es. riaperti dal caricamento del certificato), poi i vecchi.
   *   Le aziende in MANUALE non si toccano: li' la trasmissione parte solo a mano.
   * `tenantAmmessi` (aziende col modulo `rentri`, scelte dal job) filtra DENTRO la query, prima del
   *   LIMIT, in entrambi i rami: i FIR di aziende senza modulo non occupano il lotto (niente
   *   starvation). Elenco vuoto = nessun FIR.
   */
  async elencaTrasmissioniRentriSospese(
    sogliaStallo: Date,
    limite: number,
    pendingAggiornatiDopo: Date,
    tenantAmmessi: readonly string[]
  ): Promise<Array<{ firId: string; tenantId: string; stato: 'SYNCING' | 'PENDING' }>> {
    // Sistema: elenco delle aziende con trasmissione automatica (nessuna azienda nota in partenza).
    // La lettura di `tenants` passa da escludiPiattaforma; il join non si scrive in SQL grezzo.
    const aziende = await this.sistema.tenant.findMany({
      where: escludiPiattaforma({
        rentriModalitaLegame: { in: ['AUTOMATICA', 'IBRIDA'] },
        // Come gli altri job RENTRI: solo aziende con abbonamento attivo o in prova, secondo il
        // contratto della radice del gruppo (non la colonna propria della figlia)
        OR: ABBONAMENTO_OPERATIVO_DEL_GRUPPO,
      }),
      select: { id: true },
    })
    const idAziende = aziende.map(a => a.id)

    // Sistema: elenco dei FIR di tutte le aziende per il job di recupero
    const righe = await this.sistema.$queryRaw<
      Array<{ fir_id: string; tenant_id: string; stato: 'SYNCING' | 'PENDING' }>
    >`
      SELECT id::text AS fir_id, tenant_id::text AS tenant_id, rentri_sync_status::text AS stato
      FROM firs
      WHERE tenant_id::text = ANY(${[...tenantAmmessi]}::text[])
        AND NOT bloccato_invio
        -- K6b: un FIR emesso in continuita' e' cartaceo per sempre, mai riaccodato ne' nel LIMIT del lotto.
        AND continuita_periodo_id IS NULL
        -- FIR in viaggio P7: il figlio di un trasbordo parziale lo trasmette solo l'operazione del trasbordo
        -- («Riprova»), in sequenza con la dichiarazione sull'origine: il recupero automatico lo salta.
        AND rentri_trasbordo_origine_fir_id IS NULL
        AND ((
          rentri_sync_status = 'SYNCING'::rentri_sync_status
          AND (rentri_sync_avviato_at IS NULL OR rentri_sync_avviato_at < ${sogliaStallo})
        )
        OR (
          rentri_sync_status = 'PENDING'::rentri_sync_status
          AND rentri_sync_avviato_at IS NULL
          AND (updated_at AT TIME ZONE 'UTC') < ${sogliaStallo}
          AND (updated_at AT TIME ZONE 'UTC') > ${pendingAggiornatiDopo}
          AND rentri_numero_fir IS NULL
          AND status = ANY(${[...STATI_FIR_EMESSI]}::text[]::fir_status[])
          AND rentri_stato_formulario::text IS DISTINCT FROM ${STATO_RENTRI_ANNULLATO}
          AND tenant_id::text = ANY(${idAziende}::text[])
        ))
      ORDER BY (rentri_sync_status = 'SYNCING'::rentri_sync_status) DESC,
        CASE WHEN rentri_sync_status = 'SYNCING'::rentri_sync_status
          THEN rentri_sync_avviato_at END NULLS FIRST,
        CASE WHEN rentri_sync_status = 'PENDING'::rentri_sync_status
          THEN updated_at END DESC,
        id
      LIMIT ${limite}`
    return righe.map(r => ({ firId: r.fir_id, tenantId: r.tenant_id, stato: r.stato }))
  }

  async findByRentriNumeroFir(tenantId: string, numeroFir: string): Promise<FIR | null> {
    const record = await this.prisma.fIR.findFirst({
      where: { tenantId, rentriNumeroFir: numeroFir },
      include: FIRPrismaRepository.FIR_INCLUDE,
    })
    return record ? this.toDomain(record) : null
  }

  /**
   * Stato del FIR e firme si scrivono nella stessa transaction: o entrambi o
   * nessuno. Prima l'upsert e le firme erano due scritture separate, e una
   * firma rifiutata dal database lasciava il FIR già avanzato di stato (con il
   * numero assegnato) ma senza firma.
   */
  async save(fir: FIR, opzioni?: OpzioniSalvataggioFir): Promise<void> {
    const nuovaVersione = await this.prisma.$transaction(tx => this.salvaCon(tx, fir, opzioni))
    // L'aggregate si allinea solo a commit avvenuto: una transaction annullata non deve lasciarlo avanti.
    fir.registraVersioneSalvata(nuovaVersione)
  }

  /**
   * Upsert del FIR e firme sullo stesso client (transazionale): usato da `save`
   * e dai chiamanti che devono aggiungere altre scritture alla stessa transaction.
   */
  private async salvaCon(
    client: Prisma.TransactionClient,
    fir: FIR,
    opzioni?: OpzioniSalvataggioFir & { continuitaPeriodoId?: string }
  ): Promise<number> {
    // Il controllo sulle firme precede ogni scrittura: un FIR con una firma
    // senza utente non deve nemmeno arrivare all'upsert.
    this.verificaFirmeScrivibili(fir)

    const data = this.toPersistence(fir)
    // Le relazioni obbligatorie (tenant, producerUser) vanno fornite a Prisma in
    // forma `connect`, non come FK scalari: l'upsert con write annidati usa
    // l'input "checked" che richiede la relazione (altrimenti: "Argument
    // `tenant` is missing"). Si estraggono quindi gli scalari e si collega.
    // `ritiroId` e' una FK composta (ritiro_id, tenant_id): si collega con `ritiro.connect` solo
    // in creazione, mai in update (immutabile, trigger).
    const { tenantId, producerUserId, ritiroId, ...scalars } = data
    const riga = await this.conservaAnnullamentoEnte(client, fir.id, tenantId, scalars)
    // Lock ottimistico: la riga e' bloccata dalla SELECT, quindi il confronto precede ogni scrittura.
    if (riga && opzioni?.verificaVersione && riga.versione !== fir.versione) {
      throw new FirModificatoNelFrattempoError(fir.id)
    }
    // Un FIR gia letto (versione >= 1) la cui riga e sparita non si ricrea con l'upsert.
    if (!riga && opzioni?.verificaVersione && fir.versione >= 1) {
      throw new FirNonTrovatoError()
    }
    const nuovaVersione = riga ? riga.versione + 1 : 1
    scalars.versione = nuovaVersione

    // I trasportatori aggiuntivi (tratte intermodali) sono uno snapshot fissato
    // alla creazione del FIR: si scrivono solo nel ramo `create` dell'upsert, mai
    // negli update (transizioni di stato) per non duplicarli.
    const transportersCreate = this.transportersToCreate(fir)
    const createData: any = {
      ...scalars,
      tenant: { connect: { id: tenantId } },
      producerUser: { connect: { id: producerUserId } },
      ...(ritiroId ? { ritiro: { connect: { id_tenantId: { id: ritiroId, tenantId } } } } : {}),
      // FIR in viaggio P7: il legame con l'origine nasce con il figlio (stessa transaction), mai in update.
      ...(fir.trasbordoOrigine
        ? {
            trasbordoOrigine: {
              connect: { id_tenantId: { id: fir.trasbordoOrigine.origineFirId, tenantId } },
            },
            rentriTrasbordoOrigineNumero: fir.trasbordoOrigine.origineNumero,
            rentriTrasbordoCausale: fir.trasbordoOrigine.causale,
          }
        : {}),
    }
    if (transportersCreate.length > 0) {
      createData.transportersAggiuntivi = { create: transportersCreate }
    }

    // Le transizioni di stato aggiornano solo i campi scalari: tenant e
    // produttore-utente non cambiano dopo la creazione.
    // `transport_date` e' nel documento firmato: dopo la creazione non si riscrive mai, altrimenti
    // ogni transizione invalida le firme gia' apposte.
    const { transportDate: _soloCreazione, ...scalarsAggiornamento } = scalars
    try {
      await client.fIR.upsert({
        where: { id: fir.id },
        create: createData,
        // Continuita' RENTRI (K6): il periodo si scrive solo con la transizione di stato dell'emissione
        // (trigger `firs_continuita_periodo`: da bozza a emesso nello stesso UPDATE, poi immutabile).
        update: opzioni?.continuitaPeriodoId
          ? { ...scalarsAggiornamento, continuitaPeriodoId: opzioni.continuitaPeriodoId }
          : scalarsAggiornamento,
      })
    } catch (error) {
      // Le traduzioni del ritiro di origine valgono solo in creazione: su un UPDATE (emissione
      // compresa) un 23505 sul numero del FIR non e' «FIR gia generato dal ritiro».
      throw this.translateUniqueConstraintError(error, fir, !riga)
    }

    await this.persistSignatures(client, fir, tenantId)
    return nuovaVersione
  }

  /**
   * Un FIR annullato all'ente resta annullato. L'upsert scrive tutti gli scalari con
   * i valori che l'aggregate aveva quando è stato caricato: un salvataggio con dati
   * vecchi (sync RENTRI in background, presa in carico, ...) che si sovrappone a chi
   * scrive 'Annullato' lo riporterebbe indietro, e il FIR tornerebbe collegabile al
   * registro. Il valore salvato si legge nella stessa transaction, con la riga
   * bloccata fino al commit.
   *
   * Lo stesso vale per l'annullamento locale (stato CANCELLED): una copia caricata
   * prima dell'annullamento non può riportare il FIR in uno stato attivo, e il
   * salvataggio si rifiuta con `FirAnnullatoNelFrattempoError`. La SELECT si esegue
   * sempre, anche quando l'aggregate porta già 'Annullato' dell'ente, perché il
   * controllo su CANCELLED non dipende dallo stato RENTRI.
   *
   * Il blocco è `FOR NO KEY UPDATE`, non `FOR UPDATE`: protegge la riga da un altro
   * salvataggio allo stesso modo, ma non entra in conflitto con il `FOR KEY SHARE` che
   * l'insert di un movimento del registro prende sul FIR collegato (`fir_id`,
   * `fir_id_ricopia`), quindi un salvataggio del FIR e una registrazione non si aspettano.
   * La riga si cerca anche per tenant, come ogni altra query del repository.
   *
   * Stessa logica per la prenotazione della trasmissione RENTRI (stato SYNCING,
   * `rentri_sync_avviato_at`, transazione in attesa e contabilità dei tentativi): un
   * aggregate caricato prima della prenotazione e salvato mentre un altro processo sta
   * trasmettendo riscriverebbe PENDING/FAILED e azzererebbe la transazione da
   * riprendere, e il tentativo successivo creerebbe un doppione presso l'ente. Se sul
   * database `rentri_sync_avviato_at` è valorizzato e l'aggregate non lo ha, o ne ha
   * uno più vecchio, queste colonne restano quelle del database; se l'aggregate ha lo
   * stesso avvio (o uno più recente) è lui il proprietario del tentativo e scrive il
   * suo stato. Le altre colonne si scrivono sempre dall'aggregate.
   */
  private async conservaAnnullamentoEnte(
    client: Prisma.TransactionClient,
    firId: string,
    tenantId: string,
    scalars: Record<string, unknown> & { rentriStatoFormulario?: unknown; status?: unknown }
  ): Promise<{ versione: number } | undefined> {
    const righe = await client.$queryRaw<
      Array<{
        stato: string | null
        status: string | null
        sync_status: string
        attempts: number
        ultimo_errore: string | null
        codice_errore: string | null
        prossimo_retry: Date | null
        synced_at: Date | null
        avviato_at: Date | null
        in_attesa: string | null
        transazione_id: string | null
        versione: number
      }>
    >`
      SELECT rentri_stato_formulario AS stato, status::text AS status,
             rentri_sync_status::text AS sync_status,
             rentri_sync_attempts AS attempts,
             rentri_last_sync_error AS ultimo_errore,
             rentri_last_sync_error_code AS codice_errore,
             rentri_next_retry_at AS prossimo_retry,
             rentri_synced_at AS synced_at,
             rentri_sync_avviato_at AS avviato_at,
             rentri_transazione_in_attesa AS in_attesa,
             rentri_transazione_id AS transazione_id,
             versione AS versione
      FROM firs WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
      FOR NO KEY UPDATE`
    const riga = righe?.[0]
    if (
      riga?.status === PrismaFIRStatus.CANCELLED &&
      scalars.status !== PrismaFIRStatus.CANCELLED
    ) {
      throw new FirAnnullatoNelFrattempoError(firId)
    }
    if (riga?.stato === STATO_RENTRI_ANNULLATO) {
      scalars.rentriStatoFormulario = STATO_RENTRI_ANNULLATO
    }
    // Prenotazione RENTRI viva: la tiene chi l'ha fatta, non un salvataggio stantio.
    const avviatoAggregate = scalars.rentriSyncAvviatoAt as Date | null | undefined
    if (
      riga?.avviato_at &&
      (!avviatoAggregate || avviatoAggregate.getTime() < riga.avviato_at.getTime())
    ) {
      scalars.rentriSyncStatus = riga.sync_status
      scalars.rentriSyncAttempts = riga.attempts
      scalars.rentriLastSyncError = riga.ultimo_errore
      scalars.rentriLastSyncErrorCode = riga.codice_errore
      scalars.rentriNextRetryAt = riga.prossimo_retry
      scalars.rentriSyncedAt = riga.synced_at
      scalars.rentriSyncAvviatoAt = riga.avviato_at
      scalars.rentriTransazioneInAttesa = riga.in_attesa
      scalars.rentriTransazioneId = riga.transazione_id
    }
    return riga ? { versione: Number(riga.versione) } : undefined
  }

  /**
   * Traduce la violazione Postgres del vincolo di unicità
   * (tenant_id, rentri_numero_fir) — P2002, v. Task 3 R2 — in un errore di
   * dominio leggibile. Senza questa traduzione l'eccezione Prisma grezza
   * risalirebbe fino al controller, che non saprebbe distinguerla da
   * qualunque altro errore di scrittura. Qualunque altro errore Prisma (non
   * il nostro vincolo) viene rilanciato invariato: questo repository non
   * deve mascherare problemi diversi da quello che sa spiegare.
   */
  private translateUniqueConstraintError(error: unknown, fir: FIR, inCreazione: boolean): unknown {
    const isUniqueViolationOnRentriNumeroFir =
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002' &&
      (error.meta?.target as string[] | string | undefined)
        ?.toString()
        .includes('rentri_numero_fir')

    if (isUniqueViolationOnRentriNumeroFir && fir.rentriNumeroFir) {
      return new FormularioGiaAgganciatoError(fir.rentriNumeroFir)
    }

    if (!inCreazione) return error

    // 4.7: ritiro di origine. Il 23505 sull'indice parziale e' la corsa fra due generazioni.
    const messaggio = error instanceof Error ? error.message : ''
    const prismaNoto = error instanceof Prisma.PrismaClientKnownRequestError
    const target = prismaNoto ? String(error.meta?.target ?? '') : ''
    if (
      messaggio.includes('firs_ritiro_attivo_key') ||
      // Prisma non riporta il nome di un indice parziale ("(not available)"): in creazione l'unico
      // 23505 possibile, a parte il numero RENTRI gia' tradotto sopra, e' `firs_ritiro_attivo_key`.
      (prismaNoto &&
        error.code === 'P2002' &&
        !!fir.ritiroId &&
        !target.includes('rentri_numero_fir'))
    ) {
      return new FirGiaGeneratoDalRitiroError()
    }
    // Trigger `firs_ritiro_controlli` (SQLSTATE WR001): il ritiro non e' piu' PROGRAMMATO.
    if (messaggio.includes('WR001') || messaggio.includes('RITIRO_NON_PROGRAMMATO')) {
      return new RitiroNonProgrammatoError()
    }
    // FK composta (ritiro_id, tenant_id): ritiro inesistente o di un altro tenant.
    if (
      fir.ritiroId &&
      ((prismaNoto && (error.code === 'P2003' || error.code === 'P2025')) ||
        messaggio.includes('firs_ritiro_fkey'))
    ) {
      return new RitiroNonTrovatoError()
    }

    return error
  }

  private firmeCandidate(fir: FIR): Array<{ role: string; firma?: FirmaDigitale }> {
    return [
      { role: FIRPrismaRepository.RUOLO_PRODUTTORE, firma: fir.firme.produttore },
      { role: FIRPrismaRepository.RUOLO_TRASPORTATORE, firma: fir.firme.trasportatore },
      { role: FIRPrismaRepository.RUOLO_DESTINATARIO, firma: fir.firme.destinatario },
    ]
  }

  /**
   * Senza userId non si può valorizzare la FK obbligatoria
   * fir_signatures.user_id. Non dovrebbe accadere nel flusso reale (i tre
   * use-case lifecycle valorizzano sempre userId dal comando): se accade il
   * salvataggio fallisce con un errore esplicito, invece di scartare la firma
   * in silenzio e salvare lo stato senza di essa.
   */
  private verificaFirmeScrivibili(fir: FIR): void {
    for (const { role, firma } of this.firmeCandidate(fir)) {
      if (firma && !firma.userId) throw new FirmaSenzaUtenteError(role, fir.id)
    }
  }

  /**
   * Persiste le firme del ciclo di vita presenti sull'aggregate in
   * `fir_signatures`. Senza questo passaggio le firme applicate da
   * `emetti`/`presaInCarico`/`confermaConsegna` restano solo in memoria e
   * spariscono al primo reload (il difetto che questo repository doveva
   * risolvere).
   *
   * Idempotente: se per quel (firId, role) esiste già una riga non la
   * ricrea/sovrascrive — una firma, una volta apposta, è un fatto storico
   * immutabile.
   *
   * NON sono firme digitali QUALIFICATE a norma (nessun contratto QTSP): ma
   * dal Task 4 (pipeline P3) i campi `signatureValue`/`certificateHash`/
   * `documentHash`/`publicKey` sono valorizzati con l'esito REALE del
   * sottosistema crittografico (DigitalSignatureService, invocato dagli
   * use-case emetti/presaInCarico/confermaConsegna PRIMA della transizione,
   * fail-closed) — non più segnaposto SHA-256 su dati arbitrari. Il fallback
   * sotto (hash calcolato qui) resta solo per retrocompatibilità con
   * FirmaDigitale costruite a mano (es. fixture di test) che non passano dal
   * provider di firma.
   */
  private async persistSignatures(
    client: Prisma.TransactionClient,
    fir: FIR,
    tenantId: string
  ): Promise<void> {
    for (const { role, firma } of this.firmeCandidate(fir)) {
      if (!firma) continue
      // Già escluso da verificaFirmeScrivibili: serve a restringere il tipo.
      if (!firma.userId) throw new FirmaSenzaUtenteError(role, fir.id)

      const existing = await client.fIRSignature.findFirst({ where: { firId: fir.id, role } })
      if (existing) continue

      // Firma crittografica reale (Task 4): gli use-case lifecycle valorizzano
      // sempre questi campi prima di arrivare qui. Il ramo di fallback serve
      // solo a fixture/test che costruiscono FirmaDigitale senza provider.
      const signatureValue = firma.certificato
      const documentHash =
        firma.documentHash ??
        createHash('sha256')
          .update(`${fir.id}|${role}|${firma.timestamp.toISOString()}`)
          .digest('hex')
      const certificateHash =
        firma.certificateHash ?? createHash('sha256').update(signatureValue).digest('hex')
      // Il metodo dichiarato riflette ora l'algoritmo crittografico reale
      // (es. 'ECDSA-SHA256') quando disponibile; la qualificazione legale
      // (sandbox vs QES) resta tracciata separatamente e NON in questo campo.
      const signatureMethod =
        firma.signatureMethod ?? FIRPrismaRepository.LIFECYCLE_SIGNATURE_METHOD

      await client.fIRSignature.create({
        data: {
          firId: fir.id,
          // Stesso tenant del FIR: la chiave esterna composta lo esige.
          tenantId,
          userId: firma.userId,
          role,
          signedAt: firma.timestamp,
          signatureMethod,
          signatureValue,
          certificateHash,
          documentHash,
          signerName: firma.firmatario,
          publicKey: firma.publicKey,
          timestampToken: firma.timestampToken,
        },
      })
    }
  }

  /**
   * Mappa i trasportatori aggiuntivi dell'aggregate in righe `FIRTransporter`.
   * Niente `tenantId`: e' un create annidato nell'upsert del FIR, e Prisma lo
   * ricava dal padre attraverso la relazione composta (passarlo e' un errore).
   */
  private transportersToCreate(fir: FIR): any[] {
    return (fir.trasportatoriAggiuntivi ?? []).map(t => ({
      ordine: t.ordine,
      tipoTratta: t.tipoTratta as any,
      trasportatoreId: t.trasportatoreId || undefined,
      denominazione: t.denominazione,
      partitaIva: t.partitaIva || undefined,
      codiceFiscale: t.codiceFiscale || undefined,
      numeroIscrizioneAlbo: t.numeroIscrizioneAlbo || undefined,
      mezzo: t.mezzo || undefined,
      dataPresaInCarico: t.dataPresaInCarico || undefined,
    }))
  }

  async delete(id: string): Promise<void> {
    // Soft delete by updating status to CANCELLED
    await this.prisma.fIR.update({
      where: { id },
      data: {
        status: PrismaFIRStatus.CANCELLED,
        cancelledAt: new Date(),
        versione: { increment: 1 },
      },
    })
  }

  async existsNumeroProgressivo(numeroProgressivo: string): Promise<boolean> {
    const count = await this.prisma.fIR.count({
      where: { firNumber: numeroProgressivo },
    })
    return count > 0
  }

  /**
   * Emissione con assegnazione del riferimento interno (`FIR-AAAA-NNNNNN`) in una
   * sola transaction. Il lock per tenant e anno di emissione serializza le
   * emissioni concorrenti, che altrimenti leggerebbero lo stesso massimo e
   * assegnerebbero lo stesso numero; il `FOR UPDATE` sulla riga del FIR impedisce
   * di emettere due volte la stessa bozza da due richieste parallele.
   *
   * L'anno si legge dal riferimento, non da `createdAt`: una bozza creata a
   * dicembre ed emessa a gennaio conta nell'anno di emissione. Il massimo è
   * numerico (le stringhe ordinerebbero `FIR-2027-1000000` prima di
   * `FIR-2027-999999`) e ignora i riferimenti fuori formato.
   *
   * È la transaction di emissione in cui il piano
   * `2026-09-12-collegamento-scorta-emissione.md` aggiungerà il consumo del
   * numero vidimato.
   */
  async emettiConNumerazione(
    fir: FIR,
    anno: number,
    applicaEmissione: (numeroProgressivo: string) => void,
    opzioni?: OpzioniEmissioneConNumerazione
  ): Promise<string> {
    // Stesso tenant che salvaCon scrive (toPersistence): fallback a produttoreId per i FIR legacy.
    const tenantId = fir.tenantId || fir.produttoreId
    let nuovaVersione = 0
    const numeroEmesso = await this.prisma.$transaction(
      async tx => {
        const chiave = `fir-numero|${tenantId}|${anno}`
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chiave}))`

        const righe = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT status::text AS status FROM firs
          WHERE id = ${fir.id}::uuid AND tenant_id = ${tenantId}::uuid
          FOR UPDATE`
        // Annullato PRIMA della richiesta: e' una corsa persa per annullamento, non un FIR emesso.
        if (righe[0]?.status === STATO_FIR_ANNULLATO)
          throw new FirAnnullatoNelFrattempoError(fir.id)
        // Fail-closed sullo stato grezzo: uno stato che non è esplicitamente una bozza
        // (anche uno sconosciuto, che statoFromDb ricondurrebbe a BOZZA) non si emette.
        const statiBozza: readonly string[] = STATI_FIR_IN_BOZZA
        if (righe.length === 0 || !statiBozza.includes(righe[0].status)) {
          throw new FirNonPiuInBozzaError(fir.id)
        }

        // Al più 9 cifre: entrano sempre in un integer. Un riferimento più lungo (dati
        // importati) è fuori formato, come quelli non numerici, e non blocca l'emissione.
        const [{ max_num }] = await tx.$queryRaw<Array<{ max_num: number | null }>>`
          SELECT MAX(CAST(substring(fir_number FROM '^FIR-[0-9]{4}-([0-9]{1,9})$') AS integer)) AS max_num
          FROM firs
          WHERE tenant_id = ${tenantId}::uuid AND fir_number LIKE ${'FIR-' + anno + '-%'}`
        const numero = formattaNumeroFir(anno, (max_num ?? 0) + 1)

        // Continuita' RENTRI (K6): il periodo deciso fuori dalla transaction deve essere ANCORA aperto, e FOR SHARE
        // fa aspettare la chiusura (UPDATE, FOR NO KEY UPDATE) fino al commit di questa emissione: il FIR o nasce
        // in continuita' o, se la chiusura ha vinto, l'emissione si ripete come digitale senza periodo. Prima del
        // consumo e di `applicaEmissione`: un tentativo respinto non muta nulla.
        if (opzioni?.numeroVidimato?.continuitaPeriodoId) {
          const aperto = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id::text AS id FROM rentri_continuita_periodi
            WHERE id = ${opzioni.numeroVidimato.continuitaPeriodoId}::uuid
              AND tenant_id = ${tenantId}::uuid AND chiuso_il IS NULL
            FOR SHARE`
          if (aperto.length === 0) throw new ContinuitaCambiataError()
        }

        // Numero dell'ente (scorta vidimata): consumato nella stessa transaction, DOPO i controlli
        // di stato (una corsa persa non consuma nulla) e PRIMA di applicare l'emissione. Se la
        // scorta e' vuota o l'emissione fallisce, il rollback lascia il numero DISPONIBILE.
        if (opzioni?.numeroVidimato) {
          const consumato = await consumaProssimoDisponibileCon(tx, tenantId, {
            numIscrSito: opzioni.numeroVidimato.numIscrSito,
            codiceBlocco: opzioni.numeroVidimato.codiceBlocco,
            firId: fir.id,
          })
          if (!consumato && opzioni.numeroVidimato.obbligatorio !== false) {
            throw scortaRentriVuota()
          }
        }

        // Un'eccezione del dominio qui annulla l'intera transaction.
        applicaEmissione(numero)
        // Il FOR UPDATE sopra tiene la riga: la versione letta dall'aggregate deve essere ancora quella.
        nuovaVersione = await this.salvaCon(tx, fir, {
          verificaVersione: true,
          continuitaPeriodoId: opzioni?.numeroVidimato?.continuitaPeriodoId,
        })
        return numero
      },
      // Lock, verifica, massimo, upsert e firme: più round trip del default di 5 s.
      { timeout: 15000 }
    )
    fir.registraVersioneSalvata(nuovaVersione)
    return numeroEmesso
  }

  /**
   * Salva una bozza modificata (piano D1/D8/D11) in una sola transaction. Il `FOR NO KEY UPDATE`
   * serializza la modifica con l'emissione, la firma QES e ogni altro `salvaCon`: sotto lock si
   * ricontrollano legame RENTRI, stato, firme e versione, perche' lo stato letto dal caso d'uso
   * puo' essere gia' vecchio. Il lock non entra in conflitto con il `FOR KEY SHARE` dei movimenti.
   */
  async salvaModificaBozza(
    fir: FIR,
    versioneAttesa: number,
    audit: AuditModificaBozza
  ): Promise<void> {
    // Senza tenant non si puo' bloccare ne' scrivere nulla: niente ripiego sul produttore.
    const tenantId = fir.tenantId
    if (!tenantId) throw new FirNonTrovatoError()
    const nuovaVersione = await this.prisma.$transaction(
      async tx => {
        const righe = await tx.$queryRaw<
          Array<{
            status: string
            versione: number
            rentri_numero_fir: string | null
            firmato: boolean
          }>
        >`
          SELECT f.status::text AS status, f.versione, f.rentri_numero_fir,
                 EXISTS(SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id) AS firmato
          FROM firs f
          WHERE f.id = ${fir.id}::uuid AND f.tenant_id = ${tenantId}::uuid
          FOR NO KEY UPDATE OF f`
        const riga = righe?.[0]
        if (!riga) throw new FirNonTrovatoError()

        // Un solo ordine dei motivi, identico a quello dell'aggregate (D1).
        if (riga.rentri_numero_fir) throw new FirNonModificabileError('LEGATO_RENTRI')
        const statiBozza: readonly string[] = STATI_FIR_IN_BOZZA
        if (!statiBozza.includes(riga.status)) throw new FirNonModificabileError('NON_BOZZA')
        if (riga.firmato) throw new FirNonModificabileError('FIRMATO')
        if (riga.status === PrismaFIRStatus.AWAITING_PRODUCER) {
          throw new FirNonModificabileError('IN_ATTESA_FIRMA_PRODUTTORE')
        }
        if (riga.versione !== versioneAttesa) throw new FirModificatoNelFrattempoError(fir.id)

        // Rilegge la riga sotto lo stesso lock (un round trip in piu', accettato): riusa il
        // confronto di versione e l'incremento di `salvaCon` senza duplicarli.
        const versioneSalvata = await this.salvaCon(tx, fir, { verificaVersione: true })

        // `toPersistence` scrive i facoltativi con `|| undefined`, che nell'update di Prisma
        // significa "non toccare": uno svuotamento non arriverebbe mai al database (C1). Il
        // contenuto della bozza si riscrive quindi esplicitamente, con `null` dove e' vuoto.
        await tx.fIR.update({ where: { id: fir.id }, data: this.contenutoBozzaToPersistence(fir) })

        if (fir.tratteModificate) {
          // La chiave esterna composta (fir_id, tenant_id) esige il tenant su ogni riga.
          await tx.fIRTransporter.deleteMany({ where: { firId: fir.id, tenantId } })
          const tratte = this.transportersToCreate(fir).map(t => ({
            ...t,
            firId: fir.id,
            tenantId,
          }))
          if (tratte.length > 0) {
            await tx.fIRTransporter.createMany({ data: tratte })
          }
        }

        await tx.activityLog.create({
          data: {
            tenantId,
            firId: fir.id,
            userId: audit.userId,
            action: 'FIR_BOZZA_MODIFICATA',
            description: 'Bozza del FIR modificata',
            metadata: {
              versionePrecedente: versioneAttesa,
              versioneNuova: versioneSalvata,
              campiModificati: audit.campiModificati,
              partiRisnapshottate: audit.partiRisnapshottate,
            },
          },
        })
        return versioneSalvata
      },
      // Lock, SELECT, upsert, update, tratte e audit: piu' round trip del default di 5 s.
      { timeout: 15000 }
    )
    fir.registraVersioneSalvata(nuovaVersione)
  }

  /**
   * Colonne e tabella di ogni ruolo per il collegamento alla anagrafica (G9). Identificatori fissi,
   * mai costruiti da input: entrano nelle query con `Prisma.raw`. `sede`: colonna della sede
   * indicata nel FIR (il trasportatore non ne ha).
   */
  private static readonly PARTE_FIR: Record<
    RuoloParteFir,
    { tabella: string; riferimento: string; piva: string; cf: string; sede: string | null }
  > = {
    PRODUTTORE: {
      tabella: 'produttori',
      riferimento: 'producer_id',
      piva: 'producer_partita_iva',
      cf: 'producer_codice_fiscale',
      sede: 'producer_sede_id',
    },
    TRASPORTATORE: {
      tabella: 'trasportatori',
      riferimento: 'carrier_id',
      piva: 'carrier_partita_iva',
      cf: 'carrier_codice_fiscale',
      sede: null,
    },
    DESTINATARIO: {
      tabella: 'destinatari',
      riferimento: 'receiver_id',
      piva: 'receiver_partita_iva',
      cf: 'receiver_codice_fiscale',
      sede: 'receiver_sede_id',
    },
  }

  /** SELECT comune: stato del FIR, snapshot della parte, ditta della sua sede. Il lock lo aggiunge il chiamante. */
  private selezionaParteFir(
    ruolo: RuoloParteFir,
    firId: string,
    tenantId: string,
    conLock: boolean
  ): Prisma.Sql {
    const c = FIRPrismaRepository.PARTE_FIR[ruolo]
    const sedeDitta = c.sede
      ? Prisma.sql`(SELECT sd.ditta_id::text FROM sedi_ditte sd
                     WHERE sd.id = f.${Prisma.raw(c.sede)} AND sd.tenant_id = f.tenant_id)`
      : Prisma.sql`NULL::text`
    return Prisma.sql`
      SELECT f.status::text AS status, f.versione, f.rentri_stato_formulario::text AS rentri_stato,
             f.${Prisma.raw(c.riferimento)}::text AS riferimento,
             f.${Prisma.raw(c.piva)} AS piva, f.${Prisma.raw(c.cf)} AS cf,
             ${sedeDitta} AS sede_ditta_id,
             (f.status = 'DRAFT' AND f.rentri_numero_fir IS NULL
              AND NOT EXISTS (SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id)) AS bozza_modificabile
      FROM firs f
      WHERE f.id = ${firId}::uuid AND f.tenant_id = ${tenantId}::uuid
      ${conLock ? Prisma.sql`FOR NO KEY UPDATE OF f` : Prisma.empty}`
  }

  /**
   * Righe del ruolo la cui ditta ha la stessa partita IVA o lo stesso codice fiscale dello snapshot
   * della parte (G9). Il caso d'uso scarta poi quelle con un identificativo in conflitto. Sola lettura.
   */
  async leggiCandidati(
    tenantId: string,
    firId: string,
    ruolo: RuoloParteFir
  ): Promise<LetturaCandidati> {
    return await this.prisma.$transaction(tx => this.leggiCandidatiInTx(tx, tenantId, firId, ruolo))
  }

  /**
   * `ignoraRiferimento`: cerca le candidate anche se la parte ha gia' un riferimento (lo script le
   * calcola per un riferimento sporco che sta per azzerare).
   */
  async leggiCandidatiInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    firId: string,
    ruolo: RuoloParteFir,
    opzioni: { ignoraRiferimento?: boolean } = {}
  ): Promise<LetturaCandidati> {
    const righe = await tx.$queryRaw<
      Array<{
        status: string
        rentri_stato: string | null
        riferimento: string | null
        piva: string
        cf: string | null
        sede_ditta_id: string | null
        bozza_modificabile: boolean
      }>
    >(this.selezionaParteFir(ruolo, firId, tenantId, false))
    const fir = righe?.[0]
    if (!fir) throw new FirNonTrovatoError()

    const piva = (fir.piva ?? '').trim()
    const cf = (fir.cf ?? '').trim()
    const cerca = (opzioni.ignoraRiferimento || !fir.riferimento) && (piva !== '' || cf !== '')
    return {
      statoDb: fir.status,
      rentriStatoFormulario: fir.rentri_stato,
      bozzaModificabile: fir.bozza_modificabile,
      riferimentoAttuale: fir.riferimento,
      snapshot: { partitaIva: piva, codiceFiscale: cf === '' ? null : cf },
      sedeDittaId: fir.sede_ditta_id,
      potenziali: cerca ? await this.anagraficheCon(tx, tenantId, ruolo, piva, cf) : [],
    }
  }

  private async anagraficheCon(
    tx: Prisma.TransactionClient,
    tenantId: string,
    ruolo: RuoloParteFir,
    piva: string,
    cf: string
  ): Promise<AnagraficaCandidata[]> {
    const c = FIRPrismaRepository.PARTE_FIR[ruolo]
    const righe = await tx.$queryRaw<
      Array<{
        id: string
        ditta_id: string
        ragione_sociale: string
        partita_iva: string | null
        codice_fiscale: string | null
      }>
    >(Prisma.sql`
      SELECT r.id::text AS id, dit.id::text AS ditta_id, dit.ragione_sociale, dit.partita_iva, dit.codice_fiscale
      FROM ${Prisma.raw(c.tabella)} r
      JOIN ditte dit ON dit.id = r.ditta_id AND dit.tenant_id = r.tenant_id
      WHERE r.tenant_id = ${tenantId}::uuid
        AND ((${piva} <> '' AND upper(dit.partita_iva) = upper(${piva}))
          OR (${cf} <> '' AND upper(dit.codice_fiscale) = upper(${cf})))
      ORDER BY dit.ragione_sociale, r.id`)
    return righe.map(r => ({
      id: r.id,
      dittaId: r.ditta_id,
      ragioneSociale: r.ragione_sociale,
      partitaIva: r.partita_iva,
      codiceFiscale: r.codice_fiscale,
    }))
  }

  /**
   * Imposta SOLO il riferimento al registro di una parte (G9), in una transaction: `FOR NO KEY UPDATE`
   * serializza con modifica, emissione, firma e altri collegamenti; sotto lock `verifica` ricontrolla
   * stato, riferimento, identificativi e sede (cio' che il caso d'uso ha letto puo' essere gia' vecchio).
   * Lo snapshot del FIR non si tocca. La versione sale di uno, cosi' chi ha letto prima e salva dopo
   * con il controllo di versione riceve 409 invece di riscrivere il riferimento vecchio. Audit
   * `FIR_PARTE_COLLEGATA_ANAGRAFICA` nella stessa transaction, senza identificativi fiscali.
   */
  async collegaParte(
    input: {
      tenantId: string
      firId: string
      ruolo: RuoloParteFir
      registroId: string
      userId: string | null
    },
    verifica: (lettura: LetturaCollegamentoParte) => void
  ): Promise<{ versione: number }> {
    return await this.prisma.$transaction(tx => this.collegaParteInTx(tx, input, verifica), {
      timeout: 15000,
    })
  }

  /** Come `collegaParte`, dentro una transaction aperta dal chiamante (che ne decide commit e rollback). */
  async collegaParteInTx(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string
      firId: string
      ruolo: RuoloParteFir
      registroId: string
      userId: string | null
    },
    verifica: (lettura: LetturaCollegamentoParte) => void
  ): Promise<{ versione: number }> {
    const { tenantId, firId, ruolo, registroId, userId } = input
    const c = FIRPrismaRepository.PARTE_FIR[ruolo]
    const righe = await tx.$queryRaw<
      Array<{
        status: string
        versione: number
        rentri_stato: string | null
        riferimento: string | null
        piva: string
        cf: string | null
        sede_ditta_id: string | null
        bozza_modificabile: boolean
      }>
    >(this.selezionaParteFir(ruolo, firId, tenantId, true))
    const fir = righe?.[0]
    if (!fir) throw new FirNonTrovatoError()

    const anagrafiche = await tx.$queryRaw<
      Array<{
        id: string
        ditta_id: string
        ragione_sociale: string
        partita_iva: string | null
        codice_fiscale: string | null
      }>
    >(Prisma.sql`
      SELECT r.id::text AS id, dit.id::text AS ditta_id, dit.ragione_sociale, dit.partita_iva, dit.codice_fiscale
      FROM ${Prisma.raw(c.tabella)} r
      JOIN ditte dit ON dit.id = r.ditta_id AND dit.tenant_id = r.tenant_id
      WHERE r.id = ${registroId}::uuid AND r.tenant_id = ${tenantId}::uuid`)
    const a = anagrafiche?.[0] ?? null

    const cf = (fir.cf ?? '').trim()
    verifica({
      statoDb: fir.status,
      rentriStatoFormulario: fir.rentri_stato,
      bozzaModificabile: fir.bozza_modificabile,
      riferimentoAttuale: fir.riferimento,
      snapshot: { partitaIva: (fir.piva ?? '').trim(), codiceFiscale: cf === '' ? null : cf },
      sedeDittaId: fir.sede_ditta_id,
      anagrafica: a && {
        id: a.id,
        dittaId: a.ditta_id,
        ragioneSociale: a.ragione_sociale,
        partitaIva: a.partita_iva,
        codiceFiscale: a.codice_fiscale,
      },
    })

    const aggiornata = await tx.$queryRaw<Array<{ versione: number }>>(Prisma.sql`
      UPDATE firs
         SET ${Prisma.raw(c.riferimento)} = ${registroId}::uuid,
             versione = versione + 1,
             updated_at = now()
       WHERE id = ${firId}::uuid AND tenant_id = ${tenantId}::uuid
      RETURNING versione`)
    const versioneNuova = aggiornata[0].versione

    await tx.activityLog.create({
      data: {
        tenantId,
        firId,
        userId,
        action: 'FIR_PARTE_COLLEGATA_ANAGRAFICA',
        description: 'Parte del FIR collegata all’anagrafica',
        metadata: {
          ruolo,
          registroId,
          dittaId: a?.ditta_id ?? null,
          versionePrecedente: fir.versione,
          versioneNuova,
        },
      },
    })
    return { versione: versioneNuova }
  }

  /**
   * Colonne del contenuto di una bozza, scritte con `null` dove il valore e' vuoto (C1). Solo i
   * campi che il DTO di modifica descrive: `wasteDescription`, `wasteCategory` e
   * `wasteOperationType` (scritti dal proprietario) non compaiono, ne' stato, numero o RENTRI.
   */
  private contenutoBozzaToPersistence(fir: FIR): Prisma.FIRUncheckedUpdateInput {
    const produttore = fir.produttore
    const trasportatore = fir.trasportatore
    const destinatario = fir.destinatario
    return {
      producerId: produttore?.registroId || fir.produttoreId || null,
      producerPartitaIva: produttore?.partitaIva ?? '',
      producerName: produttore?.ragioneSociale ?? '',
      producerAddress: produttore?.indirizzo ?? '',
      producerContact: produttore?.contatto || null,
      // F2-10 D9.6: sede e CF scritti con null dove vuoti (C1 di F2-4: undefined = "non toccare").
      producerSedeId: produttore?.sedeId ?? null,
      producerCodiceFiscale: produttore?.codiceFiscale ?? null,
      carrierId: trasportatore?.registroId || fir.trasportatoreId || null,
      carrierPartitaIva: trasportatore?.partitaIva ?? '',
      carrierName: trasportatore?.ragioneSociale ?? '',
      carrierVehiclePlate: trasportatore?.targaVeicolo ?? '',
      carrierContact: trasportatore?.contatto || null,
      carrierCodiceFiscale: trasportatore?.codiceFiscale ?? null,
      receiverId: destinatario?.registroId || fir.destinatarioId || null,
      receiverPartitaIva: destinatario?.partitaIva ?? '',
      receiverName: destinatario?.ragioneSociale ?? '',
      receiverAddress: destinatario?.indirizzo ?? '',
      receiverContact: destinatario?.contatto || null,
      receiverSedeId: destinatario?.sedeId ?? null,
      receiverCodiceFiscale: destinatario?.codiceFiscale ?? null,
      cerCode: fir.rifiuto.cerCode,
      quantity: fir.rifiuto.quantita.valore,
      unit: fir.rifiuto.quantita.unitaMisura,
      wastePhysicalState: fir.rifiuto.statoFisico || null,
      wasteHazardClasses: fir.rifiuto.caratteristichePericolo || null,
      wastePackageCount: fir.rifiuto.numeroColli ?? null,
      wasteOperationCode: fir.rifiuto.codiceOperazione || null,
      wasteNotes: fir.annotazioni || null,
      provenienza: fir.provenienza ?? null,
      tipoTrattaPrincipale: fir.tipoTrattaPrincipale ?? null,
    }
  }

  async count(filters?: FIRSearchFilters): Promise<number> {
    const where: any = {}

    if (filters?.stato) {
      where.status = this.statoToDb(filters.stato as FIRStato)
    }

    if (filters?.produttoreId) {
      // BUGFIX: prima filtrava la colonna `tenantId` con l'id del produttore
      // (filtro errato). Il produttore è ora referenziato da `producerId`
      // (riferimento al registro, vedi snapshot anagrafico FIR).
      where.producerId = filters.produttoreId
    }

    return this.prisma.fIR.count({ where })
  }

  private toDomain(record: any): FIR {
    // Reconstitute the FIR aggregate from the persisted columns, including the
    // frozen anagrafica snapshots. produttoreId/trasportatoreId/destinatarioId
    // are the registry references and nothing else: se la colonna e' NULL (FIR
    // importato o agganciato con la parte propria, senza riga di ruolo) il
    // riferimento resta vuoto. Non si ripiega su producerUserId/tenantId/
    // carrierUserId/receiverUserId: sono id di utente o di azienda, e al primo
    // salvataggio toPersistence li scriverebbe nel riferimento al registro.
    const fir = FIR.create({
      produttoreId: record.producerId || '',
      tenantId: record.tenantId,
      rifiuto: {
        cerCode: record.cerCode,
        quantita: Number(record.quantity),
        unitaMisura: record.unit as UnitaMisura,
        statoFisico: record.wastePhysicalState || undefined,
        caratteristichePericolo: record.wasteHazardClasses || undefined,
        numeroColli: record.wastePackageCount || undefined,
        descrizione: record.wasteDescription || undefined,
        categoria: record.wasteCategory || undefined,
        tipoOperazione: record.wasteOperationType || undefined,
        codiceOperazione: record.wasteOperationCode || undefined,
      },
      trasportatoreId: record.carrierId || '',
      destinatarioId: record.receiverId || '',
      creatoDaUserId: record.producerUserId || undefined,
      produttore: this.partyFromRecord(
        record.producerId,
        record.producerName,
        record.producerPartitaIva,
        record.producerAddress,
        record.producerContact,
        undefined,
        record.producerCodiceFiscale,
        record.producerSedeId
      ),
      trasportatore: this.partyFromRecord(
        record.carrierId,
        record.carrierName,
        record.carrierPartitaIva,
        undefined,
        record.carrierContact,
        record.carrierVehiclePlate,
        record.carrierCodiceFiscale
      ),
      destinatario: this.partyFromRecord(
        record.receiverId,
        record.receiverName,
        record.receiverPartitaIva,
        record.receiverAddress,
        record.receiverContact,
        undefined,
        record.receiverCodiceFiscale,
        record.receiverSedeId
      ),
      trasportatoriAggiuntivi: (record.transportersAggiuntivi ?? []).map((t: any) => ({
        ordine: t.ordine,
        tipoTratta: t.tipoTratta,
        trasportatoreId: t.trasportatoreId || undefined,
        denominazione: t.denominazione,
        partitaIva: t.partitaIva || undefined,
        codiceFiscale: t.codiceFiscale || undefined,
        numeroIscrizioneAlbo: t.numeroIscrizioneAlbo || undefined,
        mezzo: t.mezzo || undefined,
        dataPresaInCarico: t.dataPresaInCarico || undefined,
      })),
      provenienza: (record.provenienza as ProvenienzaRifiuto) || undefined,
      tipoTrattaPrincipale: (record.tipoTrattaPrincipale as TipoTratta) || undefined,
    })

    // Restore state (using reflection - in production use proper reconstitution)
    Object.assign(fir, {
      _id: record.id,
      _stato: this.statoFromDb(record.status), // Map FIRStatus (DB) -> FIRStato (dominio)
      _numeroProgressivo: record.firNumber,
      // Colonna dedicata; sui FIR precedenti alla colonna si ripiega sulla data di trasporto.
      _dataPresaCarico: record.presaInCaricoIl ?? record.transportDate,
      _dataConsegna: record.actualArrivalDate,
      _pesoEffettivo: record.effectiveWeight ? Number(record.effectiveWeight) : null,
      _firme: this.firmeFromRecord(record.signatures),
      _createdAt: record.createdAt,
      _annotazioni: record.wasteNotes || null,
      _fourthCopyReturnedAt: record.fourthCopyReturnedAt || null,
      _fourthCopyNotes: record.fourthCopyNotes || null,
      _motivoAnnullamento: record.motivoAnnullamento || null,
      // Legame RENTRI: senza questa ricostruzione i getter rentriNumeroFir/
      // rentriSyncStatus/... tornerebbero sempre ai valori di default
      // dell'aggregate appena creato, anche se scritti correttamente da save
      // (il tranello descritto nel Task 3: scrittura ok, lettura dimenticata).
      _rentriSyncStatus: this.rentriSyncStatusFromRecord(record),
      _rentriNumeroFir: record.rentriNumeroFir || null,
      _rentriTransazioneId: record.rentriTransazioneId || null,
      // Prenotazione e transazione in attesa: stesso tranello, senza lettura
      // tornerebbero sempre null e il recupero ripartirebbe da zero.
      _rentriTransazioneInAttesa: record.rentriTransazioneInAttesa || null,
      _rentriSyncAvviatoAt: record.rentriSyncAvviatoAt ?? null,
      _rentriOrigineLegame: (record.rentriOrigineLegame as RentriOrigineLegame) || null,
      _rentriNumeroFirProposto: record.rentriNumeroFirProposto || null,
      // Continuita' RENTRI e numero vidimato consumato (K10, sola lettura).
      _continuita:
        record.continuitaPeriodoId && record.continuitaPeriodo?.apertoIl
          ? { periodoId: record.continuitaPeriodoId, dal: record.continuitaPeriodo.apertoIl }
          : null,
      _numeroVidimatoConsumato: record._numeroVidimatoConsumato ?? null,
      // Stato del formulario presso l'ente: stesso tranello (scrittura e lettura
      // dimenticate), la riconciliazione lo confrontava sempre con null.
      _rentriStatoFormulario: (record.rentriStatoFormulario as StatoFormulario | null) ?? null,
      _versione: record.versione ?? 0,
      _firmePresenti: (record.signatures?.length ?? 0) > 0,
      _inAttesaFirmaProduttore: record.status === 'AWAITING_PRODUCER',
      _ritiroId: record.ritiroId ?? null,
      // Fase 3: blocco all'invio a RENTRI (sola lettura, lo scrive solo l'import).
      _bloccatoInvio: record.bloccatoInvio ?? false,
      _motivoBloccoInvio: record.motivoBloccoInvio ?? null,
      // K6b: FIR emesso in continuita' RENTRI (sola lettura).
      _continuitaPeriodoId: record.continuitaPeriodoId ?? null,
    })
    // FIR in viaggio P2: dati di quantita' e trasporto della tratta principale (sola lettura).
    fir.impostaDatiViaggio({
      verificatoInPartenza: record.verificatoInPartenza ?? null,
      rinfusa: record.rinfusa ?? null,
      conducenteNome: record.conducenteNome ?? null,
      conducenteCognome: record.conducenteCognome ?? null,
      targaRimorchio: record.targaRimorchio ?? null,
      percorso: record.percorso ?? null,
      dichiarato: record.rentriDichiarato ?? null,
    })

    return fir
  }

  /**
   * Ricostruisce le firme del ciclo di vita (_firme) dalle righe `fir_signatures`
   * incluse nella query. Filtra deliberatamente sui soli ruoli lifecycle
   * (PRODUTTORE/TRASPORTATORE/DESTINATARIO): righe con ruoli del sottosistema
   * crittografico (PRODUCER/CARRIER/RECEIVER) vengono ignorate qui — sono
   * ricostruite dal FIR aggregate crittografico separato (fir.aggregate.ts),
   * non da questo.
   */
  private firmeFromRecord(signatures: any[] | undefined): FirmeDigitali {
    const firme: FirmeDigitali = {}

    for (const sig of signatures ?? []) {
      const firma: FirmaDigitale = {
        firmatario: sig.signerName || '',
        timestamp: sig.signedAt,
        certificato: sig.signatureValue,
        userId: sig.userId,
        documentHash: sig.documentHash,
        certificateHash: sig.certificateHash,
        publicKey: sig.publicKey ?? undefined,
        timestampToken: sig.timestampToken ?? undefined,
        signatureMethod: sig.signatureMethod,
      }

      switch (sig.role) {
        case FIRPrismaRepository.RUOLO_PRODUTTORE:
          firme.produttore = firma
          break
        case FIRPrismaRepository.RUOLO_TRASPORTATORE:
          firme.trasportatore = firma
          break
        case FIRPrismaRepository.RUOLO_DESTINATARIO:
          firme.destinatario = firma
          break
        default:
        // Ruolo non riconosciuto (es. firme crittografiche QES): ignorato.
      }
    }

    return firme
  }

  /** Ricostruisce uno snapshot di parte FIR dai campi persistiti, o null se vuoto. */
  private partyFromRecord(
    registroId?: string | null,
    ragioneSociale?: string | null,
    partitaIva?: string | null,
    indirizzo?: string | null,
    contatto?: string | null,
    targaVeicolo?: string | null,
    codiceFiscale?: string | null,
    sedeId?: string | null
  ) {
    if (!ragioneSociale && !partitaIva && !registroId) return undefined
    return {
      registroId: registroId || undefined,
      ragioneSociale: ragioneSociale || '',
      partitaIva: partitaIva || '',
      indirizzo: indirizzo || undefined,
      contatto: contatto || undefined,
      targaVeicolo: targaVeicolo || undefined,
      codiceFiscale: codiceFiscale || undefined,
      sedeId: sedeId || undefined,
    }
  }

  private toPersistence(fir: FIR): any {
    // Mappa l'aggregate FIR sui campi Prisma. I dati anagrafici vengono presi
    // dagli snapshot congelati (parte del documento legale), non più stringhe
    // vuote. producerUserId = utente creatore (FK a User); producer/carrier/
    // receiverId = riferimento al registro di provenienza dello snapshot.
    const produttore = fir.produttore
    const trasportatore = fir.trasportatore
    const destinatario = fir.destinatario

    return {
      id: fir.id,
      status: this.statoToDb(fir.stato), // Map FIRStato (dominio) -> FIRStatus (DB)
      firNumber: fir.numeroProgressivo,
      // tenantId reale del FIR; fallback a produttoreId per i FIR legacy creati
      // prima dell'introduzione del tenantId sull'aggregate.
      tenantId: fir.tenantId || fir.produttoreId,
      producerUserId: fir.creatoDaUserId || fir.produttoreId,
      producerId: produttore?.registroId || fir.produttoreId || undefined,
      producerPartitaIva: produttore?.partitaIva || '',
      producerName: produttore?.ragioneSociale || '',
      producerAddress: produttore?.indirizzo || '',
      producerContact: produttore?.contatto || undefined,
      producerSedeId: produttore?.sedeId || undefined,
      producerCodiceFiscale: produttore?.codiceFiscale || undefined,
      carrierId: trasportatore?.registroId || fir.trasportatoreId || undefined,
      carrierUserId: undefined, // il trasportatore è un'anagrafica, non uno User
      carrierPartitaIva: trasportatore?.partitaIva || '',
      carrierName: trasportatore?.ragioneSociale || '',
      carrierVehiclePlate: trasportatore?.targaVeicolo || '', // dato di trasporto, compilato alla presa in carico
      carrierContact: trasportatore?.contatto || undefined,
      carrierCodiceFiscale: trasportatore?.codiceFiscale || undefined,
      receiverId: destinatario?.registroId || fir.destinatarioId || undefined,
      receiverUserId: undefined, // il destinatario è un'anagrafica, non uno User
      receiverPartitaIva: destinatario?.partitaIva || '',
      receiverName: destinatario?.ragioneSociale || '',
      receiverAddress: destinatario?.indirizzo || '',
      receiverContact: destinatario?.contatto || undefined,
      receiverSedeId: destinatario?.sedeId || undefined,
      receiverCodiceFiscale: destinatario?.codiceFiscale || undefined,
      cerCode: fir.rifiuto.cerCode,
      wasteDescription: fir.rifiuto.descrizione || '',
      wasteCategory: fir.rifiuto.categoria || '',
      wasteOperationType: fir.rifiuto.tipoOperazione || undefined,
      // Campi obbligatori DM 59/2023 — ora persistiti
      wastePhysicalState: fir.rifiuto.statoFisico || undefined,
      wasteHazardClasses: fir.rifiuto.caratteristichePericolo || undefined,
      wastePackageCount: fir.rifiuto.numeroColli || undefined,
      wasteOperationCode: fir.rifiuto.codiceOperazione || undefined,
      wasteNotes: fir.annotazioni || undefined,
      // Peso effettivo destinatario (4ª copia)
      effectiveWeight: fir.pesoEffettivo ?? undefined,
      fourthCopyReturnedAt: fir.fourthCopyReturnedAt || undefined,
      fourthCopyNotes: fir.fourthCopyNotes || undefined,
      motivoAnnullamento: fir.motivoAnnullamento || undefined,
      quantity: fir.rifiuto.quantita.valore,
      unit: fir.rifiuto.quantita.unitaMisura,
      provenienza: fir.provenienza || undefined,
      tipoTrattaPrincipale: fir.tipoTrattaPrincipale || undefined,
      ritiroId: fir.ritiroId || undefined,
      // Data di trasporto: entra nel documento firmato, quindi la scrive solo la creazione
      // (`salvaCon` la toglie dall'update). Il momento reale della presa in carico sta in
      // `presaInCaricoIl`, scritto solo dopo la firma del trasportatore.
      transportDate: new Date(),
      presaInCaricoIl: fir.firme.trasportatore ? (fir.dataPresaCarico ?? undefined) : undefined,
      actualArrivalDate: fir.dataConsegna,
      ...this.rentriToPersistence(fir),
    }
  }

  /**
   * Mappa il legame RENTRI dell'aggregate sui campi scalari `firs.rentri_*`.
   * Prima di questa modifica NESSUNO di questi otto campi veniva scritto: il
   * legame esisteva solo in memoria e spariva al primo reload — lo stesso
   * difetto già risolto per le firme del ciclo di vita (persistSignatures).
   *
   * `rentriNextRetryAt` viene persistito solo quando esiste davvero un
   * prossimo tentativo pianificato (stato FAILED con retry ancora
   * disponibile): per PENDING/SYNCING/SYNCED/PERMANENTLY_FAILED non c'è un
   * backoff in corso, quindi si scrive `null` invece del valore sempre
   * calcolabile (ma privo di senso) di RENTRISyncStatus.getNextRetryAt().
   */
  private rentriToPersistence(fir: FIR): any {
    const syncStatus = fir.rentriSyncStatus
    return {
      rentriSyncStatus: syncStatus.getStatus() as unknown as PrismaRENTRISyncStatus,
      rentriSyncedAt: syncStatus.getSyncedAt() ?? null,
      rentriSyncAttempts: syncStatus.getAttempts(),
      rentriLastSyncError: syncStatus.getLastError() ?? null,
      rentriLastSyncErrorCode: syncStatus.getLastErrorCode() ?? null,
      rentriNextRetryAt: fir.needsRENTRIRetry() ? fir.getNextRENTRIRetryAt() : null,
      rentriNumeroFir: fir.rentriNumeroFir ?? null,
      rentriTransazioneId: fir.rentriTransazioneId ?? null,
      rentriTransazioneInAttesa: fir.rentriTransazioneInAttesa ?? null,
      rentriSyncAvviatoAt: fir.rentriSyncAvviatoAt ?? null,
      rentriOrigineLegame: fir.rentriOrigineLegame
        ? (fir.rentriOrigineLegame as unknown as PrismaRentriOrigineLegame)
        : null,
      // Legame in attesa di conferma (modalità IBRIDA, R1 Task 2): distinto
      // da rentriNumeroFir, che resta null finché l'utente non conferma.
      rentriNumeroFirProposto: fir.rentriNumeroFirProposto ?? null,
      // Stato del formulario presso RENTRI (applyRentriStato): senza questa
      // riga la colonna restava sempre NULL.
      rentriStatoFormulario: (fir.rentriStatoFormulario ??
        null) as PrismaRentriStatoFormulario | null,
    }
  }

  /**
   * Ricostruisce lo stato di sincronizzazione RENTRI (VO) dai campi scalari
   * persistiti. Il `protocolNumber` del VO coincide, per come è scritto
   * `markRENTRISynced`, con `rentriNumeroFir`: è il valore passato a
   * `markAsSynced(numeroFir)` al momento dell'aggancio, non il deprecato
   * `rentriProtocolNumber` (mai valorizzato, vedi commento nello schema).
   *
   * In modalita' IBRIDA un FIR SYNCED ha solo la PROPOSTA (`rentriNumeroFirProposto`) e
   * `rentriNumeroFir` NULL (v. `proporreLegameRENTRI`, che passa a `markAsSynced` il numero
   * proposto): il VO esige un numero con SYNCED, quindi si ricostruisce col proposto. Resta
   * una proposta: il legame ufficiale e' solo `rentriNumeroFir` (impostato da
   * `confermaLegameRENTRI`), che nessun codice deduce da `protocolNumber`.
   */
  private rentriSyncStatusFromRecord(record: any): RENTRISyncStatus {
    return RENTRISyncStatus.reconstitute({
      status: record.rentriSyncStatus,
      attempts: record.rentriSyncAttempts ?? 0,
      lastError: record.rentriLastSyncError ?? undefined,
      protocolNumber: record.rentriNumeroFir ?? record.rentriNumeroFirProposto ?? undefined,
      syncedAt: record.rentriSyncedAt ?? undefined,
      lastErrorCode: record.rentriLastSyncErrorCode ?? undefined,
    })
  }
}

/*
 * ISOLAMENTO TENANT DEL FIR (#7):
 *
 * L'aggregate `FIR` porta ora un `tenantId` reale (valorizzato dal tenant
 * dell'utente creatore in CreateFIRUseCase) persistito in `firs.tenant_id`.
 * `findById` usa il client RLS-aware (`this.prisma.db.fIR`): con TenantContext
 * attivo l'estensione inietta il tenant reale, impedendo l'accesso cross-tenant
 * per id noto; senza contesto (job di sistema) resta un lookup by-id.
 *
 * `findByIdPublic` resta volutamente NON filtrato (verifica firma pubblica).
 * I FIR legacy senza tenantId reale ricadono su `produttoreId` (vedi
 * toPersistence) per retro-compatibilità.
 */
