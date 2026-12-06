-- Import dal gestionale precedente, seguiti I10 (V2) e I9 (L2): rinforzo di `annulla_lotto_import` e
-- isolamento dei flag di transazione fra annullamento e sblocco.
--
-- Cosa fa (due funzioni riscritte PARTENDO DALLA DEFINIZIONE ATTUALE con `pg_get_functiondef` e `replace`;
-- se un testo atteso non c'e' la migration fallisce con un `RAISE`, senza riscrivere nulla):
--   1. `annulla_lotto_import`, dopo i controlli sul lotto e prima di bloccare le sue righe, prende NELL'ORDINE:
--      a. gli advisory lock di transazione `hashtext('giacenza|<registro>|<cer canonico senza asterisco>')` delle giacenze
--         del lotto, in ordine di chiave (replica SQL di `chiaveLockGiacenza`, la stessa chiave che prende lo scarico in
--         `verificaGiacenza`): uno scarico che ha gia' letto la giacenza fa terminare l'annullamento DOPO di se' (il
--         controllo `giacenze_usate` lo vede), e uno scarico che parte dopo aspetta e rilegge la giacenza gia' cancellata;
--      b. `SELECT ... FROM registri_rifiuti WHERE id IN (registri delle giacenze del lotto) ORDER BY id FOR UPDATE`.
--         L'INSERT di un movimento prende `FOR KEY SHARE` sul registro (FK `registro_id`) e aspetta: copre gli scarichi
--         che NON prendono l'advisory (unita' non di massa) e ogni altro INSERT nel registro.
--      L'ordine (advisory, poi registro, poi righe) e' quello dello scarico: nessun ciclo. Restano «a lotto fermo»
--      i riferimenti senza FK (ricopie, FIR collegati, numeri vidimati, tratte, righe di fattura). Una transazione che
--      scrive in piu' registri in ordine diverso puo' finire in stallo (40P01) con un annullamento: si ripete.
--   2. `annulla_lotto_import` all'ingresso azzera `app.sblocco_import`, e `sblocca_importati` azzera
--      `app.annullamento_import`: un flag impostato a mano, o rimasto da un'altra funzione nella stessa
--      transazione, non si eredita. Il flag da solo non apre nulla gia' oggi (serve anche essere il proprietario
--      della funzione); questo toglie anche il caso residuo.
--   3. `sblocca_importati` riceve un commento (D6): il controllo SUPER_ADMIN lo impongono il controller
--      (`@Roles('SUPER_ADMIN')`) e il caso d'uso (`controllaRuolo`), non la funzione SQL (la RLS FORCE su `users`
--      renderebbe delicata una lettura del ruolo di piattaforma qui dentro).
-- Additiva: nessuna tabella, nessun dato, nessun grant (il `CREATE OR REPLACE` mantiene proprietario, ACL e
-- `SECURITY DEFINER`).
--
-- Ripristino a mano: riportare le due funzioni al testo di `20261204190000_import_annullamento` (con la modifica
-- di `20261205100100_contratti_provenienza`) e `20261204160000_import_sblocco`, poi
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261206100100_import_annullamento_rinforzo';
-- Ripristino da migration fallita (P3009): transazionale; se `pg_get_functiondef('annulla_lotto_import(uuid,uuid,uuid,text)'::regprocedure)`
-- non contiene `registri_rifiuti`: `npx prisma migrate resolve --rolled-back 20261206100100_import_annullamento_rinforzo`.

SET LOCAL lock_timeout = '5s';

DO $migrazione$
DECLARE
  v_def text;
  v_nuova text;
  v_ancora_ingresso constant text := E'BEGIN\n  IF p_tenant IS NULL OR v_attivo IS NULL OR p_tenant IS DISTINCT FROM v_attivo THEN';
  v_ancora_righe constant text := E'  -- M2: le righe del lotto si bloccano PRIMA dei controlli';
BEGIN
  -- annulla_lotto_import
  SELECT pg_get_functiondef('annulla_lotto_import(uuid, uuid, uuid, text)'::regprocedure) INTO v_def;
  IF (length(v_def) - length(replace(v_def, v_ancora_ingresso, ''))) <> length(v_ancora_ingresso)
     OR (length(v_def) - length(replace(v_def, v_ancora_righe, ''))) <> length(v_ancora_righe) THEN
    RAISE EXCEPTION 'annulla_lotto_import: testo atteso non trovato (o non unico), la funzione non e stata riscritta';
  END IF;
  v_nuova := replace(v_def, v_ancora_ingresso,
    E'BEGIN\n  -- Un flag dello sblocco, impostato a mano o rimasto da un''altra funzione, non si eredita qui.\n'
    || E'  PERFORM set_config(''app.sblocco_import'', '''', true);\n  IF p_tenant IS NULL OR v_attivo IS NULL OR p_tenant IS DISTINCT FROM v_attivo THEN');
  v_nuova := replace(v_nuova, v_ancora_righe,
    E'  -- V2a: advisory lock delle giacenze del lotto (stessa chiave dello scarico, `chiaveLockGiacenza`), in ordine di chiave,\n'
    || E'  -- PRIMA del lock sul registro (stesso ordine dello scarico: advisory, poi registro).\n'
    || E'  DECLARE v_k text;\n'
    || E'  BEGIN\n'
    || E'    FOR v_k IN\n'
    || E'      SELECT k FROM (SELECT DISTINCT ''giacenza|'' || gi.registro_id::text || ''|'' || regexp_replace(\n'
    || E'        CASE WHEN length(regexp_replace(gi.cer_code, ''[^0-9]'', '''', ''g'')) = 6\n'
    || E'          THEN regexp_replace(regexp_replace(gi.cer_code, ''[^0-9]'', '''', ''g''), ''^(..)(..)(..)$'', ''\\1 \\2 \\3'')\n'
    || E'          ELSE btrim(upper(gi.cer_code)) END, ''\\*$'', '''') AS k\n'
    || E'        FROM giacenze_iniziali gi WHERE gi.tenant_id = p_tenant AND gi.lotto_import_id = p_lotto\n'
    || E'        ) x ORDER BY k COLLATE "C"\n'
    || E'    LOOP\n'
    || E'      PERFORM pg_advisory_xact_lock(hashtext(v_k));\n'
    || E'    END LOOP;\n'
    || E'  END;\n\n'
    || E'  -- V2b: i registri delle giacenze del lotto si bloccano FOR UPDATE. L''INSERT di uno scarico prende FOR KEY SHARE sul\n'
    || E'  -- registro (FK `registro_id`) e aspetta: dopo il commit il controllo `giacenze_usate` lo vede. Prima di ogni altro\n'
    || E'  -- lock sulle righe, sempre nello stesso ordine (per id).\n'
    || E'  PERFORM 1 FROM registri_rifiuti WHERE tenant_id = p_tenant AND id IN (\n'
    || E'    SELECT gi.registro_id FROM giacenze_iniziali gi WHERE gi.tenant_id = p_tenant AND gi.lotto_import_id = p_lotto)\n'
    || E'    ORDER BY id FOR UPDATE;\n\n'
    || v_ancora_righe);
  IF v_nuova = v_def OR position('FROM registri_rifiuti' IN v_nuova) = 0 THEN
    RAISE EXCEPTION 'annulla_lotto_import: la funzione non e stata riscritta';
  END IF;
  EXECUTE v_nuova;

  -- sblocca_importati
  SELECT pg_get_functiondef('sblocca_importati(uuid, uuid, uuid, integer, uuid)'::regprocedure) INTO v_def;
  IF (length(v_def) - length(replace(v_def, v_ancora_ingresso, ''))) <> length(v_ancora_ingresso) THEN
    RAISE EXCEPTION 'sblocca_importati: testo atteso non trovato (o non unico), la funzione non e stata riscritta';
  END IF;
  v_nuova := replace(v_def, v_ancora_ingresso,
    E'BEGIN\n  -- Il ruolo SUPER_ADMIN NON si controlla qui: lo impongono il controller (@Roles) e il caso d''uso (controllaRuolo).\n'
    || E'  -- Un flag dell''annullamento, impostato a mano o rimasto da un''altra funzione, non si eredita.\n'
    || E'  PERFORM set_config(''app.annullamento_import'', '''', true);\n  IF p_tenant IS NULL OR v_attivo IS NULL OR p_tenant IS DISTINCT FROM v_attivo THEN');
  IF v_nuova = v_def THEN
    RAISE EXCEPTION 'sblocca_importati: la funzione non e stata riscritta';
  END IF;
  EXECUTE v_nuova;
END
$migrazione$;
