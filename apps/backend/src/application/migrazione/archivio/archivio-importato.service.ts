/**
 * Consultazione ed esportazione dell'archivio degli anni precedenti al taglio (I11 T4-T5). SOLA LETTURA:
 * il servizio non scrive nulla (lo prova la spec sul sorgente) e gira dal client APPLICATIVO dentro il
 * contesto dell'azienda (RLS ENABLE+FORCE), quindi un'azienda non vede mai l'archivio di un'altra.
 *
 * Esportazione: un file ZIP con un CSV per tabella (separatore `;`, tutte le colonne del gestionale
 * precedente), il PDF del registro dell'anno (a parti), i documenti originali del cliente e un
 * `manifest.json` con SHA-256 e dimensione di ogni file e l'impronta del pacchetto caricato. E' la copia
 * da consegnare al cliente o al suo conservatore (decisione dell'01/11: il contratto con il conservatore
 * e' del cliente).
 */
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { createHash } from 'crypto'
import JSZip from 'jszip'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { FASI_ARCHIVIO, TABELLE_ARCHIVIO, TabellaArchivio } from '../pacchetto/record-archivio'
import { rigaCsv } from './archivio-csv'
import { generaPdfRegistro, RIGHE_PER_PARTE, RigaRegistroArchivio } from './archivio-pdf'

type Tx = Prisma.TransactionClient

export const FORMATO_ARCHIVIO_ESPORTATO = 'wasteflow-archivio/1'
export const DIMENSIONE_PAGINA_PREDEFINITA = 50
export const DIMENSIONE_PAGINA_MASSIMA = 200
/**
 * Tetto dell'esportazione in un solo ZIP: 50.000 righe (tutte le tabelle dell'anno) e 100 MB di documenti.
 * Lo ZIP si costruisce in memoria: a questo tetto servono circa 100-300 MB di heap e meno di un minuto;
 * oltre si risponde 413 con un messaggio chiaro (un anno piu' grande si esporta a pezzi con l'assistenza,
 * o con un pezzo successivo che trasmetta lo ZIP in streaming). Le letture sono a lotti, ciascuno in una
 * transazione breve: nessuna connessione resta occupata per tutta l'esportazione. Il tetto vale anche in
 * BYTE dei dati decodificati (200 MB: sono quelli che diventano CSV), perche' una riga puo' pesare fino a 64 KB.
 */
export const ESPORTAZIONE_MASSIMA_RIGHE = 50_000
export const ESPORTAZIONE_MASSIMA_BYTE_DOCUMENTI = 100 * 1024 * 1024
export const ESPORTAZIONE_MASSIMA_BYTE_DATI = 200 * 1024 * 1024
const LOTTO_LETTURA = 2000

/** Cede il thread principale: la generazione di PDF e CSV non deve bloccare l'API per le altre aziende. */
const cede = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

const COLONNE_STANDARD = [
  'tabella',
  'cod',
  'data',
  'protocollo',
  'registro',
  'cer',
  'causale',
  'quantita_kg',
  'controparte',
] as const

export interface AnnoArchivio {
  readonly id: string
  readonly archivio: string
  readonly anno: number
  readonly hashPacchetto: string
  readonly caricatoIl: string
  readonly righe: Readonly<Partial<Record<TabellaArchivio, number>>>
  readonly documenti: number
}

export interface FiltriRicerca {
  readonly tabella: TabellaArchivio
  /** `AAAA-MM-GG` */
  readonly da?: string
  readonly a?: string
  /** Anche senza spazi e asterisco, anche parziale (prefisso delle cifre). */
  readonly cer?: string
  readonly protocollo?: string
  readonly controparte?: string
  readonly pagina?: number
  readonly dimensione?: number
}

export interface RigaVista {
  readonly id: string
  readonly tabella: TabellaArchivio
  readonly cod: string
  readonly data: string | null
  readonly protocollo: string | null
  readonly registro: string | null
  readonly cer: string | null
  readonly causale: string | null
  readonly quantitaKg: number | null
  readonly controparte: string | null
}

export interface PaginaRighe {
  readonly totale: number
  readonly pagina: number
  readonly dimensione: number
  readonly righe: readonly RigaVista[]
}

export interface DettaglioRiga extends RigaVista {
  readonly dati: unknown
}

export interface DocumentoVista {
  readonly id: string
  readonly tipo: string
  readonly annoRiferimento: number | null
  readonly nomeFile: string
  readonly mime: string
  readonly dimensione: number
  readonly sha256: string
}

export interface FileScaricato {
  readonly nomeFile: string
  readonly mime: string
  readonly contenuto: Buffer
}

interface RigaSql {
  id: string
  tabella: TabellaArchivio
  cod: string
  data: string | null
  protocollo: string | null
  registro: string | null
  cer: string | null
  causale: string | null
  quantita_kg: number | null
  controparte: string | null
}

const comeVista = (r: RigaSql): RigaVista => ({
  id: r.id,
  tabella: r.tabella,
  cod: r.cod,
  data: r.data,
  protocollo: r.protocollo,
  registro: r.registro,
  cer: r.cer,
  causale: r.causale,
  quantitaKg: r.quantita_kg === null ? null : Number(r.quantita_kg),
  controparte: r.controparte,
})

/** Caratteri jolly di LIKE resi letterali. */
const escapeLike = (t: string): string => t.replace(/[\\%_]/g, c => `\\${c}`)

const ORDINE = Prisma.sql`ORDER BY r."data" NULLS LAST,
  (CASE WHEN r."protocollo" ~ '^[0-9]{1,15}$' THEN r."protocollo"::bigint END) NULLS LAST,
  r."protocollo", r."cod"`

const SELEZIONE = Prisma.sql`r."id"::text AS id, r."tabella", r."cod", r."data"::text AS data,
  r."protocollo", r."registro", r."cer", r."causale", r."quantita_kg"::float8 AS quantita_kg,
  r."controparte"`

const NON_TROVATO = 'Archivio o documento non trovato.'

@Injectable()
export class ArchivioImportatoService {
  constructor(private readonly prisma: PrismaService) {}

  /** Tetto in byte dei dati decodificati (sostituibile nei test). */
  tettoByteDati = ESPORTAZIONE_MASSIMA_BYTE_DATI

  private readonly logger = new Logger(ArchivioImportatoService.name)

  /** Un documento alterato non si consegna: 500 con traccia nel log (solo l'id, mai il nome file). */
  private verificaImpronta(id: string, contenuto: Buffer, atteso: string): void {
    if (createHash('sha256').update(contenuto).digest('hex') !== atteso) {
      this.logger.error(`Documento d archivio ${id}: impronta non corrispondente`)
      throw new InternalServerErrorException('Documento d archivio non integro.')
    }
  }

  /** Una lettura breve nel contesto dell'azienda: transazione propria, subito rilasciata. */
  private breve<R>(tenantId: string, fn: (tx: Tx) => Promise<R>): Promise<R> {
    return nelContestoTenant(tenantId, () => this.prisma.$transaction(fn))
  }

  private async archivioDi(tx: Tx, tenantId: string, archivioId: string) {
    const a = await tx.archivioImportato.findFirst({ where: { id: archivioId, tenantId } })
    if (!a) throw new NotFoundException(NON_TROVATO)
    return a
  }

  async elencaAnni(tenantId: string): Promise<AnnoArchivio[]> {
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const archivi = await tx.archivioImportato.findMany({
          where: { tenantId },
          orderBy: [{ anno: 'desc' }, { archivio: 'asc' }],
        })
        const conteggi = await tx.rigaArchivioImportato.groupBy({
          by: ['archivioId', 'tabella'],
          where: { tenantId },
          _count: { _all: true },
        })
        const documenti = await tx.documentoArchivioImportato.groupBy({
          by: ['archivioId'],
          where: { tenantId },
          _count: { _all: true },
        })
        return archivi.map(a => ({
          id: a.id,
          archivio: a.archivio,
          anno: a.anno,
          hashPacchetto: a.hashPacchetto,
          caricatoIl: a.createdAt.toISOString(),
          righe: Object.fromEntries(
            conteggi.filter(c => c.archivioId === a.id).map(c => [c.tabella, c._count._all])
          ) as AnnoArchivio['righe'],
          documenti: documenti.find(d => d.archivioId === a.id)?._count._all ?? 0,
        }))
      })
    )
  }

  private condizioni(tenantId: string, archivioId: string, f: FiltriRicerca): Prisma.Sql {
    const c: Prisma.Sql[] = [
      Prisma.sql`r."tenant_id" = ${tenantId}::uuid`,
      Prisma.sql`r."archivio_id" = ${archivioId}::uuid`,
      Prisma.sql`r."tabella" = ${f.tabella}`,
    ]
    if (f.da) c.push(Prisma.sql`r."data" >= ${f.da}::date`)
    if (f.a) c.push(Prisma.sql`r."data" <= ${f.a}::date`)
    const cifre = (f.cer ?? '').replace(/\D/g, '')
    if (cifre) c.push(Prisma.sql`regexp_replace(r."cer", '[^0-9]', '', 'g') LIKE ${`${cifre}%`}`)
    if (f.protocollo) c.push(Prisma.sql`r."protocollo" = ${f.protocollo}`)
    if (f.controparte)
      c.push(Prisma.sql`r."controparte" ILIKE ${`%${escapeLike(f.controparte)}%`} ESCAPE '\\'`)
    return Prisma.join(c, ' AND ')
  }

  async cerca(tenantId: string, archivioId: string, f: FiltriRicerca): Promise<PaginaRighe> {
    if (!(TABELLE_ARCHIVIO as readonly string[]).includes(f.tabella))
      throw new BadRequestException('Tabella dell archivio non valida.')
    const dimensione = Math.min(
      Math.max(1, Math.floor(f.dimensione ?? DIMENSIONE_PAGINA_PREDEFINITA)),
      DIMENSIONE_PAGINA_MASSIMA
    )
    const pagina = Math.max(1, Math.floor(f.pagina ?? 1))
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        await this.archivioDi(tx, tenantId, archivioId)
        const dove = this.condizioni(tenantId, archivioId, f)
        const [{ n }] = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*)::bigint AS n FROM "righe_archivio_importato" r WHERE ${dove}`
        const righe = await tx.$queryRaw<RigaSql[]>`
          SELECT ${SELEZIONE} FROM "righe_archivio_importato" r WHERE ${dove}
          ${ORDINE} LIMIT ${dimensione} OFFSET ${(pagina - 1) * dimensione}`
        return { totale: Number(n), pagina, dimensione, righe: righe.map(comeVista) }
      })
    )
  }

  async dettaglio(tenantId: string, rigaId: string): Promise<DettaglioRiga> {
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const righe = await tx.$queryRaw<Array<RigaSql & { dati: unknown }>>`
          SELECT ${SELEZIONE}, r."dati" FROM "righe_archivio_importato" r
          WHERE r."id" = ${rigaId}::uuid AND r."tenant_id" = ${tenantId}::uuid`
        if (righe.length === 0) throw new NotFoundException(NON_TROVATO)
        return { ...comeVista(righe[0]), dati: righe[0].dati }
      })
    )
  }

  async documenti(tenantId: string, archivioId: string): Promise<DocumentoVista[]> {
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        await this.archivioDi(tx, tenantId, archivioId)
        const d = await tx.documentoArchivioImportato.findMany({
          where: { tenantId, archivioId },
          select: {
            id: true,
            tipo: true,
            annoRiferimento: true,
            nomeFile: true,
            mime: true,
            dimensione: true,
            sha256: true,
          },
          orderBy: [{ tipo: 'asc' }, { nomeFile: 'asc' }],
        })
        return d
      })
    )
  }

  /** I byte originali; l'impronta si riverifica a ogni lettura (un file alterato non si consegna). */
  async scaricaDocumento(tenantId: string, documentoId: string): Promise<FileScaricato> {
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(async tx => {
        const d = await tx.documentoArchivioImportato.findFirst({
          where: { id: documentoId, tenantId },
        })
        if (!d) throw new NotFoundException(NON_TROVATO)
        const contenuto = Buffer.from(d.contenuto)
        this.verificaImpronta(d.id, contenuto, d.sha256)
        return { nomeFile: d.nomeFile, mime: d.mime, contenuto }
      })
    )
  }

  // ---- Esportazione ----

  /**
   * Righe di una tabella a lotti, paginazione KEYSET su `cod` (unico per archivio e tabella, con
   * l'indice dell'unico): ogni lotto parte da `cod > ultimo`, costo costante. L'ordine dell'esportazione
   * e' quello di `cod` (nel PDF si riordina per data e protocollo sulle righe leggere).
   */
  private async *leggiTabella<R extends { cod: string }>(
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio,
    colonneExtra: Prisma.Sql
  ): AsyncGenerator<R[]> {
    const dove = this.condizioni(tenantId, archivioId, { tabella })
    let ultimo = ''
    let primo = true
    for (;;) {
      const dopo: Prisma.Sql = primo ? Prisma.empty : Prisma.sql`AND r."cod" > ${ultimo}`
      const lotto: R[] = await this.breve(
        tenantId,
        tx => tx.$queryRaw<R[]>`
          SELECT ${SELEZIONE}, ${colonneExtra} FROM "righe_archivio_importato" r
          WHERE ${dove} ${dopo} ORDER BY r."cod" LIMIT ${LOTTO_LETTURA}`
      )
      if (lotto.length === 0) return
      yield lotto
      ultimo = lotto[lotto.length - 1].cod
      primo = false
      if (lotto.length < LOTTO_LETTURA) return
      await cede()
    }
  }

  private async csvDi(
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio
  ): Promise<{ csv: Buffer; righe: number }> {
    const chiavi = await this.breve(
      tenantId,
      tx => tx.$queryRaw<Array<{ k: string }>>`
        SELECT DISTINCT jsonb_object_keys(r."dati"->'campi') AS k
        FROM "righe_archivio_importato" r
        WHERE r."tenant_id" = ${tenantId}::uuid AND r."archivio_id" = ${archivioId}::uuid
          AND r."tabella" = ${tabella} AND jsonb_typeof(r."dati"->'campi') = 'object'
        ORDER BY 1`
    )
    const colonneGrezze = chiavi.map(x => x.k)
    const conCampi = colonneGrezze.length > 0
    const intestazione = [
      ...COLONNE_STANDARD,
      ...(conCampi ? ['scarto_decodifica', ...colonneGrezze] : ['dati']),
    ]
    // Pezzi di Buffer, non una stringa sola: nessun limite di lunghezza delle stringhe.
    const pezzi: Buffer[] = [Buffer.from('\uFEFF' + rigaCsv(intestazione), 'utf8')]
    let n = 0
    for await (const lotto of this.leggiTabella<RigaSql & { dati: Record<string, unknown> }>(
      tenantId,
      archivioId,
      tabella,
      Prisma.sql`r."dati"`
    )) {
      const testo = lotto
        .map(r => {
          const dati = r.dati as { campi?: Record<string, string>; scarto?: string | null }
          return rigaCsv([
            tabella,
            r.cod,
            r.data,
            r.protocollo,
            r.registro,
            r.cer,
            r.causale,
            r.quantita_kg,
            r.controparte,
            ...(conCampi
              ? [dati.scarto ?? null, ...colonneGrezze.map(k => dati.campi?.[k] ?? null)]
              : [JSON.stringify(r.dati)]),
          ])
        })
        .join('')
      pezzi.push(Buffer.from(testo, 'utf8'))
      n += lotto.length
    }
    return { csv: Buffer.concat(pezzi), righe: n }
  }

  /** Righe leggere (senza `dati`: solo il flag di annullamento), poi in ordine di data e protocollo. */
  private async righePdf(
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio
  ): Promise<RigaRegistroArchivio[]> {
    const righe: Array<RigaSql & { annullato: boolean }> = []
    for await (const lotto of this.leggiTabella<RigaSql & { annullato: boolean }>(
      tenantId,
      archivioId,
      tabella,
      Prisma.sql`COALESCE((r."dati" #>> '{decodificato,annullato}') = 'true', false) AS annullato`
    )) {
      righe.push(...lotto)
    }
    const numero = (p: string | null): number =>
      p !== null && /^[0-9]{1,15}$/.test(p) ? Number(p) : Number.POSITIVE_INFINITY
    righe.sort(
      (a, b) =>
        (a.data ?? '9999').localeCompare(b.data ?? '9999') ||
        numero(a.protocollo) - numero(b.protocollo) ||
        (a.protocollo ?? '').localeCompare(b.protocollo ?? '') ||
        a.cod.localeCompare(b.cod)
    )
    return righe.map(r => ({
      protocollo: r.protocollo,
      registro: r.registro,
      data: r.data,
      causale: r.causale,
      cer: r.cer,
      quantitaKg: r.quantita_kg === null ? null : Number(r.quantita_kg),
      controparte: r.controparte,
      annullato: r.annullato,
    }))
  }

  async esportaPacchetto(tenantId: string, archivioId: string): Promise<FileScaricato> {
    const { archivio, tenant, tabelle, docs, totale, byteDati } = await this.breve(
      tenantId,
      async tx => {
        const archivio = await this.archivioDi(tx, tenantId, archivioId)
        const totale = await tx.rigaArchivioImportato.count({ where: { tenantId, archivioId } })
        const presenti = await tx.rigaArchivioImportato.groupBy({
          by: ['tabella'],
          where: { tenantId, archivioId },
        })
        const docs = await tx.documentoArchivioImportato.findMany({
          where: { tenantId, archivioId },
          select: { id: true, tipo: true, nomeFile: true, sha256: true, dimensione: true },
          orderBy: [{ tipo: 'asc' }, { nomeFile: 'asc' }],
        })
        const tenant = await tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { ragioneSociale: true, partitaIva: true },
        })
        const [{ b }] = await tx.$queryRaw<Array<{ b: bigint }>>`
        SELECT COALESCE(sum(octet_length(r."dati"::text)), 0)::bigint AS b
        FROM "righe_archivio_importato" r
        WHERE r."tenant_id" = ${tenantId}::uuid AND r."archivio_id" = ${archivioId}::uuid`
        return {
          archivio,
          tenant,
          tabelle: new Set(presenti.map(p => p.tabella)),
          docs,
          totale,
          byteDati: Number(b),
        }
      }
    )
    const byteDocumenti = docs.reduce((n, d) => n + d.dimensione, 0)
    if (
      totale > ESPORTAZIONE_MASSIMA_RIGHE ||
      byteDocumenti > ESPORTAZIONE_MASSIMA_BYTE_DOCUMENTI ||
      byteDati > this.tettoByteDati
    )
      throw new PayloadTooLargeException(
        `L'archivio supera il limite di un solo pacchetto (${ESPORTAZIONE_MASSIMA_RIGHE} righe, ` +
          `${ESPORTAZIONE_MASSIMA_BYTE_DOCUMENTI / (1024 * 1024)} MB di documenti e ` +
          `${this.tettoByteDati / (1024 * 1024)} MB di dati): contattare l'assistenza.`
      )

    // Data fissa nei file dello ZIP (la creazione dell'archivio): lo stesso contenuto da' lo stesso ZIP.
    const date = archivio.createdAt
    const zip = new JSZip()
    const file: Array<{ percorso: string; sha256: string; byte: number; righe?: number }> = []
    const aggiungi = (percorso: string, contenuto: Buffer, righe?: number) => {
      zip.file(percorso, contenuto, { date })
      file.push({
        percorso,
        sha256: createHash('sha256').update(contenuto).digest('hex'),
        byte: contenuto.length,
        ...(righe !== undefined ? { righe } : {}),
      })
    }

    for (const { fase, tabella } of FASI_ARCHIVIO) {
      if (!tabelle.has(tabella)) continue
      const { csv, righe } = await this.csvDi(tenantId, archivioId, tabella)
      aggiungi(`csv/${fase}.csv`, csv, righe)
      await cede()
    }

    for (const [tabella, titolo, prefisso] of [
      ['MOVIMENTI', `Registro cronologico anno ${archivio.anno}`, 'registro'],
      ['REN_REGISTRAZIONI', `Registrazioni RENTRI anno ${archivio.anno}`, 'registro-rentri'],
    ] as const) {
      if (!tabelle.has(tabella)) continue
      const righe = await this.righePdf(tenantId, archivioId, tabella)
      const parti = Math.max(1, Math.ceil(righe.length / RIGHE_PER_PARTE))
      for (let p = 0; p < parti; p++) {
        // Una parte alla volta, cedendo il thread fra l'una e l'altra (pdfmake e' sincrono).
        await cede()
        const pdf = await generaPdfRegistro({
          titolo,
          azienda: tenant.ragioneSociale,
          partitaIva: tenant.partitaIva,
          archivio: archivio.archivio,
          anno: archivio.anno,
          parte: p + 1,
          parti,
          righeTotali: righe.length,
          hashPacchetto: archivio.hashPacchetto,
          righe: righe.slice(p * RIGHE_PER_PARTE, (p + 1) * RIGHE_PER_PARTE),
        })
        aggiungi(
          `registro/${prefisso}-${archivio.anno}-parte-${String(p + 1).padStart(2, '0')}.pdf`,
          pdf
        )
      }
    }

    const cartelle: Record<string, string> = {
      MUD_TELEMATICO: 'mud-telematico',
      RICEVUTA: 'ricevute',
      ALTRO: 'altro',
    }
    const usati = new Set<string>()
    for (const d of docs) {
      // Un documento per volta, in una lettura breve: non tutti i byte in una volta.
      const riga = await this.breve(tenantId, tx =>
        tx.documentoArchivioImportato.findFirstOrThrow({
          where: { id: d.id, tenantId },
          select: { contenuto: true },
        })
      )
      const contenuto = Buffer.from(riga.contenuto)
      this.verificaImpronta(d.id, contenuto, d.sha256)
      const cartella = cartelle[d.tipo] ?? 'altro'
      let percorso = `documenti/${cartella}/${d.nomeFile}`
      // Due file con lo stesso nome (contenuto diverso) non si sovrascrivono.
      if (usati.has(percorso))
        percorso = `documenti/${cartella}/${d.sha256.slice(0, 8)}-${d.nomeFile}`
      usati.add(percorso)
      aggiungi(percorso, contenuto)
    }

    const manifest = {
      formato: FORMATO_ARCHIVIO_ESPORTATO,
      archivio: archivio.archivio,
      anno: archivio.anno,
      hashPacchetto: archivio.hashPacchetto,
      esportatoIl: new Date().toISOString(),
      azienda: { ragioneSociale: tenant.ragioneSociale, partitaIva: tenant.partitaIva },
      separatoreCsv: ';',
      codificaCsv: 'UTF-8 con BOM, decimali con la virgola, righe in ordine di cod',
      file,
    }
    zip.file('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`, { date })
    return {
      nomeFile: `archivio-${archivio.archivio}.zip`,
      mime: 'application/zip',
      contenuto: await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        platform: 'UNIX',
      }),
    }
  }
}
