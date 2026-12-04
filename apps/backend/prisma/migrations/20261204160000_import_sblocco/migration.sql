-- Import dal gestionale precedente, I9 (piano import 3.6): sblocco dell'invio a RENTRI di un lotto importato.
--
-- Cosa fa, in quest'ordine (un solo script, transazionale):
--   1. `SET LOCAL lock_timeout = '5s'`; aggiunge `tenants.obbligo_registro_rentri_dal` (DATE, NULL): il giorno
--      da cui l'azienda e' soggetta alla trasmissione del registro a RENTRI. La imposta il SUPER_ADMIN (scaglione
--      del D.M. 59/2023 o data d'iscrizione effettiva); nessun default: senza data lo sblocco rifiuta (WS006);
--   2. crea `sblocchi_import`: la traccia dello sblocco, una riga per lotto (chi, quando, lotto, rapporto
--      e versione, verbale e sua impronta, data dell'obbligo usata, conteggi per esito). Insert-only e
--      scritta SOLO dalla funzione del punto 3: un trigger rifiuta ogni INSERT fatto fuori da essa,
--      anche dal proprietario;
--   3. crea la funzione `sblocca_importati(azienda, lotto, rapporto, versione, utente)`,
--      `SECURITY DEFINER` con `search_path` fisso. Controlla l'azienda attiva (`app.tenant_id` deve essere
--      quella indicata), il lotto (`COMPLETATO`, di registro o FIR), il rapporto (`CHIUSO` alla versione
--      indicata e comprendente il lotto), il verbale firmato, la data d'inizio dell'obbligo dell'azienda e che i
--      movimenti senza identificativo RENTRI stiano in registri collegati a RENTRI e non chiusi (WS007: a lotto
--      sbloccato non si torna indietro). Poi classifica ogni riga del lotto
--      (Q4 del piano): movimento con identificativo RENTRI noto -> `GIA_SU_RENTRI` (resta bloccato e
--      non parte mai); senza identificativo e con data dal giorno dell'obbligo (giorno di Roma) ->
--      `DA_TRASMETTERE` ma **nata esclusa dall'invio automatico** (stesso meccanismo dell'esclusione per riga
--      della migration 20261102100000): il giro periodico non la prende; la rilascia «Trasmetti ora»
--      scegliendola, e parte solo con l'interruttore `RENTRI_REGISTRO_INVII_ATTIVI` acceso; altrimenti
--      (data precedente all'obbligo) `NON_TRASMISSIBILE`. I FIR
--      importati del lotto passano a `bloccato_invio = false`. Scrive la traccia e restituisce i
--      conteggi in JSON. Imposta, per la sola transazione, il flag `app.sblocco_import` = id del lotto;
--   4. crea `sblocco_importati_consentito(lotto)`: vero solo se il flag e' quello del lotto E chi scrive
--      e' il proprietario della funzione del punto 3 (il ruolo applicativo puo' impostare un flag a mano
--      ma non diventa il proprietario: il flag da solo non apre nulla);
--   5. riscrive i trigger `movimenti_trasmissione_rentri_importati` e `firs_sblocco_importati`: l'uscita
--      da `DA_RICONCILIARE` (e lo sblocco di un FIR importato) e' ammessa solo con
--      `sblocco_importati_consentito`, e per i movimenti solo verso `GIA_SU_RENTRI` (con identificativo),
--      `DA_TRASMETTERE` o `NON_TRASMISSIBILE`. Il resto dei due trigger e' invariato;
--   6. permessi: `EXECUTE` revocato a PUBLIC; il GRANT al solo ruolo applicativo sta in
--      `prisma/sql/ruoli-db.sql` (alla prima `migrate deploy` il ruolo puo' non esistere ancora; qui si
--      concede solo se esiste); RLS ENABLE + FORCE e le policy `isolamento_azienda` e `sola_lettura`.
--
-- Additiva: una tabella nuova e due funzioni di trigger riscritte con lo stesso nome. Il valore di
-- origine `IMPORTAZIONE` resta com'e'. Nessun backfill.
--
-- Ripristino a mano (solo se nessun lotto e' stato sbloccato: la traccia e' la prova dello sblocco):
--   DROP TABLE sblocchi_import;
--   DROP FUNCTION sblocca_importati(uuid, uuid, uuid, integer, uuid);
--   ALTER TABLE tenants DROP COLUMN obbligo_registro_rentri_dal;
--   DROP FUNCTION sblocchi_import_solo_dalla_funzione(), sblocchi_import_no_modifica(), sblocchi_import_no_delete();
--   riscrivere i due trigger com'erano in `20261114140300_blocco_invio_importati` (movimenti, ramo
--   UPDATE: «da DA_RICONCILIARE non si esce prima della riconciliazione (3.6)») e
--   `20261114140400_blocco_invio_fir_importati` (`firs_sblocco_importati` che rifiuta sempre),
--   poi DROP FUNCTION sblocco_importati_consentito(uuid);
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204160000_import_sblocco';
-- Ripristino da migration fallita (P3009): transazionale; se `to_regclass('public.sblocchi_import')` e'
-- NULL: `npx prisma migrate resolve --rolled-back 20261204160000_import_sblocco`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- 1. Inizio dell'obbligo per azienda (nessun default).
ALTER TABLE "tenants" ADD COLUMN "obbligo_registro_rentri_dal" DATE;

-- 2. Traccia dello sblocco.
CREATE TABLE "sblocchi_import" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "lotto_import_id" UUID NOT NULL,
  "rapporto_radice_id" UUID NOT NULL,
  "rapporto_versione" INTEGER NOT NULL,
  "verbale_id" UUID NOT NULL,
  "verbale_sha256" CHAR(64) NOT NULL,
  "sbloccato_da" UUID NOT NULL,
  "sbloccato_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "obbligo_dal" DATE NOT NULL,
  "movimenti_gia_su_rentri" INTEGER NOT NULL,
  "movimenti_da_trasmettere" INTEGER NOT NULL,
  "movimenti_non_trasmissibili" INTEGER NOT NULL,
  "fir_sbloccati" INTEGER NOT NULL,
  CONSTRAINT "sblocchi_import_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sblocchi_import_versione_check" CHECK ("rapporto_versione" >= 1),
  CONSTRAINT "sblocchi_import_sha256_check" CHECK ("verbale_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "sblocchi_import_conteggi_check" CHECK (
    "movimenti_gia_su_rentri" >= 0 AND "movimenti_da_trasmettere" >= 0
    AND "movimenti_non_trasmissibili" >= 0 AND "fir_sbloccati" >= 0)
);

-- Un lotto si sblocca una volta sola.
CREATE UNIQUE INDEX "sblocchi_import_lotto_import_id_key" ON "sblocchi_import"("lotto_import_id");
CREATE INDEX "sblocchi_import_tenant_id_idx" ON "sblocchi_import"("tenant_id");

ALTER TABLE "sblocchi_import"
  ADD CONSTRAINT "sblocchi_import_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sblocchi_import"
  ADD CONSTRAINT "sblocchi_import_lotto_fkey"
  FOREIGN KEY ("lotto_import_id", "tenant_id") REFERENCES "lotti_import"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "sblocchi_import"
  ADD CONSTRAINT "sblocchi_import_rapporto_fkey"
  FOREIGN KEY ("rapporto_radice_id", "tenant_id") REFERENCES "rapporti_riconciliazione"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 3. La funzione di sblocco.
CREATE FUNCTION sblocca_importati(
  p_tenant uuid, p_lotto uuid, p_rapporto_radice uuid, p_versione integer, p_utente uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_attivo uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
  v_stato text;
  v_ambito text;
  v_rapporto record;
  v_verbale record;
  v_gia integer;
  v_coda integer;
  v_non integer;
  v_fir integer;
  v_id uuid;
  v_obbligo date;
  v_non_collegati integer;
BEGIN
  IF p_tenant IS NULL OR v_attivo IS NULL OR p_tenant IS DISTINCT FROM v_attivo THEN
    RAISE EXCEPTION 'sblocca_importati: azienda diversa da quella attiva' USING ERRCODE = '42501';
  END IF;
  IF p_lotto IS NULL OR p_rapporto_radice IS NULL OR p_versione IS NULL OR p_utente IS NULL THEN
    RAISE EXCEPTION 'sblocca_importati: parametri mancanti' USING ERRCODE = '22004';
  END IF;

  -- Il lotto si blocca per tutta la transazione: due sblocchi insieme si accodano e il secondo trova
  -- la traccia del primo.
  SELECT l.stato::text, l.ambito::text INTO v_stato, v_ambito
    FROM lotti_import l WHERE l.id = p_lotto AND l.tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sblocca_importati: lotto inesistente' USING ERRCODE = 'WS001';
  END IF;
  IF v_stato <> 'COMPLETATO' THEN
    RAISE EXCEPTION 'sblocca_importati: il lotto non e COMPLETATO (%)', v_stato USING ERRCODE = 'WS002';
  END IF;
  IF v_ambito NOT IN ('REGISTRO', 'FIR') THEN
    RAISE EXCEPTION 'sblocca_importati: il lotto (%) non ha movimenti ne FIR da sbloccare', v_ambito
      USING ERRCODE = 'WS002';
  END IF;
  IF EXISTS (SELECT 1 FROM sblocchi_import s WHERE s.lotto_import_id = p_lotto AND s.tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'sblocca_importati: il lotto e gia sbloccato' USING ERRCODE = 'WS005';
  END IF;

  SELECT r.id, r.lotti_import_ids INTO v_rapporto
    FROM rapporti_riconciliazione r
    WHERE r.radice_id = p_rapporto_radice AND r.tenant_id = p_tenant
      AND r.versione = p_versione AND r.stato = 'CHIUSO';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sblocca_importati: rapporto non chiuso alla versione indicata' USING ERRCODE = 'WS003';
  END IF;
  IF NOT (p_lotto = ANY (v_rapporto.lotti_import_ids)) THEN
    RAISE EXCEPTION 'sblocca_importati: il rapporto non comprende il lotto' USING ERRCODE = 'WS003';
  END IF;

  SELECT v.id, v.sha256 INTO v_verbale
    FROM verbali_riconciliazione v
    WHERE v.rapporto_radice_id = p_rapporto_radice AND v.tenant_id = p_tenant
      AND v.versione_rapporto = p_versione
    ORDER BY v.created_at DESC, v.id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sblocca_importati: verbale firmato mancante' USING ERRCODE = 'WS004';
  END IF;

  -- Inizio dell'obbligo: lo decide l'azienda (SUPER_ADMIN), mai un default.
  SELECT t.obbligo_registro_rentri_dal INTO v_obbligo FROM tenants t WHERE t.id = p_tenant;
  IF v_obbligo IS NULL THEN
    RAISE EXCEPTION 'sblocca_importati: data d inizio dell obbligo RENTRI non impostata per l azienda'
      USING ERRCODE = 'WS006';
  END IF;

  -- Un movimento senza identificativo in un registro non collegato a RENTRI (o chiuso o in chiusura)
  -- non e' «fuori obbligo»: e' un registro da sistemare PRIMA, perche' lo sblocco non si annulla.
  SELECT count(*) INTO v_non_collegati
    FROM movimenti_trasmissione_rentri t
    JOIN waste_movements m ON m.id = t.movimento_id AND m.tenant_id = t.tenant_id
    JOIN registri_rifiuti reg ON reg.id = t.registro_id AND reg.tenant_id = t.tenant_id
    WHERE t.tenant_id = p_tenant AND m.lotto_import_id = p_lotto AND t.stato = 'DA_RICONCILIARE'
      AND t.identificativo_rentri IS NULL
      AND (reg.identificativo_rentri IS NULL OR reg.rentri_chiuso_il IS NOT NULL
           OR reg.rentri_chiusura_richiesta_il IS NOT NULL);
  IF v_non_collegati > 0 THEN
    RAISE EXCEPTION 'sblocca_importati: % movimenti in registri non collegati a RENTRI o chiusi: collegare il registro prima di sbloccare', v_non_collegati
      USING ERRCODE = 'WS007';
  END IF;

  -- Da qui i trigger accettano l'uscita da DA_RICONCILIARE per le righe di QUESTO lotto.
  PERFORM set_config('app.sblocco_import', p_lotto::text, true);

  WITH cand AS (
    SELECT t.id,
      CASE
        WHEN t.identificativo_rentri IS NOT NULL THEN 'GIA_SU_RENTRI'
        -- `movement_date` e' un timestamp senza fuso che contiene l'istante UTC: prima UTC, poi Roma.
        WHEN ((m.movement_date AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Rome')::date >= v_obbligo
          THEN 'DA_TRASMETTERE'
        ELSE 'NON_TRASMISSIBILE'
      END AS nuovo
    FROM movimenti_trasmissione_rentri t
    JOIN waste_movements m ON m.id = t.movimento_id AND m.tenant_id = t.tenant_id
    WHERE t.tenant_id = p_tenant AND m.lotto_import_id = p_lotto AND t.stato = 'DA_RICONCILIARE'
  ), aggiornate AS (
    UPDATE movimenti_trasmissione_rentri t SET
      stato = c.nuovo::stato_trasmissione_rentri,
      bloccato_invio = (c.nuovo = 'GIA_SU_RENTRI'),
      motivo_blocco = CASE c.nuovo
        WHEN 'GIA_SU_RENTRI' THEN 'Importato: gia presente su RENTRI (identificativo noto)'
        ELSE NULL END,
      accodato_da = CASE c.nuovo WHEN 'DA_TRASMETTERE' THEN p_utente ELSE t.accodato_da END,
      ultimo_errore = CASE c.nuovo
        WHEN 'NON_TRASMISSIBILE' THEN 'Importato: data precedente all inizio dell obbligo RENTRI'
        ELSE t.ultimo_errore END,
      -- Nata esclusa dal giro periodico: la rilascia solo «Trasmetti ora» (vedi AccodaTrasmissioneRentriUseCase).
      escluso_il = CASE c.nuovo WHEN 'DA_TRASMETTERE' THEN now() END,
      escluso_da = CASE c.nuovo WHEN 'DA_TRASMETTERE' THEN p_utente END,
      motivo_esclusione = CASE c.nuovo
        WHEN 'DA_TRASMETTERE' THEN 'Importato: parte solo con Trasmetti ora' END,
      updated_at = now()
    FROM cand c
    WHERE t.id = c.id AND t.tenant_id = p_tenant
    RETURNING c.nuovo
  )
  SELECT count(*) FILTER (WHERE nuovo = 'GIA_SU_RENTRI'),
         count(*) FILTER (WHERE nuovo = 'DA_TRASMETTERE'),
         count(*) FILTER (WHERE nuovo = 'NON_TRASMISSIBILE')
    INTO v_gia, v_coda, v_non FROM aggiornate;

  -- FIR: sbloccati i soli FIR importati di questo lotto (il rapporto che lo comprende e' chiuso).
  WITH sbloccati AS (
    UPDATE firs f SET bloccato_invio = false, motivo_blocco_invio = NULL, updated_at = now()
    WHERE f.tenant_id = p_tenant AND f.lotto_import_id = p_lotto
      AND f.import_source IS NOT NULL AND f.bloccato_invio
    RETURNING f.id
  )
  SELECT count(*) INTO v_fir FROM sbloccati;

  INSERT INTO sblocchi_import (
    tenant_id, lotto_import_id, rapporto_radice_id, rapporto_versione, verbale_id, verbale_sha256,
    sbloccato_da, obbligo_dal, movimenti_gia_su_rentri, movimenti_da_trasmettere,
    movimenti_non_trasmissibili, fir_sbloccati
  ) VALUES (
    p_tenant, p_lotto, p_rapporto_radice, p_versione, v_verbale.id, v_verbale.sha256,
    p_utente, v_obbligo, v_gia, v_coda, v_non, v_fir
  ) RETURNING id INTO v_id;

  PERFORM set_config('app.sblocco_import', '', true);

  RETURN jsonb_build_object(
    'sbloccoId', v_id, 'giaSuRentri', v_gia, 'daTrasmettere', v_coda,
    'nonTrasmissibili', v_non, 'firSbloccati', v_fir, 'obbligoDal', v_obbligo);
END
$fn$;

REVOKE EXECUTE ON FUNCTION sblocca_importati(uuid, uuid, uuid, integer, uuid) FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_app') THEN
    GRANT EXECUTE ON FUNCTION sblocca_importati(uuid, uuid, uuid, integer, uuid) TO wasteflow_app;
  END IF;
END
$grant$;

-- 4. Il flag da solo non basta: serve anche che chi scrive sia il proprietario della funzione.
CREATE FUNCTION sblocco_importati_consentito(p_lotto uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_proprietario name;
BEGIN
  IF p_lotto IS NULL OR current_setting('app.sblocco_import', true) IS DISTINCT FROM p_lotto::text THEN
    RETURN false;
  END IF;
  SELECT pg_get_userbyid(p.proowner) INTO v_proprietario
    FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.sblocca_importati(uuid,uuid,uuid,integer,uuid)');
  RETURN v_proprietario IS NOT NULL AND current_user = v_proprietario;
END
$fn$;

-- 5. Trigger riscritti (stesso nome, stessa tabella, stessi eventi: cambia solo il corpo).
CREATE OR REPLACE FUNCTION movimenti_trasmissione_rentri_importati() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_importato boolean;
  v_lotto uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT (m.import_source IS NOT NULL) INTO v_importato
      FROM waste_movements m WHERE m.id = NEW.movimento_id AND m.tenant_id = NEW.tenant_id;
    IF v_importato IS NULL THEN
      -- Movimento inesistente o di un'altra azienda (la RLS non lo mostra): non e' compito di questo
      -- trigger dirlo. Lasciano l'errore giusto la policy `isolamento_azienda` e la FK composta.
      RETURN NEW;
    END IF;
    IF v_importato AND NEW.origine <> 'IMPORTAZIONE' THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: il movimento importato % ha solo la riga di origine IMPORTAZIONE', NEW.movimento_id
        USING ERRCODE = '23514';
    END IF;
    IF NOT v_importato AND NEW.origine = 'IMPORTAZIONE' THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: origine IMPORTAZIONE solo per un movimento importato (movimento %)', NEW.movimento_id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.origine = 'IMPORTAZIONE' AND NEW.stato <> 'DA_RICONCILIARE' THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: una riga di origine IMPORTAZIONE nasce DA_RICONCILIARE'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE
  IF OLD.origine = 'IMPORTAZIONE' AND NEW.origine IS DISTINCT FROM OLD.origine THEN
    RAISE EXCEPTION 'movimenti_trasmissione_rentri: l''origine IMPORTAZIONE non cambia'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.stato = 'DA_RICONCILIARE'
     AND (NEW.stato IS DISTINCT FROM OLD.stato
          OR NEW.bloccato_invio IS DISTINCT FROM OLD.bloccato_invio) THEN
    -- Si esce solo dalla funzione `sblocca_importati`, per le righe del suo lotto e solo verso gli
    -- stati del diagramma (piano import 4.6).
    SELECT m.lotto_import_id INTO v_lotto
      FROM waste_movements m WHERE m.id = OLD.movimento_id AND m.tenant_id = OLD.tenant_id;
    IF NOT sblocco_importati_consentito(v_lotto) THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: da DA_RICONCILIARE non si esce prima della riconciliazione (sblocco del lotto)'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.stato NOT IN ('GIA_SU_RENTRI', 'DA_TRASMETTERE', 'NON_TRASMISSIBILE') THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: da DA_RICONCILIARE si va solo in GIA_SU_RENTRI, DA_TRASMETTERE o NON_TRASMISSIBILE (non in %)', NEW.stato
        USING ERRCODE = '23514';
    END IF;
    IF NEW.stato = 'GIA_SU_RENTRI' AND NEW.identificativo_rentri IS NULL THEN
      RAISE EXCEPTION 'movimenti_trasmissione_rentri: GIA_SU_RENTRI richiede l''identificativo RENTRI'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION firs_sblocco_importati() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT sblocco_importati_consentito(OLD.lotto_import_id) THEN
    RAISE EXCEPTION 'firs: un FIR importato non si sblocca prima della riconciliazione (sblocco del lotto)'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$fn$;

-- La traccia: insert-only, e scritta solo dalla funzione di sblocco.
CREATE FUNCTION sblocchi_import_solo_dalla_funzione() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NOT sblocco_importati_consentito(NEW.lotto_import_id) THEN
    RAISE EXCEPTION 'sblocchi_import: si scrive solo dalla funzione sblocca_importati'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER "sblocchi_import_solo_dalla_funzione"
  BEFORE INSERT ON "sblocchi_import"
  FOR EACH ROW EXECUTE FUNCTION sblocchi_import_solo_dalla_funzione();

CREATE FUNCTION sblocchi_import_no_modifica() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION 'sblocchi_import: insert-only, la traccia dello sblocco non si modifica' USING ERRCODE = '23514';
END
$fn$;
CREATE TRIGGER "sblocchi_import_no_update"
  BEFORE UPDATE ON "sblocchi_import"
  FOR EACH ROW EXECUTE FUNCTION sblocchi_import_no_modifica();

-- DELETE diretto vietato (profondita' di trigger 1); la cascata dell'azienda e' un'azione RI e passa.
CREATE FUNCTION sblocchi_import_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'sblocchi_import: non si cancella (e'' la traccia dello sblocco)' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;
CREATE TRIGGER "sblocchi_import_no_delete"
  BEFORE DELETE ON "sblocchi_import"
  FOR EACH ROW EXECUTE FUNCTION sblocchi_import_no_delete();

-- 6. RLS, in fondo (stessa forma della Fase 1).
ALTER TABLE "sblocchi_import" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sblocchi_import" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "sblocchi_import"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "sblocchi_import" FOR SELECT TO wasteflow_lettura USING (true);
