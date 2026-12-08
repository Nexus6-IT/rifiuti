import { gunzipSync } from 'zlib'
import { chiaveNaturale } from '../../../domain/conservazione/chiave-naturale'
import { sha256Hex } from '../../../domain/conservazione/impronte'
import { scadenzaVersamento } from '../../../domain/conservazione/scadenze'
import {
  breve,
  giorno,
  nomeFileSicuro,
  type ContestoSorgente,
  type ElencoCandidati,
  type EsitoCostruzione,
  type LettoreContenuti,
  type RiferimentoSorgente,
  type Sorgente,
  type Tx,
} from './sorgente'

/**
 * Stati dell'esportazione che la rendono versabile (D2): RENTRI l'ha validata. Una `GENERATA`, `IN_VALIDAZIONE`,
 * `RIFIUTATA` o `VALIDAZIONE_NON_DISPONIBILE` non entra: non e' ancora (o non e' piu') un documento valido.
 */
export const STATI_ESPORTAZIONE_VERSABILI = ['VALIDATA', 'VALIDATA_CON_AVVISI'] as const

/**
 * Su che cosa e' calcolato `esportazioni_registro_rentri.sha256_file` (verificato nel test Postgres): sull'XML
 * firmato, NON sul gzip in cui `xml` e' salvato. Quindi l'impronta del pacchetto e' sempre quella dell'XML
 * decompresso, e quella della riga serve da controllo di coerenza.
 */
export const SHA256_FILE_CALCOLATO_SU = 'XML_DECOMPRESSO' as const

interface RigaElenco {
  id: string
}

interface RigaEsportazione {
  id: string
  anno: number
  progressivo_da: number
  progressivo_a: number
  numero_registrazioni: number
  data_creazione: Date
  precedente_id: string | null
  digest_value: string | null
  sha256_file: string
  xml: Uint8Array
  certificato_sha256: string | null
  transazione_validazione_id: string | null
  unita_locale: string | null
  da: Date | null
  a: Date | null
  prima: Date | null
}

/** Una esportazione mensile validata da RENTRI e' un documento: l'XML firmato, decompresso. */
export const leggiContenutiRegistro: LettoreContenuti = async (tx, tenantId, ids) => {
  const righe = await tx.$queryRaw<{ id: string; xml: Uint8Array }[]>`
    SELECT e.id::text AS id, e.xml
    FROM esportazioni_registro_rentri e
    WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ANY(${[...ids]}::uuid[])`
  const risultato = new Map<string, Buffer>()
  for (const r of righe) {
    try {
      risultato.set(r.id, gunzipSync(Buffer.from(r.xml)))
    } catch {
      // gzip illeggibile: la riga e' come se mancasse, chi chiama la tratta come sorgente alterata
    }
  }
  return risultato
}

export class SorgenteRegistro implements Sorgente {
  readonly tipo = 'REGISTRO' as const

  async elenca(tx: Tx, ctx: ContestoSorgente): Promise<ElencoCandidati> {
    const righe = await tx.$queryRaw<RigaElenco[]>`
      SELECT e.id::text AS id
      FROM esportazioni_registro_rentri e
      WHERE e.tenant_id = ${ctx.tenantId}::uuid
        AND e.stato::text = ANY(${[...STATI_ESPORTAZIONE_VERSABILI]}::text[])
        -- Per PERIODO delle registrazioni (B2): conta la fine del periodo coperto, non la data di creazione. Un
        -- periodo che attraversa la data di inizio entra; senza registrazioni vale la data di creazione.
        AND COALESCE(
              (SELECT MAX(m.registration_date) FROM waste_movements m
                WHERE m.tenant_id = e.tenant_id AND m.registro_id = e.registro_id
                  AND m.progressive_year = e.anno
                  AND m.progressive_number BETWEEN e.progressivo_da AND e.progressivo_a) AT TIME ZONE 'UTC',
              e.data_creazione) >= (${giorno(ctx.dataInizio)}::date)::timestamp AT TIME ZONE 'Europe/Rome'
      ORDER BY e.data_creazione, e.id`
    return {
      candidati: righe.map(r => ({
        chiave: chiaveNaturale('REGISTRO', { tipo: 'REGISTRO', esportazioneId: r.id }),
        sorgenteId: r.id,
      })),
      esclusi: {},
    }
  }

  async costruisci(
    tx: Tx,
    ctx: ContestoSorgente,
    riferimenti: readonly RiferimentoSorgente[]
  ): Promise<EsitoCostruzione[]> {
    if (riferimenti.length === 0) return []
    const ids = riferimenti.map(r => r.sorgenteId)
    // Una query sola: l'esportazione, l'unita' locale, l'intervallo delle registrazioni dell'esportazione
    // (da, a) e la prima registrazione dell'anno del registro (per la scadenza dei 12 mesi).
    const righe = await tx.$queryRaw<RigaEsportazione[]>`
      SELECT e.id::text AS id, e.anno::int AS anno, e.progressivo_da, e.progressivo_a,
             e.numero_registrazioni, e.data_creazione, e.precedente_id::text AS precedente_id,
             e.digest_value, e.sha256_file, e.xml, e.certificato_sha256,
             e.transazione_validazione_id::text AS transazione_validazione_id,
             COALESCE(ul.num_iscr_sito, r.identificativo_rentri) AS unita_locale,
             (SELECT MIN(m.registration_date) FROM waste_movements m
               WHERE m.tenant_id = e.tenant_id AND m.registro_id = e.registro_id
                 AND m.progressive_year = e.anno
                 AND m.progressive_number BETWEEN e.progressivo_da AND e.progressivo_a) AS da,
             (SELECT MAX(m.registration_date) FROM waste_movements m
               WHERE m.tenant_id = e.tenant_id AND m.registro_id = e.registro_id
                 AND m.progressive_year = e.anno
                 AND m.progressive_number BETWEEN e.progressivo_da AND e.progressivo_a) AS a,
             (SELECT MIN(m.registration_date) FROM waste_movements m
               WHERE m.tenant_id = e.tenant_id AND m.registro_id = e.registro_id
                 AND m.progressive_year = e.anno) AS prima
      FROM esportazioni_registro_rentri e
      JOIN registri_rifiuti r ON r.id = e.registro_id AND r.tenant_id = e.tenant_id
      LEFT JOIN rentri_unita_locali ul ON ul.id = r.unita_locale_id AND ul.tenant_id = r.tenant_id
      WHERE e.tenant_id = ${ctx.tenantId}::uuid AND e.id = ANY(${ids}::uuid[])`
    const perId = new Map(righe.map(r => [r.id, r]))
    const esiti: EsitoCostruzione[] = []
    for (const rif of riferimenti) {
      const r = perId.get(rif.sorgenteId)
      if (!r) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SORGENTE_SPARITA' })
        continue
      }
      let xml: Buffer
      try {
        xml = gunzipSync(Buffer.from(r.xml))
      } catch {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SORGENTE_ILLEGGIBILE' })
        continue
      }
      const sha = sha256Hex(xml)
      if (sha !== r.sha256_file.toLowerCase()) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SHA_NON_CORRISPONDE' })
        continue
      }
      const periodoDa = r.da ?? r.data_creazione
      const periodoA = r.a ?? r.data_creazione
      esiti.push({
        tipo: 'PRONTO',
        pacchetto: {
          chiave: rif.chiave,
          periodoDa: new Date(`${giorno(periodoDa)}T00:00:00.000Z`),
          periodoA: new Date(`${giorno(periodoA)}T00:00:00.000Z`),
          scadenza: scadenzaVersamento({
            tipo: 'REGISTRO',
            primaRegistrazione: new Date(`${giorno(r.prima ?? periodoDa)}T00:00:00.000Z`),
          }),
          documenti: [
            {
              nomeFile: nomeFileSicuro(
                `registro_${r.anno}_${r.progressivo_da}-${r.progressivo_a}_${breve(r.id)}.xml`
              ),
              tipoMime: 'application/xml',
              contenuto: xml,
              sorgenteTabella: 'esportazioni_registro_rentri',
              sorgenteId: r.id,
              dataDocumento: giorno(r.data_creazione),
              tipoDocumentale: 'REGISTRO_RENTRI',
              metadatiTipo: {
                unita_locale: r.unita_locale,
                anno: r.anno,
                progressivo_da: r.progressivo_da,
                progressivo_a: r.progressivo_a,
                numero_registrazioni: r.numero_registrazioni,
                data_creazione: r.data_creazione.toISOString(),
                digest_value: r.digest_value,
                transazione_validazione_id: r.transazione_validazione_id,
                certificato_sha256: r.certificato_sha256,
                esportazione_precedente_id: r.precedente_id,
              },
            },
          ],
        },
      })
    }
    return esiti
  }
}
