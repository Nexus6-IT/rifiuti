import { esitoFiscale } from '../../../domain/fatturazione/sdi/stato'
import type { StatoTrasmissioneSdi } from '../../../domain/fatturazione/sdi/codici'
import { chiaveNaturale } from '../../../domain/conservazione/chiave-naturale'
import { sha256Hex } from '../../../domain/conservazione/impronte'
import { scadenzaVersamento } from '../../../domain/conservazione/scadenze'
import {
  breve,
  giorno,
  nomeFileSicuro,
  type ContestoSorgente,
  type DocumentoCandidato,
  type ElencoCandidati,
  type EsitoCostruzione,
  type LettoreContenuti,
  type RiferimentoSorgente,
  type Sorgente,
  type Tx,
} from './sorgente'

/**
 * DA VERIFICARE CON IL LEGALE (piano §4.4): termine di presentazione della dichiarazione dei redditi dell'anno
 * della fattura, usato per la scadenza di versamento (3 mesi dopo). Parametro, non verita' di legge: 31 ottobre
 * dell'anno successivo.
 */
export const TERMINE_DICHIARAZIONE = { mese: 10, giorno: 31 } as const

export function termineDichiarazione(annoFattura: number): Date {
  return new Date(
    Date.UTC(annoFattura + 1, TERMINE_DICHIARAZIONE.mese - 1, TERMINE_DICHIARAZIONE.giorno)
  )
}

/** Esiti fiscali che chiudono la storia della fattura: dopo, le notifiche non cambiano piu' il documento. */
const ESITI_DEFINITIVI = ['EMESSA', 'RIFIUTATA_DAL_COMMITTENTE'] as const

interface RigaElenco {
  id: string
  trasmissione_id: string | null
  stato_trasmissione: string | null
}

interface RigaDocumento {
  id: string
  numero_testo: string | null
  numero: number | null
  data_documento: Date
  anno: number
  tipo_documento: string
  xml: Uint8Array
  xml_sha256: string | null
  cedente_piva: string | null
  cessionario_piva: string | null
  cessionario_cf: string | null
  trasmissione_id: string | null
  stato_trasmissione: string | null
  nome_file_sdi: string | null
  id_sdi: string | null
}

interface RigaNotifica {
  id: string
  trasmissione_id: string
  tipo: string
  file: Uint8Array
  ricevuta_il: Date
}

/** L'XML della fattura e' quello congelato alla definitiva (`documenti_fattura.xml`). */
export const leggiContenutiFattura: LettoreContenuti = async (tx, tenantId, ids) => {
  const righe = await tx.$queryRaw<{ id: string; xml: Uint8Array | null }[]>`
    SELECT d.id::text AS id, d.xml
    FROM documenti_fattura d
    WHERE d.tenant_id = ${tenantId}::uuid AND d.id = ANY(${[...ids]}::uuid[])`
  const risultato = new Map<string, Buffer>()
  for (const r of righe) if (r.xml !== null) risultato.set(r.id, Buffer.from(r.xml))
  return risultato
}

/** Il file di una notifica SDI (solo inserimento): la ricevuta come l'ha data il provider. */
export const leggiContenutiNotifica: LettoreContenuti = async (tx, tenantId, ids) => {
  const righe = await tx.$queryRaw<{ id: string; file: Uint8Array | null }[]>`
    SELECT n.id::text AS id, n.file
    FROM notifiche_sdi n
    WHERE n.tenant_id = ${tenantId}::uuid AND n.id = ANY(${[...ids]}::uuid[])`
  const risultato = new Map<string, Buffer>()
  for (const r of righe) if (r.file !== null) risultato.set(r.id, Buffer.from(r.file))
  return risultato
}

export type EsitoSelezioneFattura =
  | { tipo: 'ESTERNO' }
  | { tipo: 'SDI'; esito: 'EMESSA' | 'RIFIUTATA_DAL_COMMITTENTE' }
  | { tipo: 'NON_DEFINITIVO'; esito: string }

/**
 * Quale fattura entra nel pacchetto (§4.5). Con una trasmissione SDI conta l'ULTIMA: se il suo esito fiscale
 * non e' definitivo (in corso, o non emessa) la fattura non si versa ancora. Senza nessuna trasmissione il
 * documento e' stato emesso fuori dallo SDI (canale ESTERNO): basta l'XML.
 */
export function selezionaFattura(statoUltimaTrasmissione: string | null): EsitoSelezioneFattura {
  if (statoUltimaTrasmissione === null) return { tipo: 'ESTERNO' }
  const esito = esitoFiscale(statoUltimaTrasmissione as StatoTrasmissioneSdi)
  if ((ESITI_DEFINITIVI as readonly string[]).includes(esito)) {
    return { tipo: 'SDI', esito: esito as 'EMESSA' | 'RIFIUTATA_DAL_COMMITTENTE' }
  }
  return { tipo: 'NON_DEFINITIVO', esito }
}

export class SorgenteFatture implements Sorgente {
  readonly tipo = 'FATTURA' as const
  /** Quante fatture l'ultimo `elenca` ha lasciato fuori perche' l'esito fiscale non e' definitivo. */

  async elenca(tx: Tx, ctx: ContestoSorgente): Promise<ElencoCandidati> {
    // Solo le fatture DEFINITIVE e davvero emesse (XML congelato, `emesso_il` scritto), con l'ULTIMA trasmissione.
    const righe = await tx.$queryRaw<RigaElenco[]>`
      SELECT d.id::text AS id, t.id::text AS trasmissione_id, t.stato::text AS stato_trasmissione
      FROM documenti_fattura d
      LEFT JOIN LATERAL (
        SELECT s.id, s.stato FROM trasmissioni_sdi s
        WHERE s.tenant_id = d.tenant_id AND s.documento_id = d.id AND s.direzione::text = 'EMESSA'
        ORDER BY s.created_at DESC, s.id DESC LIMIT 1
      ) t ON true
      WHERE d.tenant_id = ${ctx.tenantId}::uuid
        AND d.stato::text = 'DEFINITIVO'
        AND d.emesso_il IS NOT NULL
        AND d.xml IS NOT NULL
        AND d.data_documento >= ${giorno(ctx.dataInizio)}::date
      ORDER BY d.data_documento, d.id`
    let nonDefinitive = 0
    const risultato: RiferimentoSorgente[] = []
    for (const r of righe) {
      if (selezionaFattura(r.stato_trasmissione).tipo === 'NON_DEFINITIVO') {
        nonDefinitive++
        continue
      }
      risultato.push({
        chiave: chiaveNaturale('FATTURA', { tipo: 'FATTURA', documentoId: r.id }),
        sorgenteId: r.id,
      })
    }
    return {
      candidati: risultato,
      esclusi: nonDefinitive > 0 ? { ESITO_FISCALE_NON_DEFINITIVO: nonDefinitive } : {},
    }
  }

  async costruisci(
    tx: Tx,
    ctx: ContestoSorgente,
    riferimenti: readonly RiferimentoSorgente[]
  ): Promise<EsitoCostruzione[]> {
    if (riferimenti.length === 0) return []
    const ids = riferimenti.map(r => r.sorgenteId)
    const documenti = await tx.$queryRaw<RigaDocumento[]>`
      SELECT d.id::text AS id, d.numero_testo, d.numero, d.data_documento, d.anno::int AS anno,
             d.tipo_documento, d.xml, d.xml_sha256,
             d.fotografia #>> '{cedente,partitaIva}' AS cedente_piva,
             d.fotografia #>> '{cessionario,partitaIva}' AS cessionario_piva,
             d.fotografia #>> '{cessionario,codiceFiscale}' AS cessionario_cf,
             t.id::text AS trasmissione_id, t.stato::text AS stato_trasmissione,
             t.nome_file AS nome_file_sdi, t.id_sdi
      FROM documenti_fattura d
      LEFT JOIN LATERAL (
        SELECT s.id, s.stato, s.nome_file, s.id_sdi FROM trasmissioni_sdi s
        WHERE s.tenant_id = d.tenant_id AND s.documento_id = d.id AND s.direzione::text = 'EMESSA'
        ORDER BY s.created_at DESC, s.id DESC LIMIT 1
      ) t ON true
      WHERE d.tenant_id = ${ctx.tenantId}::uuid AND d.id = ANY(${ids}::uuid[])`
    const trasmissioni = documenti.flatMap(d => (d.trasmissione_id ? [d.trasmissione_id] : []))
    // Le notifiche delle trasmissioni scelte, con il file, in ordine di ricezione.
    const notifiche =
      trasmissioni.length === 0
        ? []
        : await tx.$queryRaw<RigaNotifica[]>`
            SELECT n.id::text AS id, n.trasmissione_id::text AS trasmissione_id, n.tipo, n.file, n.ricevuta_il
            FROM notifiche_sdi n
            WHERE n.tenant_id = ${ctx.tenantId}::uuid
              AND n.trasmissione_id = ANY(${trasmissioni}::uuid[])
              AND n.file IS NOT NULL
            ORDER BY n.ricevuta_il, n.created_at, n.id`
    const perDocumento = new Map(documenti.map(d => [d.id, d]))
    const esiti: EsitoCostruzione[] = []
    for (const rif of riferimenti) {
      const d = perDocumento.get(rif.sorgenteId)
      if (!d) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SORGENTE_SPARITA' })
        continue
      }
      const selezione = selezionaFattura(d.stato_trasmissione)
      if (selezione.tipo === 'NON_DEFINITIVO') {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'ESITO_FISCALE_NON_DEFINITIVO' })
        continue
      }
      const xml = Buffer.from(d.xml)
      if (d.xml_sha256 === null || sha256Hex(xml) !== d.xml_sha256.toLowerCase()) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SHA_NON_CORRISPONDE' })
        continue
      }
      const canale = selezione.tipo === 'SDI' ? 'SDI' : 'ESTERNO'
      const dataDocumento = giorno(d.data_documento)
      const metadatiFattura = {
        numero: d.numero_testo ?? (d.numero === null ? undefined : String(d.numero)),
        data: dataDocumento,
        tipo_documento_td: d.tipo_documento,
        cedente_piva: d.cedente_piva,
        // Un cessionario privato non ha partita IVA: ci si riconosce col codice fiscale.
        cessionario_piva: d.cessionario_piva ?? d.cessionario_cf,
        canale,
        nome_file_sdi: selezione.tipo === 'SDI' ? d.nome_file_sdi : undefined,
        id_sdi: selezione.tipo === 'SDI' ? d.id_sdi : undefined,
        esito: selezione.tipo === 'SDI' ? selezione.esito : undefined,
      }
      const documentiPacchetto: DocumentoCandidato[] = [
        {
          nomeFile: nomeFileSicuro(
            d.nome_file_sdi && selezione.tipo === 'SDI'
              ? d.nome_file_sdi
              : `fattura_${d.numero_testo ?? d.numero ?? 'senza-numero'}_${breve(d.id)}.xml`
          ),
          tipoMime: 'application/xml',
          contenuto: xml,
          sorgenteTabella: 'documenti_fattura',
          sorgenteId: d.id,
          dataDocumento,
          tipoDocumentale: 'FATTURA_ELETTRONICA',
          metadatiTipo: metadatiFattura,
        },
      ]
      if (selezione.tipo === 'SDI') {
        let n = 0
        for (const nt of notifiche.filter(x => x.trasmissione_id === d.trasmissione_id)) {
          n++
          documentiPacchetto.push({
            nomeFile: nomeFileSicuro(
              `notifica_${String(n).padStart(2, '0')}_${nt.tipo}_${breve(nt.id)}.xml`
            ),
            tipoMime: 'application/xml',
            contenuto: Buffer.from(nt.file),
            sorgenteTabella: 'notifiche_sdi',
            sorgenteId: nt.id,
            dataDocumento: giorno(nt.ricevuta_il),
            tipoDocumentale: 'NOTIFICA_SDI',
            metadatiTipo: metadatiFattura,
          })
        }
      }
      const dataDoc = new Date(`${dataDocumento}T00:00:00.000Z`)
      esiti.push({
        tipo: 'PRONTO',
        pacchetto: {
          chiave: rif.chiave,
          periodoDa: dataDoc,
          periodoA: dataDoc,
          scadenza: scadenzaVersamento({
            tipo: 'FATTURA',
            termineDichiarazione: termineDichiarazione(d.anno),
          }),
          documenti: documentiPacchetto,
        },
      })
    }
    return esiti
  }
}
