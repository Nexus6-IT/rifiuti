/**
 * Fasi dell'ambito ARCHIVIO (pezzo I11): scrittura a blocchi delle righe decodificate e dei documenti di
 * un anno precedente al taglio. SQL parametrizzato; `ON CONFLICT` sulla chiave naturale
 * (archivio, tabella, cod) o (archivio, impronta), cosi' la riesecuzione salta cio' che c'e' gia'.
 *
 * NIENTE di vivo: queste funzioni scrivono SOLO nelle tre tabelle `archivi_importati`,
 * `righe_archivio_importato` e `documenti_archivio_importato`. Non c'e' un percorso verso il registro,
 * le giacenze, i FIR o le anagrafiche, e i privilegi del ruolo applicativo non lo consentirebbero comunque
 * a una riga d'archivio gia' scritta (insert-only).
 */
import type { RecordDocumentoArchivio, RecordRigaArchivio } from '../pacchetto/record-archivio'
import type { ContestoBlocco, InserisciBlocco, Tx } from './tipi'

/**
 * La riga `archivi_importati` dell'anno: la crea il primo blocco del primo lotto, i successivi la trovano.
 * Un secondo lotto ARCHIVIO dello stesso anno (riesecuzione dopo un errore) riusa la riga del primo.
 */
export async function assicuraArchivio(tx: Tx, c: ContestoBlocco): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO "archivi_importati" ("tenant_id", "lotto_import_id", "archivio", "anno", "hash_pacchetto")
    SELECT l."tenant_id", l."id", l."archivio", substr(l."archivio", 7, 4)::integer, l."hash_staging"
    FROM "lotti_import" l
    WHERE l."id" = ${c.lottoId}::uuid AND l."tenant_id" = ${c.tenantId}::uuid
    ON CONFLICT ("tenant_id", "archivio") DO NOTHING`
  const [a] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT a."id"::text AS id FROM "archivi_importati" a
    JOIN "lotti_import" l ON l."archivio" = a."archivio" AND l."tenant_id" = a."tenant_id"
    WHERE l."id" = ${c.lottoId}::uuid AND a."tenant_id" = ${c.tenantId}::uuid`
  return a.id
}

export const inserisciRigheArchivio: InserisciBlocco<RecordRigaArchivio> = async (
  tx: Tx,
  righe: readonly RecordRigaArchivio[],
  c: ContestoBlocco
): Promise<number> => {
  const archivioId = await assicuraArchivio(tx, c)
  const json = JSON.stringify(
    righe.map(r => ({
      tabella: r.tabella,
      cod: r.cod,
      data: r.data,
      protocollo: r.protocollo,
      registro: r.registro,
      cer: r.cer,
      causale: r.causale,
      quantita_kg: r.quantitaKg,
      controparte: r.controparte,
      dati: r.dati,
    }))
  )
  const inserite = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO "righe_archivio_importato"
      ("tenant_id", "archivio_id", "tabella", "cod", "data", "protocollo", "registro", "cer",
       "causale", "quantita_kg", "controparte", "dati")
    SELECT ${c.tenantId}::uuid, ${archivioId}::uuid, x."tabella", x."cod", x."data", x."protocollo",
           x."registro", x."cer", x."causale", x."quantita_kg", x."controparte", x."dati"
    FROM jsonb_to_recordset(${json}::jsonb) AS x(
      "tabella" text, "cod" text, "data" date, "protocollo" text, "registro" text, "cer" text,
      "causale" text, "quantita_kg" numeric, "controparte" text, "dati" jsonb)
    ON CONFLICT ("archivio_id", "tabella", "cod") DO NOTHING
    RETURNING "id"::text AS id`
  return inserite.length
}

/** Un documento alla volta: sono file (fino a 20 MB), non si impilano in una sola istruzione. */
export const inserisciDocumentiArchivio: InserisciBlocco<RecordDocumentoArchivio> = async (
  tx: Tx,
  documenti: readonly RecordDocumentoArchivio[],
  c: ContestoBlocco
): Promise<number> => {
  const archivioId = await assicuraArchivio(tx, c)
  let inseriti = 0
  for (const d of documenti) {
    inseriti += await tx.$executeRaw`
      INSERT INTO "documenti_archivio_importato"
        ("tenant_id", "archivio_id", "tipo", "anno_riferimento", "nome_file", "mime", "dimensione",
         "sha256", "contenuto")
      VALUES (${c.tenantId}::uuid, ${archivioId}::uuid, ${d.tipo}, ${d.annoRiferimento}::integer,
              ${d.nomeFile}, ${d.mime}, ${d.dimensione}::integer, ${d.sha256}, ${d.contenuto})
      ON CONFLICT ("archivio_id", "sha256") DO NOTHING`
  }
  return inseriti
}
