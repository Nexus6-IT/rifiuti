-- Import dal gestionale precedente, pezzo I12a: provenienza immutabile anche sul catalogo addebiti.
--
-- Cosa fa (stesso schema di `20261123120000_giacenze_iniziali_provenienza_import`, su `addebiti`):
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. tre colonne NULL (nessun backfill, nessun default: gli addebiti esistenti restano non
--      importati): `import_source` VARCHAR(30), `legacy_key` VARCHAR(200), `lotto_import_id` UUID;
--   3. CHECK `addebiti_provenienza_check`: tutte e tre NULL oppure tutte e tre valorizzate, con
--      `import_source` = 'LEGACY' e `legacy_key` nel formato `^[0-9]{4}\|[^|]+(\|[^|]+)+$`;
--   4. unico PARZIALE `addebiti_tenant_import_legacy_key` su `(tenant_id, import_source, legacy_key)
--      WHERE import_source IS NOT NULL` (solo SQL: Prisma non rappresenta gli indici parziali). Chi
--      carica scrive `ON CONFLICT (tenant_id, import_source, legacy_key) WHERE import_source IS NOT
--      NULL DO NOTHING`. L'unico esistente `(tenant_id, codice)` resta: un addebito creato a mano con lo
--      stesso codice fa FALLIRE il blocco, non viene sovrascritto;
--   5. FK composta `addebiti_lotto_import_fkey` `(lotto_import_id, tenant_id) -> lotti_import(id,
--      tenant_id)`, NO ACTION;
--   6. trigger `addebiti_provenienza_immutabile` (AFTER UPDATE ... WHEN) con la funzione
--      `provenienza_import_immutabile()` gia' creata dalla migration 20261114140200.
-- I sei prezzi (`prezzi_listino_addebito`) non hanno una provenienza propria: nascono e cadono con
-- l'addebito (FK in cascata).
-- Additiva: nessuna colonna esistente cambia, nessun dato viene toccato. RLS invariata (le policy di
-- `20261102300000_listino_archivio_addebiti` valgono per le nuove colonne) e nessun grant nuovo.
--
-- Ripristino a mano (solo se nessun addebito e' stato importato, altrimenti si perde la provenienza):
--   DROP TRIGGER addebiti_provenienza_immutabile ON addebiti;
--   DROP INDEX addebiti_tenant_import_legacy_key;
--   ALTER TABLE addebiti DROP CONSTRAINT addebiti_provenienza_check,
--     DROP CONSTRAINT addebiti_lotto_import_fkey, DROP COLUMN import_source,
--     DROP COLUMN legacy_key, DROP COLUMN lotto_import_id;
-- Ripristino da migration fallita (P3009): transazionale; se `addebiti` non ha la colonna
-- `import_source`: `npx prisma migrate resolve --rolled-back 20261204170000_addebiti_provenienza`,
-- poi si rilancia.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "addebiti"
  ADD COLUMN "import_source" VARCHAR(30),
  ADD COLUMN "legacy_key" VARCHAR(200),
  ADD COLUMN "lotto_import_id" UUID;

ALTER TABLE "addebiti" ADD CONSTRAINT "addebiti_provenienza_check" CHECK (
  ("import_source" IS NULL AND "legacy_key" IS NULL AND "lotto_import_id" IS NULL)
  OR ("import_source" IS NOT NULL AND "import_source" IN ('LEGACY')
      AND "legacy_key" IS NOT NULL AND "legacy_key" ~ '^[0-9]{4}\|[^|]+(\|[^|]+)+$'
      AND char_length("legacy_key") <= 200
      AND "lotto_import_id" IS NOT NULL));

CREATE UNIQUE INDEX "addebiti_tenant_import_legacy_key"
  ON "addebiti" ("tenant_id", "import_source", "legacy_key") WHERE "import_source" IS NOT NULL;

ALTER TABLE "addebiti" ADD CONSTRAINT "addebiti_lotto_import_fkey"
  FOREIGN KEY ("lotto_import_id", "tenant_id") REFERENCES "lotti_import"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

CREATE TRIGGER "addebiti_provenienza_immutabile"
  AFTER UPDATE OF "import_source", "legacy_key", "lotto_import_id" ON "addebiti"
  FOR EACH ROW
  WHEN (OLD."import_source" IS DISTINCT FROM NEW."import_source"
     OR OLD."legacy_key" IS DISTINCT FROM NEW."legacy_key"
     OR OLD."lotto_import_id" IS DISTINCT FROM NEW."lotto_import_id")
  EXECUTE FUNCTION provenienza_import_immutabile();
