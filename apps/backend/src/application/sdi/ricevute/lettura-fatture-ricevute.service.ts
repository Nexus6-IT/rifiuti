// Consultazione delle fatture ricevute (4.5p): elenco, dettaglio, scarichi e arrivi scartati. Solo
// letture, nel contesto dell'azienda (RLS) e sempre con `tenant_id` esplicito. Un id di un'altra
// azienda risponde come un id inesistente.
import { Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { apriFileFattura } from '../../../infrastructure/fatturapa/ricevute/apri-file-fattura'
import {
  estraiAllegato,
  type AllegatoLetto,
} from '../../../infrastructure/fatturapa/ricevute/leggi-fattura-pa'
import { PrismaService } from '../../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../../pese/nel-contesto-tenant'
import { renderDettaglioFatturaRicevuta, type DatiFatturaRicevuta } from './dettaglio-html'

export interface FatturaRicevutaRiga {
  id: string
  cedente: string
  cedenteId: string
  tipoDocumento: string
  numero: string
  /** aaaa-mm-gg */
  data: string
  totale: string
  divisa: string
  daProvider: boolean
  daCaricamento: boolean
  firmato: boolean
  nAllegati: number
  arrivataIl: string
}

export interface FatturaRicevutaDettaglio extends FatturaRicevutaRiga {
  nomeFile: string
  caricataDa: string | null
  allegati: AllegatoLetto[]
}

export interface ArrivoScartato {
  id: string
  ricevutoIl: string
  provider: string
  nomeFile: string | null
  motivo: string
}

export interface Paginazione {
  pagina: number
  perPagina: number
}

export interface FiltriFattureRicevute extends Paginazione {
  q?: string
  tipo?: string
  /** aaaa-mm-gg */
  dal?: string
  al?: string
  origine?: 'PROVIDER' | 'CARICAMENTO'
}

export interface FileDaScaricare {
  nomeFile: string
  contenuto: Buffer
}

interface RigaFattura {
  id: string
  cedente: string
  cedente_id: string
  tipo_documento: string
  numero: string
  data: string
  totale: string
  divisa: string
  da_provider: boolean
  da_caricamento: boolean
  firmato: boolean
  n_allegati: number
  created_at: Date
}

interface RigaDettaglio extends RigaFattura {
  nome_file: string
  caricata_da: string | null
  dati: DatiFatturaRicevuta & { allegati?: AllegatoLetto[] }
}

const PREFISSO_SCARTATA = 'SCARTATA:'
/** Nome assegnato al file per lo SDI: paese, id di chi trasmette, progressivo. Unico per file. */
const NOME_FILE_SDI = '^[A-Z]{2}[A-Za-z0-9]{2,28}_[A-Za-z0-9]{1,5}[.][xX][mM][lL]([.][pP]7[mM])?$'
/** Dal nome SDI, la parte che non cambia se il file e' firmato o no. */
const ESTENSIONE_FATTURA = '[.][xX][mM][lL]([.][pP]7[mM])?$'

const COLONNE = Prisma.sql`
  f.id::text AS id, f.cedente_denominazione AS cedente, f.cedente_id, f.tipo_documento, f.numero,
  to_char(f.data, 'YYYY-MM-DD') AS data, f.totale::text AS totale, f.divisa::text AS divisa,
  f.da_provider, f.da_caricamento, o.firmato, f.created_at,
  CASE WHEN jsonb_typeof(f.dati->'allegati') = 'array'
       THEN jsonb_array_length(f.dati->'allegati') ELSE 0 END AS n_allegati`

const DA = Prisma.sql`
  FROM "fatture_ricevute" f
  JOIN "file_fatture_ricevute" o ON o.id = f.file_id AND o.tenant_id = f.tenant_id`

const riga = (r: RigaFattura): FatturaRicevutaRiga => ({
  id: r.id,
  cedente: r.cedente,
  cedenteId: r.cedente_id,
  tipoDocumento: r.tipo_documento,
  numero: r.numero,
  data: r.data,
  totale: r.totale,
  divisa: r.divisa,
  daProvider: r.da_provider,
  daCaricamento: r.da_caricamento,
  firmato: r.firmato,
  nAllegati: r.n_allegati,
  arrivataIl: r.created_at.toISOString(),
})

const nonTrovata = (): NotFoundException =>
  new NotFoundException({
    message: 'Fattura ricevuta non trovata',
    error: 'FATTURA_RICEVUTA_NON_TROVATA',
  })

export const allegatoNonTrovato = (): NotFoundException =>
  new NotFoundException({ message: 'Allegato non trovato', error: 'ALLEGATO_NON_TROVATO' })

function condizioni(tenantId: string, f: FiltriFattureRicevute): Prisma.Sql {
  const tutte = [Prisma.sql`f.tenant_id = ${tenantId}::uuid`]
  // Postgres rifiuta il NUL; `%`, `_` e `\` si cercano alla lettera.
  const q = f.q?.split('\u0000').join('').trim()
  if (q) {
    const contiene = `%${q.replace(/[\\%_]/g, '\\$&')}%`
    tutte.push(Prisma.sql`(f.cedente_denominazione ILIKE ${contiene}
      OR f.numero ILIKE ${contiene} OR f.cedente_id ILIKE ${contiene})`)
  }
  if (f.tipo) tutte.push(Prisma.sql`f.tipo_documento = ${f.tipo}`)
  if (f.dal) tutte.push(Prisma.sql`f.data >= ${f.dal}::date`)
  if (f.al) tutte.push(Prisma.sql`f.data <= ${f.al}::date`)
  if (f.origine === 'PROVIDER') tutte.push(Prisma.sql`f.da_provider`)
  if (f.origine === 'CARICAMENTO') tutte.push(Prisma.sql`f.da_caricamento`)
  return Prisma.join(tutte, ' AND ')
}

const salto = (p: Paginazione): number => (p.pagina - 1) * p.perPagina

@Injectable()
export class LetturaFattureRicevuteService {
  constructor(private readonly prisma: PrismaService) {}

  elenco(
    tenantId: string,
    filtri: FiltriFattureRicevute
  ): Promise<{ elementi: FatturaRicevutaRiga[]; totale: number }> {
    return nelContestoTenant(tenantId, async () => {
      const dove = condizioni(tenantId, filtri)
      const righe = await this.prisma.$queryRaw<RigaFattura[]>`
        SELECT ${COLONNE} ${DA} WHERE ${dove}
         ORDER BY f.data DESC, f.id
         LIMIT ${filtri.perPagina} OFFSET ${salto(filtri)}`
      const [{ totale }] = await this.prisma.$queryRaw<{ totale: number }[]>`
        SELECT count(*)::int AS totale FROM "fatture_ricevute" f WHERE ${dove}`
      return { elementi: righe.map(riga), totale }
    })
  }

  async dettaglio(tenantId: string, id: string): Promise<FatturaRicevutaDettaglio> {
    return this.completo(await this.leggi(tenantId, id))
  }

  async html(tenantId: string, id: string): Promise<string> {
    const r = await this.leggi(tenantId, id)
    return renderDettaglioFatturaRicevuta({ ...this.completo(r), dati: r.dati })
  }

  originale(tenantId: string, id: string): Promise<FileDaScaricare> {
    return nelContestoTenant(tenantId, async () => {
      const [r] = await this.prisma.$queryRaw<{ nome_file: string; contenuto: Buffer }[]>`
        SELECT o.nome_file, o.contenuto ${DA}
         WHERE f.tenant_id = ${tenantId}::uuid AND f.id = ${id}::uuid`
      if (!r) throw nonTrovata()
      return { nomeFile: r.nome_file, contenuto: Buffer.from(r.contenuto) }
    })
  }

  /** L'allegato non si conserva a parte: si rilegge dall'originale. */
  async allegato(tenantId: string, id: string, indice: number): Promise<FileDaScaricare> {
    const elencati = await nelContestoTenant(tenantId, async () => {
      const [r] = await this.prisma.$queryRaw<{ indice_body: number; presente: boolean }[]>`
        SELECT indice_body, (dati->'allegati'->${indice}::int) IS NOT NULL AS presente
          FROM "fatture_ricevute"
         WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`
      return r
    })
    if (!elencati) throw nonTrovata()
    if (!elencati.presente) throw allegatoNonTrovato()

    const originale = await this.originale(tenantId, id)
    const aperto = apriFileFattura(originale.nomeFile, originale.contenuto)
    const allegato = aperto.ok ? estraiAllegato(aperto.xml, elencati.indice_body, indice) : null
    if (!allegato) throw allegatoNonTrovato()
    return { nomeFile: allegato.nome, contenuto: allegato.contenuto }
  }

  scartate(
    tenantId: string,
    pagina: Paginazione
  ): Promise<{ elementi: ArrivoScartato[]; totale: number }> {
    return nelContestoTenant(tenantId, async () => {
      // Se la fattura e' poi entrata con un altro evento, l'arrivo scartato non va piu' segnalato. Lo
      // stesso id in un altro ambiente e' un'altra fattura (gli eventi vecchi non lo riportano).
      // Un caricamento a mano si riconosce dal nome SDI del file; un nome qualsiasi non prova nulla.
      const dove = Prisma.sql`e.tenant_id = ${tenantId}::uuid
        AND e.esito_elaborazione LIKE ${`${PREFISSO_SCARTATA}%`}
        AND NOT EXISTS (
          SELECT 1 FROM "eventi_sdi_ricevuti" b
          WHERE b.tenant_id = e.tenant_id AND b.provider = e.provider
            AND b.corpo->>'tipoEvento' = 'FATTURA_RICEVUTA'
            AND b.esito_elaborazione IN ('ARCHIVIATA', 'GIA_PRESENTE')
            AND left(b.corpo->>'idFatturaProvider', 200) = left(e.corpo->>'idFatturaProvider', 200)
            AND b.corpo->>'idFatturaProvider' = e.corpo->>'idFatturaProvider'
            AND coalesce(b.corpo->>'ambiente' = e.corpo->>'ambiente', true))
        AND NOT EXISTS (
          SELECT 1 FROM "file_fatture_ricevute" c
          WHERE c.tenant_id = e.tenant_id AND c.origine = 'CARICAMENTO'
            AND e.corpo->>'nomeFile' ~ ${NOME_FILE_SDI} AND c.nome_file ~ ${NOME_FILE_SDI}
            AND regexp_replace(c.nome_file, ${ESTENSIONE_FATTURA}, '')
              = regexp_replace(e.corpo->>'nomeFile', ${ESTENSIONE_FATTURA}, ''))`
      const righe = await this.prisma.$queryRaw<
        {
          id: string
          ricevuto_il: Date
          provider: string
          nome_file: string | null
          esito: string
        }[]
      >`
        SELECT id::text AS id, ricevuto_il, provider, corpo->>'nomeFile' AS nome_file,
               esito_elaborazione AS esito
          FROM "eventi_sdi_ricevuti" e WHERE ${dove}
         ORDER BY ricevuto_il DESC, id
         LIMIT ${pagina.perPagina} OFFSET ${salto(pagina)}`
      const [{ totale }] = await this.prisma.$queryRaw<{ totale: number }[]>`
        SELECT count(*)::int AS totale FROM "eventi_sdi_ricevuti" e WHERE ${dove}`
      return {
        elementi: righe.map(r => ({
          id: r.id,
          ricevutoIl: r.ricevuto_il.toISOString(),
          provider: r.provider,
          nomeFile: r.nome_file,
          motivo: r.esito.slice(PREFISSO_SCARTATA.length),
        })),
        totale,
      }
    })
  }

  private leggi(tenantId: string, id: string): Promise<RigaDettaglio> {
    return nelContestoTenant(tenantId, async () => {
      const [r] = await this.prisma.$queryRaw<RigaDettaglio[]>`
        SELECT ${COLONNE}, o.nome_file, f.caricata_da::text AS caricata_da, f.dati ${DA}
         WHERE f.tenant_id = ${tenantId}::uuid AND f.id = ${id}::uuid`
      if (!r) throw nonTrovata()
      return r
    })
  }

  private completo(r: RigaDettaglio): FatturaRicevutaDettaglio {
    return {
      ...riga(r),
      nomeFile: r.nome_file,
      caricataDa: r.caricata_da,
      allegati: r.dati.allegati ?? [],
    }
  }
}
