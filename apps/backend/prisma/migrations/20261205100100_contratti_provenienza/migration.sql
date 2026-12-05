-- Import dal gestionale precedente, pezzo I12b: provenienza immutabile su clienti, contratti, elenchi, righe
-- di addebito e marcatori del pregresso.
--
-- Cosa fa (stesso schema di `20261204170000_addebiti_provenienza`, su cinque tabelle):
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. per `clienti`, `contratti_cliente`, `elenchi_addebiti`, `righe_addebito`,
--      `marcatori_addebiti_fatturati`: tre colonne NULL (nessun backfill, nessun default: le righe esistenti
--      restano non importate) `import_source` VARCHAR(30), `legacy_key` VARCHAR(200), `lotto_import_id` UUID;
--      CHECK `<tabella>_provenienza_check` (tutte e tre NULL oppure tutte e tre valorizzate, con
--      `import_source` = 'LEGACY' e chiave nel formato `^[0-9]{4}\|[^|]+(\|[^|]+)+$`); unico PARZIALE
--      `<tabella>_tenant_import_legacy_key` su `(tenant_id, import_source, legacy_key) WHERE import_source IS NOT
--      NULL`; FK composta `<tabella>_lotto_import_fkey` verso `lotti_import(id, tenant_id)` NO ACTION; trigger
--      `<tabella>_provenienza_immutabile` con la funzione `provenienza_import_immutabile()` della migration
--      20261114140200;
--   3. `marcatori_addebiti_fatturati`: `documento_id` e `riga_documento_id` diventano NULLABLE, con CHECK
--      `marcatori_documento_o_provenienza`: un marcatore ha il documento che lo ha prodotto (e la sua riga)
--      OPPURE la provenienza di un import, mai entrambi e mai nessuno. Il marcatore importato dice «fatturato
--      fuori da WasteFlow»: la fatturazione lo legge come qualunque altro (stesso unico
--      `(tenant, riga, tipo, chiave)`), gli annulli di documento non lo toccano (cercano per `documento_id`).
--      Le FK composite verso documento e riga documento sono MATCH SIMPLE: con colonne NULL non si controllano;
--   4. la funzione `annulla_lotto_import` rifiuta con WS016 anche i lotti `CONTRATTI` (il suo annullamento non
--      cancella queste tabelle: annullarli lascerebbe i dati in azienda con un lotto ANNULLATO). La funzione si
--      riscrive PARTENDO DALLA SUA DEFINIZIONE ATTUALE (`pg_get_functiondef`) con una sola sostituzione del testo:
--      se il testo atteso non c'e', la migration fallisce.
-- Additiva: nessuna colonna esistente cambia, nessun dato viene toccato. RLS invariata (le policy valgono per le
-- nuove colonne), nessuna tabella nuova, nessun grant nuovo.
--
-- Ripristino a mano (solo se non e' stato importato nulla, altrimenti si perde la provenienza), per ciascuna
-- tabella T fra le cinque:
--   DROP TRIGGER T_provenienza_immutabile ON T; DROP INDEX T_tenant_import_legacy_key;
--   ALTER TABLE T DROP CONSTRAINT T_provenienza_check, DROP CONSTRAINT T_lotto_import_fkey,
--     DROP COLUMN import_source, DROP COLUMN legacy_key, DROP COLUMN lotto_import_id;
-- e per i marcatori, prima: `DELETE FROM marcatori_addebiti_fatturati WHERE documento_id IS NULL;
--   ALTER TABLE marcatori_addebiti_fatturati DROP CONSTRAINT marcatori_documento_o_provenienza,
--   ALTER COLUMN documento_id SET NOT NULL, ALTER COLUMN riga_documento_id SET NOT NULL;`.
-- La funzione si riporta a `IN ('ADDEBITI', 'ARCHIVIO')` con lo stesso metodo.
-- Ripristino da migration fallita (P3009): transazionale; se `clienti` non ha la colonna `import_source`:
-- `npx prisma migrate resolve --rolled-back 20261205100100_contratti_provenienza`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

DO $migrazione$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clienti', 'contratti_cliente', 'elenchi_addebiti', 'righe_addebito',
                           'marcatori_addebiti_fatturati']
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "import_source" VARCHAR(30), ADD COLUMN "legacy_key" VARCHAR(200), ADD COLUMN "lotto_import_id" UUID', t);
    EXECUTE format($c$ALTER TABLE %I ADD CONSTRAINT %I CHECK (
      ("import_source" IS NULL AND "legacy_key" IS NULL AND "lotto_import_id" IS NULL)
      OR ("import_source" IS NOT NULL AND "import_source" IN ('LEGACY')
          AND "legacy_key" IS NOT NULL AND "legacy_key" ~ '^[0-9]{4}\|[^|]+(\|[^|]+)+$'
          AND char_length("legacy_key") <= 200
          AND "lotto_import_id" IS NOT NULL))$c$, t, t || '_provenienza_check');
    EXECUTE format('CREATE UNIQUE INDEX %I ON %I ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL',
      t || '_tenant_import_legacy_key', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("lotto_import_id", "tenant_id") REFERENCES "lotti_import"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION',
      t, t || '_lotto_import_fkey');
    EXECUTE format($c$CREATE TRIGGER %I
      AFTER UPDATE OF "import_source", "legacy_key", "lotto_import_id" ON %I
      FOR EACH ROW
      WHEN (OLD."import_source" IS DISTINCT FROM NEW."import_source"
         OR OLD."legacy_key" IS DISTINCT FROM NEW."legacy_key"
         OR OLD."lotto_import_id" IS DISTINCT FROM NEW."lotto_import_id")
      EXECUTE FUNCTION provenienza_import_immutabile()$c$, t || '_provenienza_immutabile', t);
  END LOOP;
END
$migrazione$;

-- Marcatori: il documento (e la sua riga) o la provenienza, mai entrambi e mai nessuno.
ALTER TABLE "marcatori_addebiti_fatturati"
  ALTER COLUMN "documento_id" DROP NOT NULL,
  ALTER COLUMN "riga_documento_id" DROP NOT NULL;

ALTER TABLE "marcatori_addebiti_fatturati" ADD CONSTRAINT "marcatori_documento_o_provenienza" CHECK (
  ("import_source" IS NULL AND "documento_id" IS NOT NULL AND "riga_documento_id" IS NOT NULL)
  OR ("import_source" IS NOT NULL AND "documento_id" IS NULL AND "riga_documento_id" IS NULL));

-- Annullamento dei lotti: CONTRATTI rifiutato con WS016, come ADDEBITI e ARCHIVIO.
DO $migrazione$
DECLARE
  v_def text;
  v_nuova text;
BEGIN
  SELECT pg_get_functiondef('annulla_lotto_import(uuid, uuid, uuid, text)'::regprocedure) INTO v_def;
  v_nuova := replace(v_def, 'l.ambito::text IN (''ADDEBITI'', ''ARCHIVIO'')', 'l.ambito::text IN (''ADDEBITI'', ''ARCHIVIO'', ''CONTRATTI'')');
  v_nuova := replace(v_nuova, 'i lotti ADDEBITI e ARCHIVIO non si annullano', 'i lotti ADDEBITI, ARCHIVIO e CONTRATTI non si annullano');
  IF v_nuova = v_def OR position('''CONTRATTI''' IN v_nuova) = 0 THEN
    RAISE EXCEPTION 'annulla_lotto_import: testo atteso non trovato, la funzione non e stata riscritta';
  END IF;
  EXECUTE v_nuova;
END
$migrazione$;
