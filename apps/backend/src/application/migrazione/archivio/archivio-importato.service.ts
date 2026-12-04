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
import { BadRequestException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common'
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
/** Oltre questo numero di righe un solo ZIP non si costruisce in memoria: 413. */
export const ESPORTAZIONE_MASSIMA_RIGHE = 400_000
const LOTTO_LETTURA = 2000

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
            conteggi
              .filter(c => c.archivioId === a.id)
              .map(c => [c.tabella, c._count._all])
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
        if (createHash('sha256').update(contenuto).digest('hex') !== d.sha256)
          throw new Error('Documento d archivio con impronta non corrispondente')
        return { nomeFile: d.nomeFile, mime: d.mime, contenuto }
      })
    )
  }

  // ---- Esportazione ----

  /** Righe di una tabella in ordine stabile, a lotti (keyset su ordine + id) per non caricarle tutte. */
  private async *leggiTabella(
    tx: Tx,
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio
  ): AsyncGenerator<Array<RigaSql & { dati: Record<string, unknown> }>> {
    const dove = this.condizioni(tenantId, archivioId, { tabella })
    for (let offset = 0; ; offset += LOTTO_LETTURA) {
      const lotto = await tx.$queryRaw<Array<RigaSql & { dati: Record<string, unknown> }>>`
        SELECT ${SELEZIONE}, r."dati" FROM "righe_archivio_importato" r WHERE ${dove}
        ${ORDINE} LIMIT ${LOTTO_LETTURA} OFFSET ${offset}`
      if (lotto.length === 0) return
      yield lotto
      if (lotto.length < LOTTO_LETTURA) return
    }
  }

  private async csvDi(
    tx: Tx,
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio
  ): Promise<{ csv: string; righe: number }> {
    const chiavi = await tx.$queryRaw<Array<{ k: string }>>`
      SELECT DISTINCT jsonb_object_keys(r."dati"->'campi') AS k
      FROM "righe_archivio_importato" r
      WHERE r."tenant_id" = ${tenantId}::uuid AND r."archivio_id" = ${archivioId}::uuid
        AND r."tabella" = ${tabella} AND jsonb_typeof(r."dati"->'campi') = 'object'
      ORDER BY 1`
    const colonneGrezze = chiavi.map(x => x.k)
    const conCampi = colonneGrezze.length > 0
    const intestazione = [
      ...COLONNE_STANDARD,
      ...(conCampi ? ['scarto_decodifica', ...colonneGrezze] : ['dati']),
    ]
    let csv = '\uFEFF' + rigaCsv(intestazione)
    let n = 0
    for await (const lotto of this.leggiTabella(tx, tenantId, archivioId, tabella)) {
      const righe = lotto.map(r => {
        const dati = r.dati as { campi?: Record<string, string>; scarto?: string | null }
        return [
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
        ]
      })
      csv += righe.map(rigaCsv).join('')
      n += lotto.length
    }
    return { csv, righe: n }
  }

  private async righePdf(
    tx: Tx,
    tenantId: string,
    archivioId: string,
    tabella: TabellaArchivio
  ): Promise<RigaRegistroArchivio[]> {
    const out: RigaRegistroArchivio[] = []
    for await (const lotto of this.leggiTabella(tx, tenantId, archivioId, tabella)) {
      for (const r of lotto) {
        const dec = (r.dati as { decodificato?: { annullato?: boolean } | null }).decodificato
        out.push({
          protocollo: r.protocollo,
          registro: r.registro,
          data: r.data,
          causale: r.causale,
          cer: r.cer,
          quantitaKg: r.quantita_kg === null ? null : Number(r.quantita_kg),
          controparte: r.controparte,
          annullato: dec?.annullato === true,
        })
      }
    }
    return out
  }

  async esportaPacchetto(tenantId: string, archivioId: string): Promise<FileScaricato> {
    return await nelContestoTenant(tenantId, () =>
      this.prisma.$transaction(
        async tx => {
          const archivio = await this.archivioDi(tx, tenantId, archivioId)
          const totale = await tx.rigaArchivioImportato.count({ where: { tenantId, archivioId } })
          if (totale > ESPORTAZIONE_MASSIMA_RIGHE)
            throw new PayloadTooLargeException(
              'L archivio e troppo grande per un solo pacchetto: contattare l assistenza.'
            )
          const tenant = await tx.tenant.findUniqueOrThrow({
            where: { id: tenantId },
            select: { ragioneSociale: true, partitaIva: true },
          })
          const zip = new JSZip()
          const file: Array<{ percorso: string; sha256: string; byte: number; righe?: number }> = []
          const aggiungi = (percorso: string, contenuto: Buffer, righe?: number) => {
            zip.file(percorso, contenuto)
            file.push({
              percorso,
              sha256: createHash('sha256').update(contenuto).digest('hex'),
              byte: contenuto.length,
              ...(righe !== undefined ? { righe } : {}),
            })
          }

          const presenti = await tx.rigaArchivioImportato.groupBy({
            by: ['tabella'],
            where: { tenantId, archivioId },
          })
          const tabelle = new Set(presenti.map(p => p.tabella))
          for (const { fase, tabella } of FASI_ARCHIVIO) {
            if (!tabelle.has(tabella)) continue
            const { csv, righe } = await this.csvDi(tx, tenantId, archivioId, tabella)
            aggiungi(`csv/${fase}.csv`, Buffer.from(csv, 'utf8'), righe)
          }

          for (const [tabella, titolo, prefisso] of [
            ['MOVIMENTI', `Registro cronologico anno ${archivio.anno}`, 'registro'],
            ['REN_REGISTRAZIONI', `Registrazioni RENTRI anno ${archivio.anno}`, 'registro-rentri'],
          ] as const) {
            if (!tabelle.has(tabella)) continue
            const righe = await this.righePdf(tx, tenantId, archivioId, tabella)
            const parti = Math.max(1, Math.ceil(righe.length / RIGHE_PER_PARTE))
            for (let p = 0; p < parti; p++) {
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
          const docs = await tx.documentoArchivioImportato.findMany({
            where: { tenantId, archivioId },
            orderBy: [{ tipo: 'asc' }, { nomeFile: 'asc' }],
          })
          const usati = new Set<string>()
          for (const d of docs) {
            const contenuto = Buffer.from(d.contenuto)
            if (createHash('sha256').update(contenuto).digest('hex') !== d.sha256)
              throw new Error('Documento d archivio con impronta non corrispondente')
            let percorso = `documenti/${cartelle[d.tipo] ?? 'altro'}/${d.nomeFile}`
            // Due file con lo stesso nome (contenuto diverso) non si sovrascrivono.
            if (usati.has(percorso)) percorso = `documenti/${cartelle[d.tipo] ?? 'altro'}/${d.sha256.slice(0, 8)}-${d.nomeFile}`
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
            codificaCsv: 'UTF-8 con BOM, decimali con la virgola',
            file,
          }
          zip.file('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)
          return {
            nomeFile: `archivio-${archivio.archivio}.zip`,
            mime: 'application/zip',
            contenuto: await zip.generateAsync({
              type: 'nodebuffer',
              compression: 'DEFLATE',
              // Data fissa nei file dello ZIP: due esportazioni uguali danno lo stesso contenuto.
              platform: 'UNIX',
            }),
          }
        },
        { timeout: 120_000 }
      )
    )
  }
}
