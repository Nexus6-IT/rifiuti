/**
 * Lettura della conservazione (C7, §4.8): elenco, dettaglio, download dell'indice e del rapporto, riepilogo.
 * Azienda sempre quella selezionata, ogni query sotto RLS (`nelContestoTenant`). Nessuna risposta
 * contiene i byte dei documenti: l'elenco e il dettaglio escludono le colonne `indice` e `rapporto`, che si
 * leggono solo dai due download, dopo il controllo dell'impronta salvata. Nei log nulla (nessun log qui).
 */
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import {
  STATI_PACCHETTO,
  TIPI_DOCUMENTO_CONSERVAZIONE,
  type AmbienteConservazione,
  type StatoPacchetto,
  type TipoDocumentoConservazione,
} from '../../domain/conservazione/codici'
import { sha256Hex } from '../../domain/conservazione/impronte'
import { PrismaService } from '../../infrastructure/persistence/prisma.service'
import { nelContestoTenant } from '../pese/nel-contesto-tenant'

export const DIMENSIONE_PAGINA_PREDEFINITA = 50
export const DIMENSIONE_PAGINA_MASSIMA = 100

export interface FiltriPacchetti {
  tipo?: TipoDocumentoConservazione
  stato?: StatoPacchetto
  ambiente?: AmbienteConservazione
  /** `AAAA-MM-GG`: il periodo del pacchetto finisce non prima di questo giorno. */
  da?: string
  /** `AAAA-MM-GG`: il periodo del pacchetto inizia non dopo questo giorno. */
  a?: string
  pagina?: number
  dimensione?: number
}

/** Riga dell'elenco: nessun byte. */
export interface PacchettoRiga {
  id: string
  ambiente: AmbienteConservazione
  tipo: TipoDocumentoConservazione
  chiaveNaturale: string
  versione: number
  sostituisceId: string | null
  /** Esiste una versione successiva (Riprova o preparazione dopo un annullo): «Riprova» e «Annulla» non hanno piu' senso. */
  sostituito: boolean
  periodoDa: string
  periodoA: string
  scadenzaVersamento: string | null
  stato: StatoPacchetto
  motivoAnnullamento: string | null
  numeroDocumenti: number
  dimensioneByte: number
  tentativi: number
  prossimoTentativoIl: Date | null
  ultimoErroreCodice: string | null
  ultimoErroreMessaggio: string | null
  idVersamento: string | null
  rapportoPresente: boolean
  rapportoCorrisponde: boolean | null
  presoInCaricoIl: Date | null
  rapportoRicevutoIl: Date | null
  createdAt: Date
  updatedAt: Date
}

export interface ListaPacchetti {
  elementi: PacchettoRiga[]
  totale: number
  pagina: number
  dimensione: number
}

export interface DocumentoPacchettoVista {
  ordine: number
  nomeFile: string
  tipoMime: string
  dimensione: number
  sha256: string
  metadati: Record<string, string>
}

export interface EventoPacchettoVista {
  id: string
  tipo: string
  statoDa: StatoPacchetto | null
  statoA: StatoPacchetto | null
  codice: string | null
  messaggio: string | null
  utenteId: string | null
  creatoIl: Date
}

export interface PacchettoDettaglio extends PacchettoRiga {
  conservatore: string
  idArchivio: string
  indiceSha256: string
  rapportoSha256: string | null
  rapportoTipoMime: string | null
  rapportoFirmato: boolean | null
  creatoDa: string | null
  documenti: DocumentoPacchettoVista[]
  eventi: EventoPacchettoVista[]
}

export interface FileScaricabile {
  nomeFile: string
  tipoMime: string
  contenuto: Buffer
}

export interface RiepilogoConservazione {
  /** Ambiente corrente della configurazione: i conteggi e la scadenza valgono solo per questo; null senza configurazione. */
  ambiente: AmbienteConservazione | null
  totale: number
  perStato: Record<StatoPacchetto, number>
  perTipo: Record<TipoDocumentoConservazione, Record<StatoPacchetto, number>>
  /** Il registro ancora da versare (o da rifare) con la scadenza piu' vicina; null se non ce n'e'. */
  prossimaScadenzaRegistro: { pacchettoId: string; chiaveNaturale: string; scadenza: string } | null
}

interface RigaElenco {
  id: string
  ambiente: string
  tipo: string
  chiave_naturale: string
  versione: number
  sostituisce_id: string | null
  sostituito: boolean
  periodo_da: string
  periodo_a: string
  scadenza_versamento: string | null
  stato: string
  motivo_annullamento: string | null
  numero_documenti: number
  dimensione_byte: string
  tentativi: number
  prossimo_tentativo_il: Date | null
  ultimo_errore_codice: string | null
  ultimo_errore_messaggio: string | null
  id_versamento: string | null
  rapporto_presente: boolean
  rapporto_corrisponde: boolean | null
  preso_in_carico_il: Date | null
  rapporto_ricevuto_il: Date | null
  created_at: Date
  updated_at: Date
}

interface RigaDettaglio extends RigaElenco {
  conservatore: string
  id_archivio: string
  indice_sha256: string
  rapporto_sha256: string | null
  rapporto_tipo_mime: string | null
  rapporto_firmato: boolean | null
  creato_da: string | null
}

/** Colonne comuni a elenco e dettaglio: mai `indice` ne' `rapporto`. */
const COLONNE_ELENCO = Prisma.sql`
  p.id::text AS id, p.ambiente, p.tipo_documento::text AS tipo, p.chiave_naturale, p.versione,
  p.sostituisce_id::text AS sostituisce_id,
  EXISTS (SELECT 1 FROM pacchetti_conservazione s
          WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id) AS sostituito,
  p.periodo_da::text AS periodo_da, p.periodo_a::text AS periodo_a,
  p.scadenza_versamento::text AS scadenza_versamento, p.stato::text AS stato, p.motivo_annullamento,
  p.numero_documenti, p.dimensione_byte::text AS dimensione_byte, p.tentativi, p.prossimo_tentativo_il,
  p.ultimo_errore_codice, p.ultimo_errore_messaggio, p.id_versamento,
  (p.rapporto IS NOT NULL) AS rapporto_presente, p.rapporto_corrisponde, p.preso_in_carico_il,
  p.rapporto_ricevuto_il, p.created_at, p.updated_at`

function riga(r: RigaElenco): PacchettoRiga {
  return {
    id: r.id,
    ambiente: r.ambiente as AmbienteConservazione,
    tipo: r.tipo as TipoDocumentoConservazione,
    chiaveNaturale: r.chiave_naturale,
    versione: r.versione,
    sostituisceId: r.sostituisce_id,
    sostituito: r.sostituito,
    periodoDa: r.periodo_da,
    periodoA: r.periodo_a,
    scadenzaVersamento: r.scadenza_versamento,
    stato: r.stato as StatoPacchetto,
    motivoAnnullamento: r.motivo_annullamento,
    numeroDocumenti: r.numero_documenti,
    dimensioneByte: Number(r.dimensione_byte),
    tentativi: r.tentativi,
    prossimoTentativoIl: r.prossimo_tentativo_il,
    ultimoErroreCodice: r.ultimo_errore_codice,
    ultimoErroreMessaggio: r.ultimo_errore_messaggio,
    idVersamento: r.id_versamento,
    rapportoPresente: r.rapporto_presente,
    rapportoCorrisponde: r.rapporto_corrisponde,
    presoInCaricoIl: r.preso_in_carico_il,
    rapportoRicevutoIl: r.rapporto_ricevuto_il,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

const nonTrovato = () =>
  new NotFoundException({ message: 'Pacchetto non trovato.', error: 'PACCHETTO_NON_TROVATO' })

function dataValida(valore: string | undefined, campo: string): void {
  if (valore === undefined) return
  const d = new Date(`${valore}T00:00:00.000Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== valore) {
    throw new BadRequestException({
      message: `${campo}: data non valida.`,
      error: 'DATA_NON_VALIDA',
    })
  }
}

/** Tipi MIME che il rapporto puo' dichiarare; qualunque altro valore del conservatore diventa octet-stream (B5). */
const MIME_RAPPORTO = [
  'application/xml',
  'text/xml',
  'application/pdf',
  'application/pkcs7-mime',
  'application/json',
] as const

export function tipoMimeRapporto(dichiarato: string | null): string {
  const base = (dichiarato ?? '').toLowerCase().split(';')[0].trim()
  return (MIME_RAPPORTO as readonly string[]).includes(base) ? base : 'application/octet-stream'
}

/** Estensione del nome del rapporto dal tipo MIME (solo per il nome del file scaricato). */
function estensione(tipoMime: string): string {
  const m = tipoMime.toLowerCase().split(';')[0].trim()
  if (m.endsWith('/xml') || m.endsWith('+xml')) return 'xml'
  if (m === 'application/pdf') return 'pdf'
  if (m === 'application/json') return 'json'
  if (m.startsWith('text/')) return 'txt'
  if (m === 'application/pkcs7-mime' || m === 'application/pkcs7-signature') return 'p7m'
  return 'bin'
}

@Injectable()
export class LetturaConservazioneService {
  constructor(private readonly prisma: PrismaService) {}

  /** Elenco con filtri e paginazione: una query (due oltre l'ultima pagina), qualunque sia il numero di pacchetti. */
  async lista(tenantId: string, filtri: FiltriPacchetti = {}): Promise<ListaPacchetti> {
    dataValida(filtri.da, 'da')
    dataValida(filtri.a, 'a')
    const pagina = Math.max(1, Math.floor(filtri.pagina ?? 1))
    const dimensione = Math.min(
      DIMENSIONE_PAGINA_MASSIMA,
      Math.max(1, Math.floor(filtri.dimensione ?? DIMENSIONE_PAGINA_PREDEFINITA))
    )
    const condizioni: Prisma.Sql[] = [Prisma.sql`p.tenant_id = ${tenantId}::uuid`]
    if (filtri.tipo) condizioni.push(Prisma.sql`p.tipo_documento::text = ${filtri.tipo}`)
    if (filtri.ambiente) condizioni.push(Prisma.sql`p.ambiente = ${filtri.ambiente}`)
    if (filtri.stato) condizioni.push(Prisma.sql`p.stato::text = ${filtri.stato}`)
    if (filtri.da) condizioni.push(Prisma.sql`p.periodo_a >= ${filtri.da}::date`)
    if (filtri.a) condizioni.push(Prisma.sql`p.periodo_da <= ${filtri.a}::date`)
    const dove = Prisma.join(condizioni, ' AND ')

    return await nelContestoTenant(tenantId, async () => {
      // Una sola query: il totale viene dallo stesso snapshot della pagina (`count(*) OVER ()`).
      const righe = await this.prisma.$queryRaw<(RigaElenco & { totale: number })[]>`
        SELECT ${COLONNE_ELENCO}, (count(*) OVER ())::int AS totale
        FROM pacchetti_conservazione p
        WHERE ${dove}
        ORDER BY p.periodo_a DESC, p.created_at DESC, p.id
        LIMIT ${dimensione} OFFSET ${(pagina - 1) * dimensione}`
      let totale = righe[0]?.totale ?? 0
      if (righe.length === 0 && pagina > 1) {
        // Pagina oltre la fine: il totale non e' nelle righe, serve il conteggio.
        const [c] = await this.prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pacchetti_conservazione p WHERE ${dove}`
        totale = c?.n ?? 0
      }
      return { elementi: righe.map(riga), totale, pagina, dimensione }
    })
  }

  /** Pacchetto con i suoi documenti (senza byte) e la cronologia degli eventi, in ordine. */
  async dettaglio(tenantId: string, id: string): Promise<PacchettoDettaglio> {
    return await nelContestoTenant(tenantId, async () => {
      const [p] = await this.prisma.$queryRaw<RigaDettaglio[]>`
        SELECT ${COLONNE_ELENCO}, p.conservatore, p.id_archivio, p.indice_sha256,
               p.rapporto_sha256, p.rapporto_tipo_mime, p.rapporto_firmato, p.creato_da::text AS creato_da
        FROM pacchetti_conservazione p
        WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${id}::uuid`
      if (!p) throw nonTrovato()
      const documenti = await this.prisma.$queryRaw<
        {
          ordine: number
          nome_file: string
          tipo_mime: string
          dimensione: string
          sha256: string
          metadati: unknown
        }[]
      >`
        SELECT d.ordine, d.nome_file, d.tipo_mime, d.dimensione::text AS dimensione, d.sha256, d.metadati
        FROM documenti_pacchetto_conservazione d
        WHERE d.tenant_id = ${tenantId}::uuid AND d.pacchetto_id = ${id}::uuid
        ORDER BY d.ordine`
      const eventi = await this.prisma.$queryRaw<
        {
          id: string
          tipo: string
          stato_da: string | null
          stato_a: string | null
          codice: string | null
          messaggio: string | null
          utente_id: string | null
          creato_il: Date
        }[]
      >`
        SELECT e.id::text AS id, e.tipo, e.stato_da::text AS stato_da, e.stato_a::text AS stato_a, e.codice,
               e.messaggio, e.utente_id::text AS utente_id, e.creato_il
        FROM eventi_pacchetto_conservazione e
        WHERE e.tenant_id = ${tenantId}::uuid AND e.pacchetto_id = ${id}::uuid
        ORDER BY e.ordine`
      return {
        ...riga(p),
        conservatore: p.conservatore,
        idArchivio: p.id_archivio,
        indiceSha256: p.indice_sha256,
        rapportoSha256: p.rapporto_sha256,
        rapportoTipoMime: p.rapporto_tipo_mime,
        rapportoFirmato: p.rapporto_firmato,
        creatoDa: p.creato_da,
        documenti: documenti.map(d => ({
          ordine: d.ordine,
          nomeFile: d.nome_file,
          tipoMime: d.tipo_mime,
          dimensione: Number(d.dimensione),
          sha256: d.sha256,
          metadati: soloStringhe(d.metadati),
        })),
        eventi: eventi.map(e => ({
          id: e.id,
          tipo: e.tipo,
          statoDa: e.stato_da as StatoPacchetto | null,
          statoA: e.stato_a as StatoPacchetto | null,
          codice: e.codice,
          messaggio: e.messaggio,
          utenteId: e.utente_id,
          creatoIl: e.creato_il,
        })),
      }
    })
  }

  /** XML dell'indice, controllato contro l'impronta salvata. */
  async indice(tenantId: string, id: string): Promise<FileScaricabile> {
    return await nelContestoTenant(tenantId, async () => {
      const [p] = await this.prisma.$queryRaw<
        { indice: Buffer; indice_sha256: string; chiave: string; versione: number }[]
      >`
        SELECT p.indice, p.indice_sha256, p.id::text AS chiave, p.versione
        FROM pacchetti_conservazione p
        WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${id}::uuid`
      if (!p) throw nonTrovato()
      const contenuto = Buffer.from(p.indice)
      if (sha256Hex(contenuto) !== p.indice_sha256.toLowerCase()) {
        throw new InternalServerErrorException({
          message: "L'impronta dell'indice non corrisponde ai suoi byte.",
          error: 'INDICE_ALTERATO',
        })
      }
      return {
        nomeFile: `indice-${p.chiave}-v${p.versione}.xml`,
        tipoMime: 'application/xml; charset=utf-8',
        contenuto,
      }
    })
  }

  /** Rapporto di versamento del conservatore; 404 `RAPPORTO_ASSENTE` se non e' ancora arrivato. */
  async rapporto(tenantId: string, id: string): Promise<FileScaricabile> {
    return await nelContestoTenant(tenantId, async () => {
      const [p] = await this.prisma.$queryRaw<
        {
          rapporto: Buffer | null
          rapporto_sha256: string | null
          rapporto_tipo_mime: string | null
          versione: number
        }[]
      >`
        SELECT p.rapporto, p.rapporto_sha256, p.rapporto_tipo_mime, p.versione
        FROM pacchetti_conservazione p
        WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${id}::uuid`
      if (!p) throw nonTrovato()
      if (p.rapporto === null) {
        throw new NotFoundException({
          message: 'Il rapporto di versamento non e` ancora arrivato.',
          error: 'RAPPORTO_ASSENTE',
        })
      }
      const contenuto = Buffer.from(p.rapporto)
      if (sha256Hex(contenuto) !== (p.rapporto_sha256 ?? '').toLowerCase()) {
        throw new InternalServerErrorException({
          message: "L'impronta del rapporto non corrisponde ai suoi byte.",
          error: 'RAPPORTO_ALTERATO',
        })
      }
      const tipoMime = tipoMimeRapporto(p.rapporto_tipo_mime)
      return {
        nomeFile: `rapporto-${id}-v${p.versione}.${estensione(tipoMime)}`,
        tipoMime,
        contenuto,
      }
    })
  }

  /**
   * Conteggi per stato e tipo e prossima scadenza del registro, SOLO per l'ambiente corrente della configurazione
   * (R2-M1: i pacchetti di un altro ambiente non sono la situazione di oggi). La scadenza e' quella del registro
   * ancora in corso (DA_VERSARE, IN_VERSAMENTO, INCERTO) e senza versione successiva: un RIFIUTATO, un in errore o un
   * ANNULLATO non definiscono la prossima scadenza.
   */
  async riepilogo(tenantId: string): Promise<RiepilogoConservazione> {
    return await nelContestoTenant(tenantId, async () => {
      const [config] = await this.prisma.$queryRaw<{ ambiente: string }[]>`
        SELECT ambiente FROM configurazioni_conservazione WHERE tenant_id = ${tenantId}::uuid`
      const ambiente = (config?.ambiente ?? null) as AmbienteConservazione | null
      const vuotoStati = () =>
        Object.fromEntries(STATI_PACCHETTO.map(s => [s, 0])) as Record<StatoPacchetto, number>
      const perStato = vuotoStati()
      const perTipo = Object.fromEntries(
        TIPI_DOCUMENTO_CONSERVAZIONE.map(t => [t, vuotoStati()])
      ) as Record<TipoDocumentoConservazione, Record<StatoPacchetto, number>>
      if (ambiente === null) {
        return { ambiente, totale: 0, perStato, perTipo, prossimaScadenzaRegistro: null }
      }
      const conteggi = await this.prisma.$queryRaw<{ tipo: string; stato: string; n: number }[]>`
        SELECT tipo_documento::text AS tipo, stato::text AS stato, count(*)::int AS n
        FROM pacchetti_conservazione
        WHERE tenant_id = ${tenantId}::uuid AND ambiente = ${ambiente}
        GROUP BY 1, 2`
      const [scadenza] = await this.prisma.$queryRaw<
        { id: string; chiave_naturale: string; scadenza: string }[]
      >`
        SELECT p.id::text AS id, p.chiave_naturale, p.scadenza_versamento::text AS scadenza
        FROM pacchetti_conservazione p
        WHERE p.tenant_id = ${tenantId}::uuid AND p.ambiente = ${ambiente} AND p.tipo_documento = 'REGISTRO'
          AND p.scadenza_versamento IS NOT NULL
          AND p.stato::text IN ('DA_VERSARE', 'IN_VERSAMENTO', 'INCERTO')
          AND NOT EXISTS (SELECT 1 FROM pacchetti_conservazione s
                          WHERE s.tenant_id = p.tenant_id AND s.sostituisce_id = p.id)
        ORDER BY p.scadenza_versamento, p.id
        LIMIT 1`
      let totale = 0
      for (const c of conteggi) {
        perStato[c.stato as StatoPacchetto] += c.n
        perTipo[c.tipo as TipoDocumentoConservazione][c.stato as StatoPacchetto] += c.n
        totale += c.n
      }
      return {
        ambiente,
        totale,
        perStato,
        perTipo,
        prossimaScadenzaRegistro: scadenza
          ? {
              pacchettoId: scadenza.id,
              chiaveNaturale: scadenza.chiave_naturale,
              scadenza: scadenza.scadenza,
            }
          : null,
      }
    })
  }
}

function soloStringhe(valore: unknown): Record<string, string> {
  const r: Record<string, string> = {}
  if (valore !== null && typeof valore === 'object' && !Array.isArray(valore)) {
    for (const [k, v] of Object.entries(valore)) if (typeof v === 'string') r[k] = v
  }
  return r
}
