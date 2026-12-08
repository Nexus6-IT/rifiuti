import { chiaveNaturale, prefissoChiaviFir } from '../../../domain/conservazione/chiave-naturale'
import { sha256Hex } from '../../../domain/conservazione/impronte'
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
 * Stati del formulario presso l'ente con cui il ciclo di vita si chiude e l'xFIR e' completo di tutte le firme.
 * E' la stessa regola di `haEsitoFinale` (application/rentri/archivia-xfir-a-esito-finale): la spec la confronta con
 * quella funzione, cosi' un cambiamento li' rompe il test qui. D4: i FIR cartacei (senza xFIR) sono fuori.
 */
export const STATI_FORMULARIO_FINALI = ['Accettato', 'RespintoAccettatoParzialmente'] as const

const RUOLI = ['PRODUTTORE', 'TRASPORTATORE', 'DESTINATARIO'] as const

interface RigaElenco {
  xfir_id: string
  fir_id: string
}

interface RigaXfir {
  xfir_id: string
  fir_id: string
  numero_fir: string
  contenuto: Uint8Array
  sha256: string
  nome_file: string | null
  stato_formulario: string | null
  xfir_creato_il: Date
  fir_creato_il: Date
  fir_emesso_il: Date | null
  fir_numero_rentri: string | null
  fir_stato_ente: string | null
  produttore_piva: string
  produttore_cf: string | null
  trasportatore_piva: string
  trasportatore_cf: string | null
  destinatario_piva: string
  destinatario_cf: string | null
}

/** L'xFIR e' lo ZIP scaricato dall'ente, byte per byte. */
export const leggiContenutiFir: LettoreContenuti = async (tx, tenantId, ids) => {
  const righe = await tx.$queryRaw<{ id: string; contenuto: Uint8Array }[]>`
    SELECT x.id::text AS id, x.contenuto
    FROM fir_xfir_rentri x
    WHERE x.tenant_id = ${tenantId}::uuid AND x.id = ANY(${[...ids]}::uuid[])`
  return new Map(righe.map(r => [r.id, Buffer.from(r.contenuto)]))
}

/** Chiave del pacchetto: una per xFIR (§4.3), non una per formulario. */
export function chiaveFir(firId: string, xfirId: string): string {
  return chiaveNaturale('FIR', { tipo: 'FIR', formularioId: firId, xfirId })
}

/** Ruolo dell'azienda nel formulario, riconosciuto dalla partita IVA o dal codice fiscale. */
export function ruoloAzienda(
  titolare: { partitaIva: string; codiceFiscale: string | null },
  parti: {
    produttore: { piva: string; cf: string | null }
    trasportatore: { piva: string; cf: string | null }
    destinatario: { piva: string; cf: string | null }
  }
): string {
  const coincide = (p: { piva: string; cf: string | null }) =>
    p.piva === titolare.partitaIva ||
    (titolare.codiceFiscale !== null && p.cf !== null && p.cf === titolare.codiceFiscale)
  const trovati = RUOLI.filter(ruolo => {
    if (ruolo === 'PRODUTTORE') return coincide(parti.produttore)
    if (ruolo === 'TRASPORTATORE') return coincide(parti.trasportatore)
    return coincide(parti.destinatario)
  })
  // Se l'azienda compare in piu' ruoli si elencano tutti (ordine fisso): e' un fatto, non una scelta.
  return trovati.length === 0 ? 'INTERMEDIARIO' : trovati.join('+')
}

export class SorgenteFir implements Sorgente {
  readonly tipo = 'FIR' as const

  async elenca(tx: Tx, ctx: ContestoSorgente): Promise<ElencoCandidati> {
    // L'ultima versione di ogni formulario in stato finale presso l'ente, QUALUNQUE sia l'origine (AUTOMATICO o
    // MANUALE): i byte sono quelli dell'ente in entrambi i casi, e un xFIR finale scaricato a mano ferma i ritentativi
    // automatici (`haVersioneConStato`), quindi escluderlo lascerebbe il formulario fuori dalla conservazione.
    // Conta lo stato del formulario ALLA versione (`x.stato_formulario`), non solo quello attuale del FIR.
    // Una riga SUPERATA da un riscarico (stesso hash, `riscarico` piu' alto) non e' candidata: i suoi byte non
    // coincidono piu' con l'hash. Il riscarico conta solo fra righe dello stesso hash: un hash diverso e piu' recente
    // (l'ente ha cambiato l'xFIR) resta la versione vincente come prima.
    const finali = [...STATI_FORMULARIO_FINALI]
    const righe = await tx.$queryRaw<RigaElenco[]>`
      SELECT DISTINCT ON (x.fir_id) x.id::text AS xfir_id, x.fir_id::text AS fir_id
      FROM fir_xfir_rentri x
      JOIN firs f ON f.id = x.fir_id AND f.tenant_id = x.tenant_id
      WHERE x.tenant_id = ${ctx.tenantId}::uuid
        AND f.rentri_stato_formulario::text = ANY(${finali}::text[])
        AND x.stato_formulario = ANY(${finali}::text[])
        AND x.created_at >= (${giorno(ctx.dataInizio)}::date)::timestamp AT TIME ZONE 'Europe/Rome'
        AND NOT EXISTS (
          SELECT 1 FROM fir_xfir_rentri y
          WHERE y.tenant_id = x.tenant_id AND y.fir_id = x.fir_id AND y.sha256 = x.sha256
            AND y.riscarico > x.riscarico)
      ORDER BY x.fir_id, x.scaricato_il DESC, x.created_at DESC, x.id DESC`
    // Formulari in stato finale (dalla data di inizio) senza nessun xFIR versabile: un buco da segnalare.
    const [senza] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM firs f
      WHERE f.tenant_id = ${ctx.tenantId}::uuid
        AND f.rentri_stato_formulario::text = ANY(${finali}::text[])
        AND COALESCE(f.submitted_at, f.created_at) >= (${giorno(ctx.dataInizio)}::date)::timestamp AT TIME ZONE 'Europe/Rome'
        AND NOT EXISTS (
          SELECT 1 FROM fir_xfir_rentri x
          WHERE x.tenant_id = f.tenant_id AND x.fir_id = f.id AND x.stato_formulario = ANY(${finali}::text[]))`
    const candidati = righe
      .map(r => ({
        chiave: chiaveFir(r.fir_id, r.xfir_id),
        sorgenteId: r.xfir_id,
        prefissoCorrelati: prefissoChiaviFir(r.fir_id),
      }))
      .sort((a, b) => (a.chiave < b.chiave ? -1 : a.chiave > b.chiave ? 1 : 0))
    return { candidati, esclusi: senza.n > 0 ? { FIR_SENZA_XFIR: senza.n } : {} }
  }

  async costruisci(
    tx: Tx,
    ctx: ContestoSorgente,
    riferimenti: readonly RiferimentoSorgente[]
  ): Promise<EsitoCostruzione[]> {
    if (riferimenti.length === 0) return []
    const ids = riferimenti.map(r => r.sorgenteId)
    const righe = await tx.$queryRaw<RigaXfir[]>`
      SELECT x.id::text AS xfir_id, x.fir_id::text AS fir_id, x.numero_fir, x.contenuto, x.sha256,
             x.nome_file, x.stato_formulario, x.created_at AS xfir_creato_il,
             f.created_at AS fir_creato_il, f.submitted_at AS fir_emesso_il,
             f.rentri_numero_fir AS fir_numero_rentri, f.rentri_stato_formulario::text AS fir_stato_ente,
             f.producer_partita_iva AS produttore_piva, f.producer_codice_fiscale AS produttore_cf,
             f.carrier_partita_iva AS trasportatore_piva, f.carrier_codice_fiscale AS trasportatore_cf,
             f.receiver_partita_iva AS destinatario_piva, f.receiver_codice_fiscale AS destinatario_cf
      FROM fir_xfir_rentri x
      JOIN firs f ON f.id = x.fir_id AND f.tenant_id = x.tenant_id
      WHERE x.tenant_id = ${ctx.tenantId}::uuid AND x.id = ANY(${ids}::uuid[])`
    const perId = new Map(righe.map(r => [r.xfir_id, r]))
    const esiti: EsitoCostruzione[] = []
    for (const rif of riferimenti) {
      const r = perId.get(rif.sorgenteId)
      if (!r) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SORGENTE_SPARITA' })
        continue
      }
      const contenuto = Buffer.from(r.contenuto)
      if (sha256Hex(contenuto) !== r.sha256.toLowerCase()) {
        esiti.push({ tipo: 'SALTATO', chiave: rif.chiave, motivo: 'SHA_NON_CORRISPONDE' })
        continue
      }
      const emesso = r.fir_emesso_il ?? r.fir_creato_il
      const da = new Date(`${giorno(emesso)}T00:00:00.000Z`)
      const fine = new Date(`${giorno(r.xfir_creato_il)}T00:00:00.000Z`)
      const nomeBase =
        r.nome_file && r.nome_file.trim() !== '' ? r.nome_file : `xfir_${r.numero_fir}.zip`
      esiti.push({
        tipo: 'PRONTO',
        pacchetto: {
          chiave: rif.chiave,
          periodoDa: da,
          periodoA: fine.getTime() < da.getTime() ? da : fine,
          // Nessuna scadenza di legge nota per il FIR: si versa alla chiusura (§4.4).
          scadenza: null,
          documenti: [
            {
              nomeFile: nomeFileSicuro(`${breve(r.xfir_id)}_${nomeBase}`),
              tipoMime: 'application/zip',
              contenuto,
              sorgenteTabella: 'fir_xfir_rentri',
              sorgenteId: r.xfir_id,
              dataDocumento: giorno(emesso),
              tipoDocumentale: 'FIR_XFIR',
              metadatiTipo: {
                numero_fir: r.fir_numero_rentri ?? r.numero_fir,
                data_emissione: giorno(emesso),
                produttore_id_fiscale: r.produttore_piva || r.produttore_cf,
                trasportatore_id_fiscale: r.trasportatore_piva || r.trasportatore_cf,
                destinatario_id_fiscale: r.destinatario_piva || r.destinatario_cf,
                stato_ente: r.stato_formulario ?? r.fir_stato_ente,
                ruolo_azienda: ruoloAzienda(ctx.titolare, {
                  produttore: { piva: r.produttore_piva, cf: r.produttore_cf },
                  trasportatore: { piva: r.trasportatore_piva, cf: r.trasportatore_cf },
                  destinatario: { piva: r.destinatario_piva, cf: r.destinatario_cf },
                }),
              },
            },
          ],
        },
      })
    }
    return esiti
  }
}
