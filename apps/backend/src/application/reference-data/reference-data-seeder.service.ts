import { Injectable, Inject, OnModuleInit } from '@nestjs/common'
import { Cron, CronExpression } from '@nestjs/schedule'
import { HttpService } from '@nestjs/axios'
import { firstValueFrom } from 'rxjs'
import * as fs from 'fs'
import * as path from 'path'
import { PrismaService } from '../../infrastructure/database/prisma.service'
import { LoggerService } from '../../core/logger/logger.service'
import { segnalaErroreJob } from '../../core/monitoring/segnala-errore-job'
import { ReferenceDataConfig, REFERENCE_DATA_CONFIG, DatasetSource } from './reference-data.config'
import { parseCsv } from './csv.util'

export type ReferenceDataset =
  | 'ateco'
  | 'nazioni'
  | 'province'
  | 'comuni'
  | 'cer'
  | 'coordinateComuni'

/** Numero entro ±massimo: un campo vuoto o testuale non lo è. */
const eGradoValido = (testo: string | undefined, massimo: number) =>
  !!testo?.trim() && Math.abs(Number(testo)) <= massimo

/**
 * Popolamento automatico dei dati di riferimento (ATECO, ISTAT) da CSV
 * ufficiali. Idempotente (upsert). Si attiva:
 *  - all'avvio se le tabelle sono vuote (seedOnBootIfEmpty); quella delle coordinate anche se è a metà;
 *  - via cron mensile (refresh);
 *  - su richiesta admin (reseed).
 *
 * Robusto: se una sorgente non è configurata o irraggiungibile, il dataset viene
 * saltato con un log (non blocca l'avvio né gli altri dataset).
 *
 * NB sul formato CSV atteso (colonne, in ordine):
 *  - ateco:    [code, description]
 *  - nazioni:  [code, name, iso3?]
 *  - province: [sigla, code, name, regione]
 *  - comuni:   [code, name, provinciaSigla, codiceCatastale?, cap?]
 *  - coordinateComuni: [code, lat, lon]
 * I file ISTAT/ATECO grezzi possono richiedere una normalizzazione a monte in
 * questo ordine (o un adattatore ops). Separatore configurabile per dataset.
 */
@Injectable()
export class ReferenceDataSeederService implements OnModuleInit {
  private readonly CHUNK = 500
  private seedAvvioInCorso = false

  constructor(
    private readonly http: HttpService,
    private readonly prisma: PrismaService,
    @Inject(REFERENCE_DATA_CONFIG) private readonly config: ReferenceDataConfig,
    private readonly logger: LoggerService
  ) {
    this.logger.setContext(ReferenceDataSeederService.name)
  }

  async onModuleInit(): Promise<void> {
    if (this.config.seedOnBootIfEmpty) {
      // Best-effort: non bloccare l'avvio dell'app.
      this.seedAvvioInCorso = true
      this.seedIfEmpty()
        .finally(() => {
          this.seedAvvioInCorso = false
        })
        .then(() => this.ensureCerComplete())
        .catch(e => this.logger.warn(`Seed reference data al boot fallito: ${e.message}`))
    }
  }

  /** Vero dall'avvio finché il seed delle tabelle vuote non finisce, bene o male. */
  get inCorso(): boolean {
    return this.seedAvvioInCorso
  }

  /**
   * Auto-aggiornamento del catalogo CER al boot: se il DB ha MENO voci del CSV
   * bundled (es. catalogo storico 497 → completo 837), ri-popola via upsert
   * idempotente. Così la completezza del catalogo è riproducibile a ogni deploy
   * senza interventi manuali in produzione.
   */
  private async ensureCerComplete(): Promise<void> {
    try {
      const rows = await this.fetchRows(this.config.cer)
      if (rows.length === 0) return
      const current = await this.prisma.cERCode.count()
      if (current < rows.length) {
        await this.safe('cer', () => this.upsertCerRows(rows))
      }
    } catch (e: any) {
      this.logger.warn(`Auto-aggiornamento catalogo CER fallito: ${e.message}`)
    }
  }

  /** Cron mensile di refresh (primo del mese, 03:00). */
  @Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT)
  async scheduledRefresh(): Promise<void> {
    this.logger.info('Refresh schedulato dei dati di riferimento')
    try {
      await this.reseedAll()
    } catch (error) {
      this.logger.error('Refresh schedulato dei dati di riferimento fallito', error as Error)
      segnalaErroreJob('scheduledRefresh', error)
    }
  }

  /** Seed dei soli dataset attualmente vuoti. */
  async seedIfEmpty(): Promise<void> {
    const counts = await this.counts()
    if (counts.ateco === 0) await this.safe('ateco', () => this.seedAteco())
    if (counts.nazioni === 0) await this.safe('nazioni', () => this.seedNazioni())
    if (counts.province === 0) await this.safe('province', () => this.seedProvince())
    await this.completaComuni(counts.comuni)
    await this.completaCoordinateComuni(counts.coordinateComuni)
    if (counts.cer === 0) await this.safe('cer', () => this.seedCer())
  }

  /**
   * Comuni: si completa anche una tabella con meno righe dei codici del CSV (comuni aggiunti dopo il
   * primo seed). Le righe di codici superati restano: l'upsert non cancella.
   */
  private async completaComuni(attuali: number): Promise<void> {
    try {
      const righe = await this.fetchRows(this.config.comuni)
      if (attuali >= new Set(righe.map(r => r[0])).size) return
      await this.safe('comuni', () => this.upsertComuni(righe))
    } catch (e: any) {
      this.logger.warn(`Completamento dei comuni fallito: ${e.message}`)
    }
  }

  /** Coordinate dei comuni: anche un seed interrotto a metà si completa, al primo avvio utile. */
  private async completaCoordinateComuni(attuali: number): Promise<void> {
    try {
      const righe = await this.righeCoordinateComuni()
      if (attuali >= new Set(righe.map(r => r[0])).size) return
      await this.safe('coordinateComuni', () => this.upsertCoordinateComuni(righe))
    } catch (e) {
      const errore = e instanceof Error ? e : new Error(String(e))
      this.logger.error(`Seed reference data 'coordinateComuni' fallito: ${errore.message}`)
      segnalaErroreJob('seedDatiDiRiferimento', errore, { dataset: 'coordinateComuni' })
    }
  }

  /** Reseed di tutti i dataset (o di uno solo). */
  async reseedAll(dataset?: ReferenceDataset): Promise<void> {
    if (!dataset || dataset === 'ateco') await this.safe('ateco', () => this.seedAteco())
    if (!dataset || dataset === 'nazioni') await this.safe('nazioni', () => this.seedNazioni())
    if (!dataset || dataset === 'province') await this.safe('province', () => this.seedProvince())
    if (!dataset || dataset === 'comuni') await this.safe('comuni', () => this.seedComuni())
    if (!dataset || dataset === 'coordinateComuni') {
      await this.safe('coordinateComuni', () => this.seedCoordinateComuni())
    }
    if (!dataset || dataset === 'cer') await this.safe('cer', () => this.seedCer())
  }

  async counts() {
    const [ateco, nazioni, province, comuni, cer, coordinateComuni] = await Promise.all([
      this.prisma.atecoCode.count(),
      this.prisma.istatNazione.count(),
      this.prisma.istatProvincia.count(),
      this.prisma.istatComune.count(),
      this.prisma.cERCode.count(),
      this.prisma.coordinateComune.count(),
    ])
    return { ateco, nazioni, province, comuni, cer, coordinateComuni }
  }

  /** Seed del catalogo CER/EER dal CSV bundled (code,description,isPericoloso,category,subcategory). */
  async seedCer(): Promise<number> {
    const rows = await this.fetchRows(this.config.cer)
    return this.upsertCerRows(rows)
  }

  private async upsertCerRows(rows: string[][]): Promise<number> {
    return this.upsertChunked(rows, r =>
      r[0]
        ? this.prisma.cERCode.upsert({
            where: { code: r[0] },
            create: {
              code: r[0],
              description: r[1] || '',
              isPericoloso: String(r[2]).toLowerCase() === 'true' || r[0].includes('*'),
              category: r[3] || r[0].slice(0, 2),
              subcategory: r[4] || '',
            },
            update: {
              description: r[1] || '',
              isPericoloso: String(r[2]).toLowerCase() === 'true' || r[0].includes('*'),
              category: r[3] || r[0].slice(0, 2),
              subcategory: r[4] || '',
            },
          })
        : null
    )
  }

  // --- Seeders per dataset ---

  async seedAteco(): Promise<number> {
    const rows = await this.fetchRows(this.config.ateco)
    return this.upsertChunked(rows, r =>
      r[0]
        ? this.prisma.atecoCode.upsert({
            where: { code: r[0] },
            create: { code: r[0], description: r[1] || '' },
            update: { description: r[1] || '' },
          })
        : null
    )
  }

  async seedNazioni(): Promise<number> {
    const rows = await this.fetchRows(this.config.nazioni)
    return this.upsertChunked(rows, r =>
      r[0]
        ? this.prisma.istatNazione.upsert({
            where: { code: r[0] },
            create: { code: r[0], name: r[1] || '', iso3: r[2] || null },
            update: { name: r[1] || '', iso3: r[2] || null },
          })
        : null
    )
  }

  async seedProvince(): Promise<number> {
    const rows = await this.fetchRows(this.config.province)
    return this.upsertChunked(rows, r =>
      r[0]
        ? this.prisma.istatProvincia.upsert({
            where: { sigla: r[0].toUpperCase() },
            create: {
              sigla: r[0].toUpperCase(),
              code: r[1] || '',
              name: r[2] || '',
              regione: r[3] || '',
            },
            update: { code: r[1] || '', name: r[2] || '', regione: r[3] || '' },
          })
        : null
    )
  }

  async seedComuni(): Promise<number> {
    return this.upsertComuni(await this.fetchRows(this.config.comuni))
  }

  private upsertComuni(rows: string[][]): Promise<number> {
    return this.upsertChunked(rows, r =>
      r[0]
        ? this.prisma.istatComune.upsert({
            where: { code: r[0] },
            create: {
              code: r[0],
              name: r[1] || '',
              provinciaSigla: (r[2] || '').toUpperCase(),
              codiceCatastale: r[3] || null,
              cap: r[4] || null,
            },
            update: {
              name: r[1] || '',
              provinciaSigla: (r[2] || '').toUpperCase(),
              codiceCatastale: r[3] || null,
              cap: r[4] || null,
            },
          })
        : null
    )
  }

  /** Centro di ogni comune; le righe con coordinate non valide si scartano. */
  async seedCoordinateComuni(): Promise<number> {
    return this.upsertCoordinateComuni(await this.righeCoordinateComuni())
  }

  private async righeCoordinateComuni(): Promise<string[][]> {
    const rows = await this.fetchRows(this.config.coordinateComuni)
    const valide = rows.filter(r => r[0] && eGradoValido(r[1], 90) && eGradoValido(r[2], 180))
    if (valide.length < rows.length) {
      this.logger.warn(
        `Coordinate dei comuni: ${rows.length - valide.length} righe scartate perché non valide`
      )
    }
    return valide
  }

  private upsertCoordinateComuni(righe: string[][]): Promise<number> {
    return this.upsertChunked(righe, r => {
      const valori = { latitudine: r[1], longitudine: r[2], fonte: 'wikidata-cc0' }
      return this.prisma.coordinateComune.upsert({
        where: { codiceIstat: r[0] },
        create: { codiceIstat: r[0], ...valori },
        update: valori,
      })
    })
  }

  // --- Helpers ---

  /**
   * Ottiene le righe CSV di un dataset. Priorita': URL (se configurato), poi
   * file bundled in `prisma/reference-data/` (fallback offline deterministico).
   * [] se nessuna sorgente disponibile.
   */
  private async fetchRows(source: DatasetSource): Promise<string[][]> {
    let raw: string | null = null
    if (source.url) {
      const response = await firstValueFrom(
        this.http.get(source.url, { responseType: 'text', timeout: 60000 })
      )
      raw = String(response.data)
    } else if (source.localFile) {
      const filePath = path.resolve(process.cwd(), 'prisma', 'reference-data', source.localFile)
      if (fs.existsSync(filePath)) {
        raw = fs.readFileSync(filePath, 'utf8')
      } else {
        this.logger.warn(`Reference data: file bundled non trovato (${filePath})`)
      }
    }
    if (raw === null) {
      this.logger.warn('Sorgente reference data non configurata: dataset saltato')
      return []
    }
    const rows = parseCsv(raw, source.separator)
    return source.hasHeader ? rows.slice(1) : rows
  }

  /** Upsert a blocchi; ritorna il numero di righe processate. */
  private async upsertChunked(
    rows: string[][],
    op: (row: string[]) => Promise<unknown> | null
  ): Promise<number> {
    let processed = 0
    for (let i = 0; i < rows.length; i += this.CHUNK) {
      const chunk = rows.slice(i, i + this.CHUNK)
      const ops = chunk.map(op).filter((p): p is Promise<unknown> => p !== null)
      await Promise.all(ops)
      processed += ops.length
    }
    return processed
  }

  /** Esegue un seed isolando gli errori per dataset. */
  private async safe(name: string, fn: () => Promise<number>): Promise<void> {
    try {
      const n = await fn()
      this.logger.info(`Reference data '${name}': ${n} righe popolate`)
    } catch (e: any) {
      this.logger.error(`Seed reference data '${name}' fallito: ${e.message}`)
      segnalaErroreJob('seedDatiDiRiferimento', e, { dataset: name })
    }
  }
}
