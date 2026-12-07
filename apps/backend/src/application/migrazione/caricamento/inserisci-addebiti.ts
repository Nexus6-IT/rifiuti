/**
 * Fase `addebiti` (ambito ADDEBITI, pezzo I12a): scrittura di un blocco del catalogo addebiti con i
 * sei listini. SQL parametrizzato; `ON CONFLICT` sul solo bersaglio della chiave legacy, cosi' un
 * conflitto su un ALTRO unico (`(tenant, codice)`: un addebito creato a mano con lo stesso codice)
 * fa FALLIRE il blocco invece di sparire.
 *
 * REGOLE:
 *  - codice IVA e codifiche (gruppo, categoria, centro di ricavo, categorie statistiche) si
 *    risolvono per CODICE nell'azienda, con il genere giusto; se uno non esiste il blocco fallisce con
 *    `CodiceNonMappatoError`. L'import NON crea mai codici IVA ne' codifiche: nessun `INSERT` su
 *    `codici_iva` o `codifiche_addebito` in questo file (lo prova la spec);
 *  - un addebito gia' importato con la stessa chiave si salta e i suoi prezzi non si toccano
 *    (riesecuzione idempotente); i sei prezzi si scrivono solo per gli addebiti inseriti ora;
 *  - prezzi come stringhe decimali, convertite in `numeric` dal database: nessun `number`;
 *  - `attivo = true`, `versione = 1`.
 */
import type { GenereCodificaMappa } from '../pacchetto/mappa-import'
import type { RecordAddebito } from '../pacchetto/record-addebiti'
import { ErroreSenzaDati } from './errori'
import type { ContestoBlocco, InserisciBlocco, Tx } from './tipi'

export class CodiceNonMappatoError extends ErroreSenzaDati {
  constructor() {
    super(
      "un codice IVA o una codifica dell'addebito della mappa non esiste nell'azienda: " +
        "l'import non ne crea, va aggiunto prima del caricamento (o corretta la mappa)"
    )
    this.name = 'CodiceNonMappatoError'
  }
}

interface Riferimenti {
  readonly iva: ReadonlyMap<string, string>
  readonly codifiche: ReadonlyMap<string, string>
}

const chiaveCodifica = (genere: GenereCodificaMappa, codice: string): string =>
  `${genere}|${codice}`

/** Codici distinti usati dal blocco, per genere. */
export function codiciUsati(righe: readonly RecordAddebito[]) {
  const iva = new Set<string>()
  const per: Record<GenereCodificaMappa, Set<string>> = {
    GRUPPO: new Set(),
    CATEGORIA: new Set(),
    CENTRO_RICAVO: new Set(),
    CATEGORIA_STATISTICA_1: new Set(),
    CATEGORIA_STATISTICA_2: new Set(),
  }
  for (const r of righe) {
    if (r.codiceIva !== null) iva.add(r.codiceIva)
    per.GRUPPO.add(r.gruppo)
    if (r.categoria !== null) per.CATEGORIA.add(r.categoria)
    if (r.centroRicavo !== null) per.CENTRO_RICAVO.add(r.centroRicavo)
    if (r.categoriaStatistica1 !== null) per.CATEGORIA_STATISTICA_1.add(r.categoriaStatistica1)
    if (r.categoriaStatistica2 !== null) per.CATEGORIA_STATISTICA_2.add(r.categoriaStatistica2)
  }
  return { iva, per }
}

/** Risolve i codici nell'azienda (due letture). Un codice mancante: `CodiceNonMappatoError`. */
export async function risolviRiferimenti(
  tx: Tx,
  tenantId: string,
  righe: readonly RecordAddebito[]
): Promise<Riferimenti> {
  const { iva, per } = codiciUsati(righe)
  const ivaTrovati = await tx.$queryRaw<Array<{ id: string; codice: string }>>`
    SELECT "id"::text AS id, "codice" FROM "codici_iva"
    WHERE "tenant_id" = ${tenantId}::uuid AND "codice" = ANY(${[...iva]}::text[])`
  const mappaIva = new Map(ivaTrovati.map(x => [x.codice, x.id]))
  if (iva.size !== mappaIva.size) throw new CodiceNonMappatoError()

  const mappaCodifiche = new Map<string, string>()
  for (const genere of Object.keys(per) as GenereCodificaMappa[]) {
    const codici = [...per[genere]]
    if (codici.length === 0) continue
    const trovate = await tx.$queryRaw<Array<{ id: string; codice: string }>>`
      SELECT "id"::text AS id, "codice" FROM "codifiche_addebito"
      WHERE "tenant_id" = ${tenantId}::uuid AND "genere" = ${genere}::"genere_codifica_addebito"
        AND "codice" = ANY(${codici}::text[])`
    if (trovate.length !== codici.length) throw new CodiceNonMappatoError()
    for (const t of trovate) mappaCodifiche.set(chiaveCodifica(genere, t.codice), t.id)
  }
  return { iva: mappaIva, codifiche: mappaCodifiche }
}

export const inserisciAddebiti: InserisciBlocco<RecordAddebito> = async (
  tx: Tx,
  righe: readonly RecordAddebito[],
  c: ContestoBlocco
): Promise<number> => {
  if (righe.length === 0) return 0
  const rif = await risolviRiferimenti(tx, c.tenantId, righe)
  const cod = (genere: GenereCodificaMappa, codice: string | null): string | null =>
    codice === null ? null : (rif.codifiche.get(chiaveCodifica(genere, codice)) ?? null)
  let inserite = 0
  for (const r of righe) {
    const codiceIvaId = r.codiceIva === null ? null : (rif.iva.get(r.codiceIva) ?? null)
    const esito = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "addebiti"
        ("tenant_id", "codice", "descrizione", "gruppo_id", "unita_misura", "codice_iva_id", "tipo",
         "categoria_id", "tipo_provvigione", "centro_ricavo_id", "categoria_statistica_1_id",
         "categoria_statistica_2_id", "nota_uso_interno", "appunti", "attivo", "updated_at",
         "import_source", "legacy_key", "lotto_import_id")
      VALUES
        (${c.tenantId}::uuid, ${r.codice}, ${r.descrizione}, ${cod('GRUPPO', r.gruppo)}::uuid,
         ${r.unitaMisura}, ${codiceIvaId}::uuid, ${r.tipo}, ${cod('CATEGORIA', r.categoria)}::uuid,
         ${r.tipoProvvigione}::"tipo_provvigione", ${cod('CENTRO_RICAVO', r.centroRicavo)}::uuid,
         ${cod('CATEGORIA_STATISTICA_1', r.categoriaStatistica1)}::uuid,
         ${cod('CATEGORIA_STATISTICA_2', r.categoriaStatistica2)}::uuid,
         ${r.notaUsoInterno}, ${r.appunti}, true, now(),
         'LEGACY', ${r.legacyKey}, ${c.lottoId}::uuid)
      ON CONFLICT ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL
      DO NOTHING
      RETURNING "id"::text AS id`
    if (esito.length === 0) continue
    inserite++
    const addebitoId = esito[0].id
    for (const l of r.listini) {
      await tx.$executeRaw`
        INSERT INTO "prezzi_listino_addebito"
          ("tenant_id", "addebito_id", "numero", "prezzo", "sconto", "provvigione")
        VALUES
          (${c.tenantId}::uuid, ${addebitoId}::uuid, ${l.numero}, ${l.prezzo}::numeric,
           ${l.sconto}, ${l.provvigione})`
    }
  }
  return inserite
}
