-- Import dal gestionale precedente, I10 (piano import 4.6, Q6): annullamento di un lotto importato.
--
-- Cosa fa, in quest'ordine (un solo script, transazionale):
--   1. `SET LOCAL lock_timeout = '5s'`; crea `annullamenti_lotto_import`: la traccia dell'annullamento, una
--      riga per lotto (chi, quando, motivo, stato precedente, quante righe sono state cancellate per
--      tabella). Insert-only e scritta SOLO dalla funzione del punto 4: un trigger rifiuta ogni INSERT
--      fatto fuori da essa, anche dal proprietario;
--   2. crea `annullamento_import_consentito(lotto)`: vero solo se il flag di transazione
--      `app.annullamento_import` e' quello del lotto E chi scrive e' il proprietario della funzione del
--      punto 4 (il ruolo applicativo puo' impostare un flag a mano ma non diventa il proprietario: il
--      flag da solo non apre nulla), stesso schema di `sblocco_importati_consentito` (I9);
--   3. riscrive il trigger `lotti_import_transizioni`: un lotto non `IN_CORSO` resta immodificabile, con
--      una sola eccezione, `COMPLETATO` o `FALLITO` -> `ANNULLATO` con il flag del punto 2 e le altre
--      colonne invariate; riscrive `movimenti_trasmissione_rentri_no_delete` (la riga `DA_RICONCILIARE` di un
--      movimento importato si cancella solo con il flag); aggiunge sulle SOLE tabelle dei dati legali
--      (movimenti, FIR, giacenze iniziali) un trigger `<tabella>_importato_no_delete` (BEFORE DELETE ... WHEN `import_source IS NOT NULL`):
--      una riga importata di quelle tabelle non si cancella mai, neppure dal proprietario, se non con il flag dell'annullamento (o, per le pulizie
--      di prova e gli script di manutenzione, con quello di `tenants_registro_protetto`, accettato solo da un superuser). Le anagrafiche importate
--      (ditte, sedi, produttori, trasportatori, destinatari, automezzi) NON sono protette: si eliminano dall'app come le altre, con i
--      controlli di sempre (decisione del 04/12). Passa ogni cancellazione a profondita' di trigger maggiore di 1, non solo la
--      cascata dell'azienda (es. una sede importata sotto una ditta non importata): oggi l'app non ha un percorso che lo faccia;
--   4. crea la funzione `annulla_lotto_import(azienda, lotto, utente, motivo)`, `SECURITY DEFINER` con
--      `search_path` fisso. Controlla: azienda attiva (`app.tenant_id` = parametro), parametri, motivo
--      (10-500 caratteri), lotto esistente (lock `FOR UPDATE`), `COMPLETATO` o `FALLITO`, non gia
--      annullato, nessuna riga sbloccata (nessuno sblocco, nessuna riga fuori da `DA_RICONCILIARE`, nessun FIR
--      sbloccato) e che NULLA dipenda dal lotto: ogni chiave esterna verso le nove tabelle (cercata nel
--      catalogo, quindi anche quelle aggiunte in futuro) da record non del lotto, piu' i riferimenti senza
--      chiave esterna (ricopie e FIR collegati dal registro, numeri FIR vidimati, righe di fattura, tratte dei
--      FIR). Se qualcosa dipende dal lotto rifiuta con l'elenco delle dipendenze per categoria
--      (correzioni, legami, abbinamenti, ricopie, fir_collegati, altri_lotti, non_importati:<tabella>).
--      Altrimenti imposta il flag, cancella in ordine di dipendenza (riga di blocco dei movimenti,
--      movimenti, FIR, giacenze, automezzi, ruoli, sedi, ditte), porta il lotto a `ANNULLATO`, scrive la traccia e
--      restituisce i conteggi in JSON. Non cancella i rapporti di riconciliazione, i campioni e i verbali:
--      restano come prova di cio' che era stato caricato;
--   5. permessi: `EXECUTE` revocato a PUBLIC; il GRANT al solo ruolo applicativo sta in
--      `prisma/sql/ruoli-db.sql` (alla prima `migrate deploy` il ruolo puo' non esistere ancora; qui si
--      concede solo se esiste); RLS ENABLE + FORCE e le policy `isolamento_azienda` e `sola_lettura`.
--
-- Errori della funzione (SQLSTATE): WS010 lotto inesistente, WS011 lotto non annullabile per stato, WS012
-- gia annullato, WS013 righe sbloccate, WS014 dipendenze, WS015 motivo non valido, WS016 ambito senza annullamento (ADDEBITI, ARCHIVIO); 42501 azienda diversa
-- da quella attiva, 22004 parametri mancanti.
--
-- Additiva: una tabella nuova, una funzione nuova e quattro funzioni di trigger riscritte o nuove. Nessun
-- backfill. I trigger di cancellazione sulle righe importate non cambiano il comportamento delle righe non
-- importate (la clausola WHEN le esclude).
--
-- Ripristino a mano (solo se nessun lotto e' stato annullato: la traccia e' la prova dell'annullamento):
--   DROP TABLE annullamenti_lotto_import;
--   DROP FUNCTION annulla_lotto_import(uuid, uuid, uuid, text);
--   per waste_movements, firs, giacenze_iniziali: DROP TRIGGER <tabella>_importato_no_delete ON <tabella>;
--   DROP FUNCTION importato_no_delete();
--   DROP FUNCTION annullamenti_lotto_import_solo_dalla_funzione(), annullamenti_lotto_import_no_modifica(),
--     annullamenti_lotto_import_no_delete();
--   riscrivere `lotti_import_transizioni` come in `20261114140500_lotti_import_transizioni` e
--   `movimenti_trasmissione_rentri_no_delete` come in `20261101500000_trasmissione_registro_rentri` (nessuna eccezione per il flag),
--   poi DROP FUNCTION annullamento_import_consentito(uuid);
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204190000_import_annullamento';
-- Ripristino da migration fallita (P3009): transazionale; se `to_regclass('public.annullamenti_lotto_import')` e'
-- NULL: `npx prisma migrate resolve --rolled-back 20261204190000_import_annullamento`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- 1. Traccia dell'annullamento.
CREATE TABLE "annullamenti_lotto_import" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "lotto_import_id" UUID NOT NULL,
  "annullato_da" UUID NOT NULL,
  "annullato_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "motivo" VARCHAR(500) NOT NULL,
  "stato_precedente" VARCHAR(20) NOT NULL,
  "conteggi" JSONB NOT NULL,
  CONSTRAINT "annullamenti_lotto_import_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "annullamenti_lotto_import_motivo_check" CHECK (char_length(btrim("motivo")) >= 10),
  CONSTRAINT "annullamenti_lotto_import_stato_check" CHECK ("stato_precedente" IN ('COMPLETATO', 'FALLITO'))
);

-- Un lotto si annulla una volta sola.
CREATE UNIQUE INDEX "annullamenti_lotto_import_lotto_import_id_key" ON "annullamenti_lotto_import"("lotto_import_id");
CREATE INDEX "annullamenti_lotto_import_tenant_id_idx" ON "annullamenti_lotto_import"("tenant_id");

ALTER TABLE "annullamenti_lotto_import"
  ADD CONSTRAINT "annullamenti_lotto_import_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "annullamenti_lotto_import"
  ADD CONSTRAINT "annullamenti_lotto_import_lotto_fkey"
  FOREIGN KEY ("lotto_import_id", "tenant_id") REFERENCES "lotti_import"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- NB (L7): il controllo vale per OGNI funzione SECURITY DEFINER dello stesso proprietario. Oggi nessun'altra scrive su queste
-- tabelle; una futura funzione definer che lo facesse aprirebbe la porta a chi imposta `app.annullamento_import` a mano.
-- 2. Il flag da solo non basta: serve anche che chi scrive sia il proprietario della funzione di annullamento.
CREATE FUNCTION annullamento_import_consentito(p_lotto uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_proprietario name;
BEGIN
  IF p_lotto IS NULL OR current_setting('app.annullamento_import', true) IS DISTINCT FROM p_lotto::text THEN
    RETURN false;
  END IF;
  SELECT pg_get_userbyid(p.proowner) INTO v_proprietario
    FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.annulla_lotto_import(uuid,uuid,uuid,text)');
  RETURN v_proprietario IS NOT NULL AND current_user = v_proprietario;
END
$fn$;

-- 3a. Un lotto concluso non si modifica, salvo l'annullamento della funzione.
CREATE OR REPLACE FUNCTION lotti_import_transizioni() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF OLD.stato = 'IN_CORSO' AND NEW.stato = 'ANNULLATO' THEN
    -- Da un lotto in corso non si annulla: ANNULLATO e' solo della funzione, da un lotto concluso.
    RAISE EXCEPTION 'il lotto di import % e'' in corso: non si annulla', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.stato <> 'IN_CORSO' THEN
    IF OLD.stato IN ('COMPLETATO', 'FALLITO') AND NEW.stato = 'ANNULLATO'
       AND annullamento_import_consentito(OLD.id)
       AND NEW.id = OLD.id AND NEW.tenant_id = OLD.tenant_id AND NEW.ambito = OLD.ambito
       AND NEW.archivio = OLD.archivio AND NEW.hash_staging = OLD.hash_staging
       AND NEW.import_source = OLD.import_source AND NEW.conteggi IS NOT DISTINCT FROM OLD.conteggi THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'il lotto di import % e'' gia'' concluso (%): non si modifica', OLD.id, OLD.stato
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$fn$;

-- 3b. La riga di blocco di un movimento importato si cancella solo dentro l'annullamento del suo lotto.
CREATE OR REPLACE FUNCTION movimenti_trasmissione_rentri_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_lotto uuid;
BEGIN
  IF OLD.stato NOT IN ('DA_TRASMETTERE', 'RIFIUTATA', 'NON_TRASMISSIBILE')
     AND pg_trigger_depth() = 1 THEN
    IF OLD.origine = 'IMPORTAZIONE' AND OLD.stato = 'DA_RICONCILIARE' THEN
      SELECT m.lotto_import_id INTO v_lotto
        FROM waste_movements m WHERE m.id = OLD.movimento_id AND m.tenant_id = OLD.tenant_id;
      IF annullamento_import_consentito(v_lotto) THEN
        RETURN OLD;
      END IF;
    END IF;
    RAISE EXCEPTION 'movimenti_trasmissione_rentri: una riga % non si cancella', OLD.stato
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;

-- 3c. Una riga importata non si cancella: solo la funzione di annullamento (o la cascata dell'azienda).
-- Resta la porta delle pulizie di prova e degli script di manutenzione, la stessa di `tenants_registro_protetto`:
-- flag `app.consenti_cancellazione_azienda = 'on'` accettato SOLO da una sessione superuser.
CREATE FUNCTION importato_no_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 AND NOT annullamento_import_consentito(OLD.lotto_import_id)
     AND NOT (current_setting('app.consenti_cancellazione_azienda', true) = 'on'
              AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = session_user AND rolsuper)) THEN
    RAISE EXCEPTION '%: una riga importata non si cancella (annullare il lotto di import)', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;

DO $trg$
DECLARE
  v_t text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY[
    'waste_movements', 'firs', 'giacenze_iniziali'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW WHEN (OLD."import_source" IS NOT NULL) EXECUTE FUNCTION importato_no_delete()',
      v_t || '_importato_no_delete', v_t);
  END LOOP;
END
$trg$;

-- La traccia: insert-only, scritta solo dalla funzione di annullamento.
CREATE FUNCTION annullamenti_lotto_import_solo_dalla_funzione() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT annullamento_import_consentito(NEW.lotto_import_id) THEN
    RAISE EXCEPTION 'annullamenti_lotto_import: si scrive solo dalla funzione annulla_lotto_import'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "annullamenti_lotto_import_solo_dalla_funzione"
  BEFORE INSERT ON "annullamenti_lotto_import"
  FOR EACH ROW EXECUTE FUNCTION annullamenti_lotto_import_solo_dalla_funzione();

CREATE FUNCTION annullamenti_lotto_import_no_modifica() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'annullamenti_lotto_import: insert-only, la traccia dell''annullamento non si modifica'
    USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER "annullamenti_lotto_import_no_update"
  BEFORE UPDATE ON "annullamenti_lotto_import"
  FOR EACH ROW EXECUTE FUNCTION annullamenti_lotto_import_no_modifica();

-- DELETE diretto vietato (profondita' di trigger 1); la cascata dell'azienda e' un'azione RI e passa.
CREATE FUNCTION annullamenti_lotto_import_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'annullamenti_lotto_import: non si cancella (e'' la traccia dell''annullamento)'
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;
CREATE TRIGGER "annullamenti_lotto_import_no_delete"
  BEFORE DELETE ON "annullamenti_lotto_import"
  FOR EACH ROW EXECUTE FUNCTION annullamenti_lotto_import_no_delete();

-- 4. La funzione di annullamento.
CREATE FUNCTION annulla_lotto_import(
  p_tenant uuid, p_lotto uuid, p_utente uuid, p_motivo text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_attivo uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_motivo text := btrim(p_motivo);
  v_stato text;
  v_tabelle text[] := ARRAY[
    'ditte', 'sedi_ditte', 'produttori', 'trasportatori', 'destinatari', 'automezzi',
    'giacenze_iniziali', 'waste_movements', 'firs'];
  v_r record;
  v_n bigint;
  v_altri bigint;
  v_da text;
  v_cat text;
  v_dip jsonb := '{}'::jsonb;
  v_canc jsonb := '{}'::jsonb;
  v_id uuid;
BEGIN
  IF p_tenant IS NULL OR v_attivo IS NULL OR p_tenant IS DISTINCT FROM v_attivo THEN
    RAISE EXCEPTION 'annulla_lotto_import: azienda diversa da quella attiva' USING ERRCODE = '42501';
  END IF;
  IF p_lotto IS NULL OR p_utente IS NULL THEN
    RAISE EXCEPTION 'annulla_lotto_import: parametri mancanti' USING ERRCODE = '22004';
  END IF;
  IF v_motivo IS NULL OR char_length(v_motivo) < 10 OR char_length(v_motivo) > 500 THEN
    RAISE EXCEPTION 'annulla_lotto_import: il motivo e obbligatorio (da 10 a 500 caratteri)' USING ERRCODE = 'WS015';
  END IF;

  -- Il lotto si blocca per tutta la transazione: due annullamenti insieme si accodano e il secondo lo
  -- trova gia annullato.
  SELECT l.stato::text INTO v_stato
    FROM lotti_import l WHERE l.id = p_lotto AND l.tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'annulla_lotto_import: lotto inesistente' USING ERRCODE = 'WS010';
  END IF;
  IF v_stato = 'ANNULLATO' THEN
    RAISE EXCEPTION 'annulla_lotto_import: il lotto e gia annullato' USING ERRCODE = 'WS012';
  END IF;
  IF v_stato NOT IN ('COMPLETATO', 'FALLITO') THEN
    RAISE EXCEPTION 'annulla_lotto_import: il lotto non e COMPLETATO ne FALLITO (%)', v_stato USING ERRCODE = 'WS011';
  END IF;
  -- I lotti ADDEBITI (I12a) e ARCHIVIO (I11) scrivono in tabelle che questa funzione non cancella: annullarli lascerebbe i
  -- dati in azienda con un lotto ANNULLATO. Finche' non hanno il proprio annullamento, la funzione li rifiuta.
  IF EXISTS (SELECT 1 FROM lotti_import l WHERE l.id = p_lotto AND l.tenant_id = p_tenant AND l.ambito::text IN ('ADDEBITI', 'ARCHIVIO')) THEN
    RAISE EXCEPTION 'annulla_lotto_import: i lotti ADDEBITI e ARCHIVIO non si annullano con questa funzione' USING ERRCODE = 'WS016';
  END IF;

  -- M2: le righe del lotto si bloccano PRIMA dei controlli, nello stesso ordine delle DELETE. Un INSERT con chiave esterna
  -- verso una riga del lotto prende FOR KEY SHARE e aspetta; dopo il commit i controlli sotto lo vedono e rifiutano,
  -- invece di lasciare che la CASCADE lo cancelli in silenzio. Restano scoperti solo i riferimenti senza chiave esterna
  -- (ricopie, FIR collegati, numeri vidimati, tratte, righe di fattura).
  PERFORM 1 FROM movimenti_trasmissione_rentri t JOIN waste_movements m ON m.id = t.movimento_id AND m.tenant_id = t.tenant_id
    WHERE t.tenant_id = p_tenant AND m.lotto_import_id = p_lotto ORDER BY t.id FOR UPDATE OF t;
  PERFORM 1 FROM waste_movements WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM firs WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM giacenze_iniziali WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM automezzi WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM produttori WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM trasportatori WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM destinatari WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM sedi_ditte WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;
  PERFORM 1 FROM ditte WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto ORDER BY id FOR UPDATE;

  -- Righe sbloccate: lo sblocco non si annulla (I9). Basta una riga.
  IF EXISTS (SELECT 1 FROM sblocchi_import s WHERE s.lotto_import_id = p_lotto AND s.tenant_id = p_tenant)
     OR EXISTS (
       SELECT 1 FROM movimenti_trasmissione_rentri t
         JOIN waste_movements m ON m.id = t.movimento_id AND m.tenant_id = t.tenant_id
         WHERE t.tenant_id = p_tenant AND m.lotto_import_id = p_lotto
           AND (t.stato <> 'DA_RICONCILIARE' OR t.origine <> 'IMPORTAZIONE'))
     OR EXISTS (
       SELECT 1 FROM firs f
         WHERE f.tenant_id = p_tenant AND f.lotto_import_id = p_lotto AND NOT f.bloccato_invio) THEN
    RAISE EXCEPTION 'annulla_lotto_import: il lotto ha righe sbloccate: non si annulla' USING ERRCODE = 'WS013';
  END IF;

  -- Dipendenze con chiave esterna: tutte le FK verso le nove tabelle, dal catalogo. Una riga figlia
  -- conta se non e' una riga di QUESTO lotto (le figlie dello stesso lotto si cancellano con lui).
  FOR v_r IN
    SELECT c.conname::text AS conname,
           c.conrelid::regclass::text AS figlia,
           c.confrelid::regclass::text AS madre,
           (SELECT string_agg(format('c.%I = p.%I', fa.attname, ma.attname), ' AND ' ORDER BY k.ord)
              FROM unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(f, m, ord)
              JOIN pg_attribute fa ON fa.attrelid = c.conrelid AND fa.attnum = k.f
              JOIN pg_attribute ma ON ma.attrelid = c.confrelid AND ma.attnum = k.m) AS cond
      FROM pg_constraint c
      WHERE c.contype = 'f'
        AND c.confrelid::regclass::text = ANY (v_tabelle)
        AND c.conrelid::regclass::text <> 'movimenti_trasmissione_rentri'
      ORDER BY 2, 1
  LOOP
    v_da := format(
      'FROM %s c WHERE EXISTS (SELECT 1 FROM %s p WHERE p.lotto_import_id = $1 AND p.tenant_id = $2 AND %s)',
      v_r.figlia, v_r.madre, v_r.cond);
    IF v_r.figlia = ANY (v_tabelle) THEN
      -- Figlia con provenienza: conta se e' di un altro lotto o non importata (le figlie di QUESTO lotto
      -- si cancellano con lui).
      EXECUTE 'SELECT count(*) ' || v_da || ' AND c.lotto_import_id IS NOT NULL AND c.lotto_import_id <> $1'
        INTO v_altri USING p_lotto, p_tenant;
      EXECUTE 'SELECT count(*) ' || v_da || ' AND c.lotto_import_id IS NULL'
        INTO v_n USING p_lotto, p_tenant;
      IF v_r.conname IN ('waste_movements_rettificato_fkey', 'waste_movements_originale_fkey') THEN
        v_altri := v_altri + v_n;
        v_n := 0;
        v_cat := 'correzioni';
      ELSE
        v_cat := 'altri_lotti';
      END IF;
      IF v_altri > 0 THEN
        v_dip := v_dip || jsonb_build_object(v_cat, COALESCE((v_dip ->> v_cat)::bigint, 0) + v_altri);
      END IF;
      IF v_n > 0 THEN
        v_cat := 'non_importati:' || v_r.figlia;
        v_dip := v_dip || jsonb_build_object(v_cat, COALESCE((v_dip ->> v_cat)::bigint, 0) + v_n);
      END IF;
    ELSE
      EXECUTE 'SELECT count(*) ' || v_da INTO v_n USING p_lotto, p_tenant;
      IF v_n > 0 THEN
        v_cat := CASE v_r.figlia
          WHEN 'legami_movimento' THEN 'legami'
          WHEN 'abbinamenti_carico_scarico' THEN 'abbinamenti'
          ELSE 'non_importati:' || v_r.figlia END;
        v_dip := v_dip || jsonb_build_object(v_cat, COALESCE((v_dip ->> v_cat)::bigint, 0) + v_n);
      END IF;
    END IF;
  END LOOP;

  -- Dipendenze senza chiave esterna.
  -- Ricopie nel registro: un movimento nato dalla ricopia di un FIR del lotto.
  SELECT count(*) INTO v_n FROM waste_movements w
    WHERE w.tenant_id = p_tenant
      AND w.fir_id_ricopia IN (SELECT f.id FROM firs f WHERE f.tenant_id = p_tenant AND f.lotto_import_id = p_lotto);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('ricopie', v_n); END IF;
  -- Movimenti di un altro lotto (o non importati) collegati a un FIR del lotto.
  SELECT count(*) INTO v_n FROM waste_movements w
    WHERE w.tenant_id = p_tenant AND w.lotto_import_id IS DISTINCT FROM p_lotto
      AND w.fir_id IN (SELECT f.id FROM firs f WHERE f.tenant_id = p_tenant AND f.lotto_import_id = p_lotto);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('fir_collegati', v_n); END IF;
  -- Numeri FIR vidimati e tratte dei FIR che citano un FIR o un trasportatore del lotto.
  SELECT count(*) INTO v_n FROM rentri_numeri_vidimati r
    WHERE r.tenant_id = p_tenant
      AND r.fir_id IN (SELECT f.id FROM firs f WHERE f.tenant_id = p_tenant AND f.lotto_import_id = p_lotto);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('non_importati:rentri_numeri_vidimati', v_n); END IF;
  SELECT count(*) INTO v_n FROM fir_transporters x
    WHERE x.tenant_id = p_tenant
      AND x.trasportatore_id IN (SELECT t.id FROM trasportatori t WHERE t.tenant_id = p_tenant AND t.lotto_import_id = p_lotto);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('non_importati:fir_transporters', v_n); END IF;
  SELECT count(*) INTO v_n FROM righe_documento_fattura r
    WHERE r.tenant_id = p_tenant
      AND r.movimento_fatturato_id IN (SELECT m.id FROM waste_movements m WHERE m.tenant_id = p_tenant AND m.lotto_import_id = p_lotto);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('non_importati:righe_documento_fattura', v_n); END IF;

  -- B1: giacenze iniziali gia consumate da uno scarico (anche non abbinato), stessa regola di `controllaNonUsata`
  -- del servizio delle giacenze: uno SCARICO dello stesso registro e CER registrato dopo l'apertura. Il lotto GIACENZE non
  -- si sblocca mai, quindi resterebbe annullabile per sempre.
  SELECT count(*) INTO v_n FROM giacenze_iniziali gi
    WHERE gi.tenant_id = p_tenant AND gi.lotto_import_id = p_lotto
      AND EXISTS (
        SELECT 1 FROM waste_movements wm
          WHERE wm.tenant_id = p_tenant AND wm.registro_id = gi.registro_id AND wm.type = 'SCARICO'
            AND wm.lotto_import_id IS DISTINCT FROM p_lotto
            AND regexp_replace(wm.cer_code, '[^0-9]', '', 'g') = regexp_replace(gi.cer_code, '[^0-9]', '', 'g')
            AND wm.created_at >= gi.created_at);
  IF v_n > 0 THEN v_dip := v_dip || jsonb_build_object('giacenze_usate', v_n); END IF;

  IF v_dip <> '{}'::jsonb THEN
    RAISE EXCEPTION 'annulla_lotto_import: il lotto ha dipendenze: %', v_dip::text USING ERRCODE = 'WS014';
  END IF;

  -- Da qui i trigger accettano le cancellazioni e il passaggio ad ANNULLATO per QUESTO lotto.
  PERFORM set_config('app.annullamento_import', p_lotto::text, true);

  -- Ordine di dipendenza: prima le figlie.
  DELETE FROM movimenti_trasmissione_rentri t
    USING waste_movements m
    WHERE m.id = t.movimento_id AND m.tenant_id = t.tenant_id
      AND t.tenant_id = p_tenant AND m.lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('movimenti_trasmissione_rentri', v_n);

  DELETE FROM waste_movements WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('waste_movements', v_n);

  DELETE FROM firs WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('firs', v_n);

  DELETE FROM giacenze_iniziali WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('giacenze_iniziali', v_n);

  DELETE FROM automezzi WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('automezzi', v_n);

  DELETE FROM produttori WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('produttori', v_n);

  DELETE FROM trasportatori WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('trasportatori', v_n);

  DELETE FROM destinatari WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('destinatari', v_n);

  DELETE FROM sedi_ditte WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('sedi_ditte', v_n);

  DELETE FROM ditte WHERE tenant_id = p_tenant AND lotto_import_id = p_lotto;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_canc := v_canc || jsonb_build_object('ditte', v_n);

  UPDATE lotti_import SET stato = 'ANNULLATO', updated_at = now()
    WHERE id = p_lotto AND tenant_id = p_tenant;

  INSERT INTO annullamenti_lotto_import (
    tenant_id, lotto_import_id, annullato_da, motivo, stato_precedente, conteggi
  ) VALUES (p_tenant, p_lotto, p_utente, v_motivo, v_stato, v_canc)
  RETURNING id INTO v_id;

  PERFORM set_config('app.annullamento_import', '', true);

  RETURN jsonb_build_object('annullamentoId', v_id, 'cancellate', v_canc);
END
$fn$;

-- 5. Permessi e RLS, in fondo.
REVOKE EXECUTE ON FUNCTION annulla_lotto_import(uuid, uuid, uuid, text) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_app') THEN
    GRANT EXECUTE ON FUNCTION annulla_lotto_import(uuid, uuid, uuid, text) TO wasteflow_app;
  END IF;
END
$grant$;

ALTER TABLE "annullamenti_lotto_import" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "annullamenti_lotto_import" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "annullamenti_lotto_import"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "annullamenti_lotto_import" FOR SELECT TO wasteflow_lettura USING (true);
