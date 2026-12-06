/**
 * Caricamento di un pacchetto (`migrazione:carica`): rivalida lato server ogni record e lo scrive a
 * blocchi sul lotto dell'azienda. Solo client APPLICATIVO (RLS): mai il client di sistema.
 *
 * `verifica` e' di sola lettura, e lo e' per costruzione: gira in una transazione con
 * `transaction_read_only = on`, quindi il database stesso rifiuta qualunque scrittura.
 *
 * Log e rapporti: solo codici, id tecnici e conteggi. Mai valori dei record.
 */
import { Injectable } from '@nestjs/common'
import { escludiPiattaforma } from '../../../core/context/azienda-piattaforma'
import { TenantContext } from '../../../core/context/tenant-context'
import { LoggerService } from '../../../core/logger/logger.service'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { PacchettoError } from '../pacchetto/errori-pacchetto'
import type { PacchettoAperto } from '../pacchetto/lettore-pacchetto'
import {
  AmbitoPacchetto,
  FORMATO_PACCHETTO,
  IMPORT_SOURCE_LEGACY,
} from '../pacchetto/manifest-pacchetto'
import { caricaAmbito, EsitoCaricamento, FaseCaricamento } from './carica-ambito'
import {
  Collisione,
  DefinizioneFase,
  FASE_FIR_SENZA_PESO,
  FASI_AMBITO,
  FASI_SOLO_ELENCO,
} from './fasi-ambito'
import { validaRecordFirSenzaPeso } from '../pacchetto/record-fir'
import { LottiImportService } from './lotti-import.service'
import { DIMENSIONE_BLOCCO_DEFAULT, Tx } from './tipi'

export interface RapportoVerifica {
  /** Cose che farebbero fallire il caricamento. Vuoto = si puo' caricare. */
  readonly bloccanti: readonly Collisione[]
  /** Conteggi informativi (righe per fase, gia' caricate...). */
  readonly informazioni: Readonly<Record<string, number>>
  /**
   * Elenchi di identificativi per i bloccanti che li prevedono (es. `FIR_IN_VIAGGIO_SENZA_PESO`: numero
   * del FIR e chiave CLIFOR del produttore). Mai dati personali.
   */
  readonly elenchi?: Readonly<Record<string, readonly string[]>>
}

export interface RichiestaCaricamento {
  readonly tenantId: string
  readonly pacchetto: PacchettoAperto
  readonly ambito: AmbitoPacchetto
  readonly dimensioneBlocco?: number
  readonly avviatoDa?: string | null
}

/** Una fase dell'ambito non e' (ancora) presente nel pacchetto, o l'ambito non e' supportato. */
export class AmbitoNonCaricabileError extends Error {
  constructor(readonly ambito: string) {
    super(`Ambito ${ambito}: nessuna fase caricabile nel pacchetto`)
    this.name = 'AmbitoNonCaricabileError'
  }
}

/**
 * L'ambito ha nel pacchetto solo fasi di elenco (es. FIR con soli digitali): non c'e' nulla da
 * caricare, non e' un errore. Il conteggio e' quello delle righe dell'elenco.
 */
export class NullaDaCaricareError extends Error {
  constructor(
    readonly ambito: string,
    readonly daRiacquisire: number
  ) {
    super(
      `Ambito ${ambito}: nulla da caricare; ${daRiacquisire} FIR digitali da riacquisire con migrazione:riacquisisci-fir`
    )
    this.name = 'NullaDaCaricareError'
  }
}

/** La verifica che precede il caricamento ha trovato bloccanti: nessun lotto aperto. */
export class BloccantiVerificaError extends Error {
  constructor(
    readonly bloccanti: readonly Collisione[],
    readonly elenchi: Readonly<Record<string, readonly string[]>> = {}
  ) {
    super(`Caricamento rifiutato: ${bloccanti.length} bloccanti`)
    this.name = 'BloccantiVerificaError'
  }
}

/** Il ruolo del database aggira la RLS (proprietario, superutente o ruolo di sistema). */
export class RuoloNonApplicativoError extends Error {
  constructor() {
    super(
      'Il ruolo del database aggira la sicurezza per azienda: il caricamento richiede il ruolo applicativo'
    )
    this.name = 'RuoloNonApplicativoError'
  }
}

@Injectable()
export class CaricaPacchettoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lotti: LottiImportService,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext('CaricaPacchettoService')
  }

  /**
   * Rifiuta di lavorare con un ruolo che aggira la sicurezza per azienda (RLS): il caricamento
   * deve girare SOLO come ruolo applicativo, mai come proprietario o ruolo di sistema.
   * @throws RuoloNonApplicativoError
   */
  async verificaRuoloApplicativo(): Promise<void> {
    const [ruolo] = await this.prisma.$queryRaw<Array<{ bypass: boolean }>>`
      SELECT (r.rolbypassrls OR r.rolsuper) AS bypass FROM pg_roles r WHERE r.rolname = current_user`
    if (!ruolo || ruolo.bypass) throw new RuoloNonApplicativoError()
  }

  private fasiDa(r: {
    pacchetto: PacchettoAperto
    ambito: AmbitoPacchetto
  }): Array<DefinizioneFase<any>> {
    const presenti = new Set(r.pacchetto.fasi(r.ambito).map(f => f.fase))
    const fasi = FASI_AMBITO[r.ambito].filter(f => presenti.has(f.nome))
    // Una fase del pacchetto che il server non conosce non si salta in silenzio.
    for (const f of presenti) {
      if (FASI_SOLO_ELENCO[r.ambito].includes(f)) continue
      if (!FASI_AMBITO[r.ambito].some(d => d.nome === f))
        throw new AmbitoNonCaricabileError(r.ambito)
    }
    if (fasi.length === 0) {
      const soloElenco = r.pacchetto
        .fasi(r.ambito)
        .filter(f => FASI_SOLO_ELENCO[r.ambito].includes(f.fase))
      if (soloElenco.length > 0 && soloElenco.length === presenti.size) {
        throw new NullaDaCaricareError(
          r.ambito,
          soloElenco.filter(f => f.fase === 'fir-digitali').reduce((n, f) => n + f.righe, 0)
        )
      }
      throw new AmbitoNonCaricabileError(r.ambito)
    }
    return fasi
  }

  /**
   * FIR in viaggio senza peso a destino (fase `fir-senza-peso`): BLOCCANTI. Restituisce le righe
   * `numero chiaveCLIFOR` (identificativi, nessun dato personale). Un record non valido e' un errore
   * del pacchetto come per le altre fasi.
   */
  private async elencoSenzaPeso(r: {
    pacchetto: PacchettoAperto
    ambito: AmbitoPacchetto
  }): Promise<string[]> {
    if (r.ambito !== 'FIR' || !r.pacchetto.fasi('FIR').some(f => f.fase === FASE_FIR_SENZA_PESO)) {
      return []
    }
    const out: string[] = []
    for await (const { numeroRiga, record } of r.pacchetto.leggi('FIR', FASE_FIR_SENZA_PESO)) {
      try {
        const d = validaRecordFirSenzaPeso(record, r.pacchetto.mappa)
        out.push(`${d.firNumber} ${d.produttoreKey ?? '-'}`)
      } catch (e) {
        if (e instanceof PacchettoError) {
          throw new PacchettoError(
            'RIGA_NON_VALIDA',
            `fase ${FASE_FIR_SENZA_PESO}, riga ${numeroRiga}: ${e.dettaglio}`
          )
        }
        throw e
      }
    }
    return out
  }

  /** Legge e rivalida TUTTI i record di una fase. @throws PacchettoError `RIGA_NON_VALIDA` (senza valori) */
  private async leggiFase<R>(
    p: PacchettoAperto,
    ambito: AmbitoPacchetto,
    def: DefinizioneFase<R>,
    invalide?: { n: number }
  ): Promise<R[]> {
    const out: R[] = []
    for await (const { numeroRiga, record } of p.leggi(ambito, def.nome)) {
      try {
        out.push(def.valida(record, p.mappa))
      } catch (e) {
        if (e instanceof PacchettoError && invalide) {
          // Solo per `--verifica`: si contano tutte le righe non valide e si prosegue con le altre.
          invalide.n++
          continue
        }
        if (e instanceof PacchettoError) {
          throw new PacchettoError(
            'RIGA_NON_VALIDA',
            `fase ${def.nome}, riga ${numeroRiga}: ${e.dettaglio}`
          )
        }
        throw e
      }
    }
    return out
  }

  private async leggiTutto(
    r: { pacchetto: PacchettoAperto; ambito: AmbitoPacchetto },
    invalide?: { n: number }
  ) {
    const def = this.fasiDa(r)
    const lette: Array<{ def: DefinizioneFase<any>; righe: unknown[] }> = []
    for (const d of def)
      lette.push({ def: d, righe: await this.leggiFase(r.pacchetto, r.ambito, d, invalide) })
    return lette
  }

  /** Solo letture (transazione read-only). Non crea lotti, non scrive nulla. */
  async verifica(r: RichiestaCaricamento): Promise<RapportoVerifica> {
    const bloccanti: Collisione[] = []
    const informazioni: Record<string, number> = {}
    // La mappa appartiene a un'azienda: con un `--tenant` diverso non si legge nulla di quell'altra azienda.
    if (r.pacchetto.mappa.tenantId !== r.tenantId.toLowerCase()) {
      return { bloccanti: [{ codice: 'TENANT_DIVERSO', conteggio: 1 }], informazioni }
    }
    const senzaPeso = await this.elencoSenzaPeso(r)
    const elenchi: Record<string, string[]> = {}
    if (senzaPeso.length > 0) {
      bloccanti.push({ codice: 'FIR_IN_VIAGGIO_SENZA_PESO', conteggio: senzaPeso.length })
      elenchi.FIR_IN_VIAGGIO_SENZA_PESO = senzaPeso
    }
    const invalide = { n: 0 }
    let lette: Awaited<ReturnType<CaricaPacchettoService['leggiTutto']>>
    try {
      lette = await this.leggiTutto(r, invalide)
    } catch (e) {
      // Solo elenchi: se ci sono FIR senza peso non e' mai «nulla da caricare», e' un bloccante.
      if (e instanceof NullaDaCaricareError && senzaPeso.length > 0) {
        return { bloccanti, informazioni, elenchi }
      }
      throw e
    }
    if (invalide.n > 0) bloccanti.push({ codice: 'RECORD_NON_VALIDO', conteggio: invalide.n })
    await TenantContext.run({ tenantId: r.tenantId }, async () =>
      this.prisma.$transaction(async (tx: Tx) => {
        await tx.$executeRaw`SET LOCAL transaction_read_only = on`
        bloccanti.push(...(await this.verificaMappa(tx, r)))
        bloccanti.push(...(await this.verificaOperatore(tx, r)))
        bloccanti.push(...(await this.verificaArchivio(tx, r)))
        const [inCorso] = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM "lotti_import"
          WHERE "tenant_id" = ${r.tenantId}::uuid AND "archivio" = ${r.pacchetto.manifest.archivio}
            AND "ambito" = ${r.ambito}::"ambito_lotto_import" AND "stato" = 'IN_CORSO'`
        if (Number(inCorso.n) > 0)
          bloccanti.push({ codice: 'LOTTO_GIA_IN_CORSO', conteggio: Number(inCorso.n) })
        for (const { def, righe } of lette) {
          informazioni[`righe.${def.nome}`] = righe.length
          const esito = await def.collisioni(tx, r.tenantId, righe, {
            archivio: r.pacchetto.manifest.archivio,
          })
          informazioni[`gia_caricate.${def.nome}`] = esito.giaCaricate
          bloccanti.push(...esito.collisioni)
          for (const a of esito.avvisi ?? []) informazioni[`avviso.${a.codice}`] = a.conteggio
        }
      })
    )
    return { bloccanti, informazioni, elenchi }
  }

  /**
   * I FIR importati hanno un utente (`producer_user_id`, FK a `users`) e le giacenze iniziali un
   * `impostato_da`: l'operatore che avvia il caricamento. Serve agli ambiti FIR e GIACENZE e deve
   * essere un utente di QUESTA azienda.
   */
  private async verificaOperatore(tx: Tx, r: RichiestaCaricamento): Promise<Collisione[]> {
    if (r.ambito !== 'FIR' && r.ambito !== 'GIACENZE') return []
    if (!r.avviatoDa) return [{ codice: 'OPERATORE_ASSENTE', conteggio: 1 }]
    const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM "users"
      WHERE "tenant_id" = ${r.tenantId}::uuid AND "id" = ${r.avviatoDa}::uuid`
    return Number(n) === 0 ? [{ codice: 'OPERATORE_INESISTENTE', conteggio: 1 }] : []
  }

  /**
   * ARCHIVIO (I11): lo stesso anno gia' caricato con un pacchetto DIVERSO (impronta diversa) e'
   * bloccante: l'archivio e' insert-only, un contenuto diverso si carica solo dopo l'annullamento del
   * lotto (I10). Lo stesso pacchetto e' una riesecuzione: salta cio' che c'e' gia'.
   */
  private async verificaArchivio(tx: Tx, r: RichiestaCaricamento): Promise<Collisione[]> {
    if (r.ambito !== 'ARCHIVIO') {
      // Controllo inverso: un lotto vivo (REGISTRO, GIACENZE, FIR...) di un anno gia' archiviato e' rifiutato.
      const [a] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM "archivi_importati"
        WHERE "tenant_id" = ${r.tenantId}::uuid AND "archivio" = ${r.pacchetto.manifest.archivio}`
      return Number(a.n) > 0
        ? [{ codice: 'ARCHIVIO_ANNO_GIA_ARCHIVIATO', conteggio: Number(a.n) }]
        : []
    }
    const out: Collisione[] = []
    const [x] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM "archivi_importati"
      WHERE "tenant_id" = ${r.tenantId}::uuid AND "archivio" = ${r.pacchetto.manifest.archivio}
        AND "hash_pacchetto" <> ${r.pacchetto.hashManifest}`
    if (Number(x.n) > 0)
      out.push({ codice: 'ARCHIVIO_GIA_CARICATO_DIVERSO', conteggio: Number(x.n) })
    // Un archivio e' un anno PRECEDENTE al taglio: il 31/12 non puo' seguire la data di taglio e
    // l'anno non puo' avere un lotto vivo (non ARCHIVIO e non ANNULLATO) dello stesso archivio d'origine.
    const m = r.pacchetto.mappa
    const [vivo] = await tx.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM "lotti_import"
      WHERE "tenant_id" = ${r.tenantId}::uuid AND "archivio" = ${r.pacchetto.manifest.archivio}
        AND "ambito" <> 'ARCHIVIO'::"ambito_lotto_import" AND "stato" <> 'ANNULLATO'::"stato_lotto_import"`
    const taglioNonSegue = `${m.anno}-12-31` > m.dataTaglio ? 1 : 0
    const anniVivi = Number(vivo.n) + taglioNonSegue
    if (anniVivi > 0) out.push({ codice: 'ARCHIVIO_ANNO_VIVO', conteggio: anniVivi })
    return out
  }

  /** Registri, sedi, unita' locali, causali e agganci della mappa devono esistere nell'azienda. */
  private async verificaMappa(tx: Tx, r: RichiestaCaricamento): Promise<Collisione[]> {
    const m = r.pacchetto.mappa
    const t = r.tenantId
    const out: Collisione[] = []
    const aggiungi = (codice: string, conteggio: number) => {
      if (conteggio > 0) out.push({ codice, conteggio })
    }
    // Mai creazione automatica di tenant: l'azienda della mappa deve esistere gia' e non essere
    // l'azienda tecnica della piattaforma (non e' un cliente).
    const azienda = await tx.tenant.count({ where: escludiPiattaforma({ id: t }) })
    aggiungi('TENANT_INESISTENTE', azienda === 0 ? 1 : 0)
    const mancanti = async (
      tabella: 'registri_rifiuti' | 'sedi_ditte' | 'rentri_unita_locali',
      ids: string[]
    ) => {
      if (ids.length === 0) return 0
      const sql =
        tabella === 'registri_rifiuti'
          ? tx.$queryRaw<
              Array<{ n: bigint }>
            >`SELECT count(*)::bigint AS n FROM "registri_rifiuti" WHERE "tenant_id" = ${t}::uuid AND "id" = ANY(${ids}::uuid[])`
          : tabella === 'sedi_ditte'
            ? tx.$queryRaw<
                Array<{ n: bigint }>
              >`SELECT count(*)::bigint AS n FROM "sedi_ditte" WHERE "tenant_id" = ${t}::uuid AND "id" = ANY(${ids}::uuid[])`
            : tx.$queryRaw<
                Array<{ n: bigint }>
              >`SELECT count(*)::bigint AS n FROM "rentri_unita_locali" WHERE "tenant_id" = ${t}::uuid AND "id" = ANY(${ids}::uuid[])`
      const [{ n }] = await sql
      return new Set(ids).size - Number(n)
    }
    aggiungi(
      'REGISTRO_INESISTENTE',
      await mancanti(
        'registri_rifiuti',
        m.registri.map(x => x.registroId)
      )
    )
    aggiungi(
      'SEDE_INESISTENTE',
      await mancanti(
        'sedi_ditte',
        m.unitaLocali.map(x => x.sedeId)
      )
    )
    aggiungi(
      'UNITA_LOCALE_INESISTENTE',
      await mancanti(
        'rentri_unita_locali',
        m.unitaLocali.map(x => x.unitaLocaleId).filter((v): v is string => v !== null)
      )
    )
    aggiungi('CAUSALE_NON_CONFERMATA', m.causali.filter(c => !c.confermata).length)
    let causaliMancanti = 0
    for (const c of m.causali) {
      const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT (
          (SELECT count(*) FROM "causali_registro"
             WHERE "codice" = ${c.causale} AND "verso" = ${c.verso}::"waste_movement_type" AND "attiva")
          +
          (SELECT count(*) FROM "causali_registro_azienda"
             WHERE "tenant_id" = ${t}::uuid AND "natura" = 'PROPRIA' AND "codice" = ${c.causale}
               AND "verso" = ${c.verso}::"waste_movement_type")
        )::bigint AS n`
      if (Number(n) === 0) causaliMancanti++
    }
    aggiungi('CAUSALE_INESISTENTE', causaliMancanti)
    let agganciMancanti = 0
    for (const a of m.agganci) {
      const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM "ditte"
        WHERE "tenant_id" = ${t}::uuid AND "id" = ${a.dittaId}::uuid AND "partita_iva" = ${a.partitaIva}`
      if (Number(n) === 0) agganciMancanti++
    }
    aggiungi('AGGANCIO_INESISTENTE', agganciMancanti)
    // I12a: le condizioni di pagamento della mappa servono ai contratti (I12b) e devono gia' esistere.
    if (r.ambito === 'ADDEBITI' && m.addebiti !== undefined) {
      const codici = [...new Set(m.addebiti.condizioniPagamento.map(x => x.codice))]
      if (codici.length > 0) {
        const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM "condizioni_pagamento"
          WHERE "tenant_id" = ${t}::uuid AND "codice" = ANY(${codici}::text[])`
        aggiungi('CONDIZIONE_PAGAMENTO_INESISTENTE', codici.length - Number(n))
      }
    }
    return out
  }

  /**
   * Carica l'ambito sullo stesso lotto, fase per fase. Rivalida TUTTO prima di aprire il lotto: un
   * record non valido ferma il caricamento senza lasciare un lotto `FALLITO`.
   * @throws PacchettoError `RIGA_NON_VALIDA`, AmbitoNonCaricabileError, FaseCaricamentoFallitaError,
   *   LottoGiaInCorsoError
   */
  async carica(r: RichiestaCaricamento): Promise<EsitoCaricamento> {
    // FIR senza peso: bloccanti prima di tutto, anche se il pacchetto non ha altro da caricare (non e'
    // mai «nulla da caricare»). Il rapporto e' quello di `--verifica`.
    if ((await this.elencoSenzaPeso(r)).length > 0) {
      const bloccato = await this.verifica(r)
      throw new BloccantiVerificaError(bloccato.bloccanti, bloccato.elenchi)
    }
    const lette = await this.leggiTutto(r)
    // Stessi controlli di `--verifica`, in sola lettura, PRIMA di aprire il lotto: azienda sbagliata,
    // riferimenti della mappa inesistenti e collisioni non lasciano un lotto FALLITO a meta'.
    const esito = await this.verifica(r)
    if (esito.bloccanti.length > 0) throw new BloccantiVerificaError(esito.bloccanti, esito.elenchi)
    const fasi: Array<FaseCaricamento<any>> = lette.map(({ def, righe }) => ({
      nome: def.nome,
      righe: async () => righe,
      opzioni: {
        inserisciBlocco: def.inserisciBlocco,
        dimensioneBlocco: Math.min(
          r.dimensioneBlocco ?? DIMENSIONE_BLOCCO_DEFAULT,
          def.dimensioneBloccoMax ?? Number.MAX_SAFE_INTEGER
        ),
      },
    }))
    return await caricaAmbito(
      { prisma: this.prisma, lotti: this.lotti, logger: this.logger },
      r.tenantId,
      {
        importSource: IMPORT_SOURCE_LEGACY,
        archivio: r.pacchetto.manifest.archivio,
        ambito: r.ambito,
        formatoStaging: FORMATO_PACCHETTO,
        hashStaging: r.pacchetto.hashManifest,
        avviatoDa: r.avviatoDa ?? null,
      },
      fasi
    )
  }
}
