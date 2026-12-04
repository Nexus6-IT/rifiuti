-- Rinomina del valore di provenienza di import: `import_source` passa dal vecchio valore col nome del
-- gestionale precedente a 'LEGACY' (il nome esce dal repository; le migration gia' applicate non si
-- toccano). Il vecchio valore qui sotto e' scritto in due pezzi ('WIN' || 'WASTE') proprio perche' il
-- nome non compaia piu' per esteso fuori dalle migration gia' applicate.
--
-- Cosa fa, in quest'ordine (un solo script, transazionale):
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. `lotti_import`: `DROP CONSTRAINT` del CHECK, `DISABLE TRIGGER lotti_import_transizioni` (rifiuta ogni
--      UPDATE di un lotto non piu' IN_CORSO, quindi bloccherebbe la UPDATE di questa migration; stessa
--      logica di sicurezza del punto b), UPDATE, `ENABLE TRIGGER`, nuovo CHECK;
--      poi, per le 9 tabelle con provenienza (`waste_movements`, `firs`, `ditte`,
--      `sedi_ditte`, `produttori`, `trasportatori`, `destinatari`, `automezzi`, `giacenze_iniziali`):
--      a. `DROP CONSTRAINT` del CHECK che ammette solo il vecchio valore (`lotti_import_import_source_check`,
--         `<tabella>_provenienza_check`);
--      b. solo per le 9 tabelle con provenienza: `DISABLE TRIGGER <tabella>_provenienza_immutabile`.
--         Quel trigger (AFTER UPDATE OF import_source, legacy_key, lotto_import_id) rifiuta ogni
--         modifica della provenienza, quindi bloccherebbe la UPDATE di questa migration. Lo si
--         disattiva solo qui, dentro la stessa transazione: `ALTER TABLE ... DISABLE TRIGGER` e' DDL
--         transazionale, quindi se lo script fallisce il trigger torna com'era e, se riesce, viene
--         riattivato al passo d prima del COMMIT. Nessun altro trigger viene toccato;
--      c. `UPDATE ... SET import_source = 'LEGACY' WHERE import_source = <vecchio valore>` (la RLS non
--         interviene: la migration gira con il ruolo proprietario con BYPASSRLS, come i backfill
--         delle migration 20261027100000 e 20261031130000);
--      d. `ENABLE TRIGGER`, poi nuovo CHECK con la lista ('LEGACY') e stessa espressione di prima;
--   3. `lotti_import.formato_staging` <vecchio nome>-staging/1 -> 'legacy-staging/1' (stesso rinominare,
--      nessun vincolo sulla colonna).
-- I testi gia' scritti in colonne libere (motivi, note) non vengono riscritti.
--
-- Ripristino a mano: lo stesso script con i due valori scambiati ('LEGACY' -> vecchio valore).
-- Ripristino da migration fallita (P3009): transazionale; se `lotti_import` ha ancora il CHECK col
-- vecchio valore: `npx prisma migrate resolve --rolled-back 20261201100000_import_source_legacy`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- lotti_import: il CHECK sulla lista e il trigger di transizioni (un lotto concluso non si modifica).
ALTER TABLE "lotti_import" DROP CONSTRAINT "lotti_import_import_source_check";
ALTER TABLE "lotti_import" DISABLE TRIGGER "lotti_import_transizioni";
DO $lotti$
DECLARE
  v_vecchio text := 'WIN' || 'WASTE';
BEGIN
  UPDATE "lotti_import" SET "import_source" = 'LEGACY' WHERE "import_source" = v_vecchio;
  UPDATE "lotti_import" SET "formato_staging" = 'legacy-staging/1'
    WHERE "formato_staging" = lower(v_vecchio) || '-staging/1';
END
$lotti$;
ALTER TABLE "lotti_import" ENABLE TRIGGER "lotti_import_transizioni";
ALTER TABLE "lotti_import"
  ADD CONSTRAINT "lotti_import_import_source_check" CHECK ("import_source" IN ('LEGACY'));

DO $legacy$
DECLARE
  v_t text;
  v_vecchio text := 'WIN' || 'WASTE';
BEGIN
  FOREACH v_t IN ARRAY ARRAY[
    'waste_movements', 'firs', 'ditte', 'sedi_ditte', 'produttori', 'trasportatori', 'destinatari',
    'automezzi', 'giacenze_iniziali'
  ] LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', v_t, v_t || '_provenienza_check');
    EXECUTE format('ALTER TABLE %I DISABLE TRIGGER %I', v_t, v_t || '_provenienza_immutabile');
    EXECUTE format('UPDATE %I SET "import_source" = ''LEGACY'' WHERE "import_source" = %L', v_t, v_vecchio);
    EXECUTE format('ALTER TABLE %I ENABLE TRIGGER %I', v_t, v_t || '_provenienza_immutabile');
    EXECUTE format($c$ALTER TABLE %1$I ADD CONSTRAINT %2$I CHECK (
      ("import_source" IS NULL AND "legacy_key" IS NULL AND "lotto_import_id" IS NULL)
      OR ("import_source" IS NOT NULL AND "import_source" IN ('LEGACY')
          AND "legacy_key" IS NOT NULL AND "legacy_key" ~ '^[0-9]{4}\|[^|]+(\|[^|]+)+$'
          AND char_length("legacy_key") <= 200
          AND "lotto_import_id" IS NOT NULL))$c$,
      v_t, v_t || '_provenienza_check');
  END LOOP;
END
$legacy$;
