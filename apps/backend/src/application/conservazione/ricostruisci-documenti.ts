import { sha256Hex } from '../../domain/conservazione/impronte'
import type { DocumentoDaVersare } from './conservatore.port'
import { leggiContenutiFattura, leggiContenutiNotifica } from './sorgenti/sorgente-fatture'
import { leggiContenutiFir } from './sorgenti/sorgente-fir'
import { leggiContenutiRegistro } from './sorgenti/sorgente-registro'
import type { LettoreContenuti, TabellaSorgente, Tx } from './sorgenti/sorgente'

/** Un documento del pacchetto non coincide piu' con quello preparato: il pacchetto non si versa (C6). */
export class SorgenteAlteraError extends Error {
  readonly codice = 'SORGENTE_ALTERATA' as const
  constructor(
    readonly nomeFile: string,
    readonly motivo: 'SHA_DIVERSO' | 'MANCANTE'
  ) {
    super(
      motivo === 'MANCANTE'
        ? `Sorgente non piu' leggibile per il documento ${nomeFile}`
        : `Sorgente alterata: l'impronta di ${nomeFile} non coincide con quella del pacchetto`
    )
    this.name = 'SorgenteAlteraError'
  }
}

const LETTORI: Readonly<Record<TabellaSorgente, LettoreContenuti>> = {
  esportazioni_registro_rentri: leggiContenutiRegistro,
  fir_xfir_rentri: leggiContenutiFir,
  documenti_fattura: leggiContenutiFattura,
  notifiche_sdi: leggiContenutiNotifica,
}

interface RigaDocumento {
  nome_file: string
  tipo_mime: string
  sha256: string
  metadati: unknown
  sorgente_tabella: string
  sorgente_id: string
}

function comeMetadati(valore: unknown): Record<string, string> {
  const risultato: Record<string, string> = {}
  if (valore !== null && typeof valore === 'object' && !Array.isArray(valore)) {
    for (const [k, v] of Object.entries(valore)) if (typeof v === 'string') risultato[k] = v
  }
  return risultato
}

/**
 * Rilegge dalle sorgenti i byte dei documenti di un pacchetto (che non li copia: le sorgenti sono immutabili) e
 * ne ricontrolla l'impronta contro quella registrata alla preparazione. Documenti nell'ordine del pacchetto.
 * Un numero fisso di query: una per i documenti e una per ciascuna tabella sorgente coinvolta.
 *
 * @throws SorgenteAlteraError se una sorgente e' sparita o ha un'impronta diversa
 */
export async function ricostruisciDocumenti(
  tx: Tx,
  tenantId: string,
  pacchettoId: string
): Promise<DocumentoDaVersare[]> {
  const righe = await tx.$queryRaw<RigaDocumento[]>`
    SELECT d.nome_file, d.tipo_mime, d.sha256, d.metadati, d.sorgente_tabella, d.sorgente_id::text AS sorgente_id
    FROM documenti_pacchetto_conservazione d
    WHERE d.tenant_id = ${tenantId}::uuid AND d.pacchetto_id = ${pacchettoId}::uuid
    ORDER BY d.ordine`
  const perTabella = new Map<TabellaSorgente, string[]>()
  for (const r of righe) {
    const tabella = r.sorgente_tabella as TabellaSorgente
    if (!(tabella in LETTORI))
      throw new Error(`Tabella sorgente sconosciuta: ${r.sorgente_tabella}`)
    perTabella.set(tabella, [...(perTabella.get(tabella) ?? []), r.sorgente_id])
  }
  const contenuti = new Map<TabellaSorgente, Map<string, Buffer>>()
  for (const [tabella, ids] of perTabella) {
    contenuti.set(tabella, await LETTORI[tabella](tx, tenantId, ids))
  }
  return righe.map(r => {
    const contenuto = contenuti.get(r.sorgente_tabella as TabellaSorgente)?.get(r.sorgente_id)
    if (contenuto === undefined) throw new SorgenteAlteraError(r.nome_file, 'MANCANTE')
    const sha = sha256Hex(contenuto)
    if (sha !== r.sha256.toLowerCase()) throw new SorgenteAlteraError(r.nome_file, 'SHA_DIVERSO')
    return {
      nomeFile: r.nome_file,
      tipoMime: r.tipo_mime,
      contenuto,
      sha256: sha,
      metadati: comeMetadati(r.metadati),
    }
  })
}
