-- Import dal gestionale precedente, I11 (piano import 4.3): archivio degli anni precedenti al taglio,
-- in SOLA CONSULTAZIONE. Nessun movimento vivo: i dati stanno in tre tabelle insert-only, fuori dal
-- registro e dalle giacenze.
--
-- Cosa fa, in quest'ordine (un solo script):
--   1. crea `archivi_importati`: una riga per anno d'origine (`WW<ditta><anno>`) e azienda, col lotto
--      `ARCHIVIO` che l'ha portata e l'impronta del pacchetto. Un trigger verifica che il lotto sia
--      dell'azienda, di ambito ARCHIVIO e dello stesso archivio d'origine;
--   2. crea `righe_archivio_importato`: una riga per tabella sorgente e chiave (`MOVIMENTI`,
--      `FORMULARI`, `REN_REGISTRAZIONI`, `GIACENZE_FINE_ANNO`, `MUDAZ`, `MUDTERZI`), con i campi di
--      ricerca (data, protocollo, registro, CER, causale, kg, controparte) e il resto in `dati` JSONB
--      (la riga decodificata);
--   3. crea `documenti_archivio_importato`: i file forniti dal cliente (MUD telematici, ricevute),
--      NON ricostruiti: contenuto nella riga (BYTEA, come i verbali dell'I8: il progetto non ha uno
--      storage a oggetti) con impronta SHA-256 e dimensione verificate da CHECK;
--   4. trigger: nessun UPDATE, nessun DELETE diretto, nessun TRUNCATE (la cascata dell'azienda passa);
--   5. REVOKE UPDATE/DELETE/TRUNCATE ai ruoli applicativi, se esistono gia';
--   6. RLS ENABLE + FORCE e le policy `isolamento_azienda` e `sola_lettura` in FONDO.
--
-- Additiva: tre tabelle nuove e vuote, nessun backfill. I GRANT dei ruoli vengono dai default privileges di
-- `ops/db-ruoli.sh`; `prisma/sql/ruoli-db.sql` elenca le tre tabelle fra quelle in solo inserimento.
--
-- Ripristino a mano (solo se nessun archivio e' stato caricato, o se il cliente ha gia' il pacchetto
-- d'archivio: sono la copia consultabile dei suoi anni precedenti):
--   DROP TABLE documenti_archivio_importato, righe_archivio_importato, archivi_importati;
--   DROP FUNCTION archivi_importati_lotto_coerente(), archivio_importato_no_modifica(),
--     archivio_importato_no_delete(), archivio_importato_no_truncate();
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204180100_archivio_importato';
--
-- Da migration fallita (P3009): lo script e' transazionale; se `to_regclass('public.archivi_importati')`
-- e' NULL: `npx prisma migrate resolve --rolled-back 20261204180100_archivio_importato`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- 1. Archivi (uno per anno e azienda).
CREATE TABLE "archivi_importati" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "lotto_import_id" UUID NOT NULL,
  "archivio" VARCHAR(10) NOT NULL,
  "anno" INTEGER NOT NULL,
  "hash_pacchetto" CHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "archivi_importati_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "archivi_importati_archivio_check" CHECK ("archivio" ~ '^WW[0-9]{8}$'),
  CONSTRAINT "archivi_importati_anno_check"
    CHECK ("anno" BETWEEN 1990 AND 2100 AND "anno" = substr("archivio", 7, 4)::integer),
  CONSTRAINT "archivi_importati_hash_check" CHECK ("hash_pacchetto" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "archivi_importati_id_tenant_id_key" ON "archivi_importati"("id", "tenant_id");
CREATE UNIQUE INDEX "archivi_importati_tenant_archivio_key"
  ON "archivi_importati"("tenant_id", "archivio");
CREATE INDEX "archivi_importati_tenant_id_idx" ON "archivi_importati"("tenant_id");

ALTER TABLE "archivi_importati"
  ADD CONSTRAINT "archivi_importati_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "archivi_importati"
  ADD CONSTRAINT "archivi_importati_lotto_import_fkey"
  FOREIGN KEY ("lotto_import_id", "tenant_id") REFERENCES "lotti_import"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 2. Righe decodificate.
CREATE TABLE "righe_archivio_importato" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "archivio_id" UUID NOT NULL,
  "tabella" VARCHAR(30) NOT NULL,
  "cod" VARCHAR(80) NOT NULL,
  "data" DATE,
  "protocollo" VARCHAR(40),
  "registro" VARCHAR(20),
  "cer" VARCHAR(12),
  "causale" VARCHAR(20),
  "quantita_kg" DECIMAL(18,3),
  "controparte" VARCHAR(200),
  "dati" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "righe_archivio_importato_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "righe_archivio_importato_tabella_check" CHECK ("tabella" IN
    ('MOVIMENTI', 'FORMULARI', 'REN_REGISTRAZIONI', 'GIACENZE_FINE_ANNO', 'MUDAZ', 'MUDTERZI')),
  CONSTRAINT "righe_archivio_importato_cod_check" CHECK (char_length("cod") >= 1),
  CONSTRAINT "righe_archivio_importato_dati_check" CHECK (jsonb_typeof("dati") = 'object')
);

CREATE UNIQUE INDEX "righe_archivio_importato_chiave_key"
  ON "righe_archivio_importato"("archivio_id", "tabella", "cod");
CREATE INDEX "righe_archivio_importato_tenant_id_idx" ON "righe_archivio_importato"("tenant_id");
CREATE INDEX "righe_archivio_importato_data_idx"
  ON "righe_archivio_importato"("archivio_id", "tabella", "data", "protocollo");
CREATE INDEX "righe_archivio_importato_cer_idx"
  ON "righe_archivio_importato"("archivio_id", "tabella", "cer");

ALTER TABLE "righe_archivio_importato"
  ADD CONSTRAINT "righe_archivio_importato_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "righe_archivio_importato"
  ADD CONSTRAINT "righe_archivio_importato_archivio_fkey"
  FOREIGN KEY ("archivio_id", "tenant_id") REFERENCES "archivi_importati"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 3. Documenti forniti dal cliente (file veri, mai ricostruiti).
CREATE TABLE "documenti_archivio_importato" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "archivio_id" UUID NOT NULL,
  "tipo" VARCHAR(20) NOT NULL,
  "anno_riferimento" INTEGER,
  "nome_file" VARCHAR(255) NOT NULL,
  "mime" VARCHAR(100) NOT NULL,
  "dimensione" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "contenuto" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "documenti_archivio_importato_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "documenti_archivio_importato_tipo_check"
    CHECK ("tipo" IN ('MUD_TELEMATICO', 'RICEVUTA', 'ALTRO')),
  CONSTRAINT "documenti_archivio_importato_mime_check" CHECK ("mime" IN
    ('application/pdf', 'application/xml', 'text/xml', 'application/zip', 'text/plain')),
  CONSTRAINT "documenti_archivio_importato_dimensione_check"
    CHECK ("dimensione" > 0 AND "dimensione" <= 20971520 AND "dimensione" = octet_length("contenuto")),
  CONSTRAINT "documenti_archivio_importato_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "documenti_archivio_importato_nome_check"
    CHECK (char_length("nome_file") >= 1 AND "nome_file" !~ '[/\\]'
      AND "nome_file" NOT IN ('.', '..') AND "nome_file" !~ '[[:cntrl:]]')
);

CREATE UNIQUE INDEX "documenti_archivio_importato_sha256_key"
  ON "documenti_archivio_importato"("archivio_id", "sha256");
CREATE INDEX "documenti_archivio_importato_tenant_id_idx"
  ON "documenti_archivio_importato"("tenant_id");

ALTER TABLE "documenti_archivio_importato"
  ADD CONSTRAINT "documenti_archivio_importato_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "documenti_archivio_importato"
  ADD CONSTRAINT "documenti_archivio_importato_archivio_fkey"
  FOREIGN KEY ("archivio_id", "tenant_id") REFERENCES "archivi_importati"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 4. Trigger. Fuori da Prisma (`migrate diff` non li confronta).

-- Il lotto di un archivio e' dell'azienda (lo garantisce la FK composta), di ambito ARCHIVIO e dello
-- stesso archivio d'origine.
CREATE FUNCTION archivi_importati_lotto_coerente() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_ambito text;
  v_archivio text;
BEGIN
  SELECT l.ambito::text, l.archivio INTO v_ambito, v_archivio
    FROM lotti_import l WHERE l.id = NEW.lotto_import_id AND l.tenant_id = NEW.tenant_id;
  IF v_ambito IS DISTINCT FROM 'ARCHIVIO' THEN
    RAISE EXCEPTION 'archivi_importati: il lotto deve essere di ambito ARCHIVIO'
      USING ERRCODE = '23514';
  END IF;
  IF v_archivio IS DISTINCT FROM NEW.archivio THEN
    RAISE EXCEPTION 'archivi_importati: il lotto e'' di un altro archivio d''origine'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "archivi_importati_lotto_coerente"
  BEFORE INSERT ON "archivi_importati"
  FOR EACH ROW EXECUTE FUNCTION archivi_importati_lotto_coerente();

-- Insert-only: UPDATE vietato per intero, anche al proprietario.
CREATE FUNCTION archivio_importato_no_modifica() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '%: insert-only, l''archivio importato non si modifica', TG_TABLE_NAME
    USING ERRCODE = '23514';
END
$fn$;

-- DELETE diretto vietato (profondita' di trigger 1). La cascata dell'azienda e' un'azione RI: il
-- trigger gira a profondita' > 1 e passa, altrimenti l'azienda non si cancellerebbe.
-- NB: il bypass vale per OGNI DELETE a profondita' > 1: nessun trigger futuro deve cancellare righe
-- di queste tabelle (l'annullamento di un lotto, I10, e' un pezzo a parte con il suo flag).
CREATE FUNCTION archivio_importato_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION '%: non si cancella (e'' la copia consultabile degli anni precedenti)', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE FUNCTION archivio_importato_no_truncate() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION '%: non si svuota', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;

CREATE TRIGGER "archivi_importati_no_update" BEFORE UPDATE ON "archivi_importati"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_modifica();
CREATE TRIGGER "righe_archivio_importato_no_update" BEFORE UPDATE ON "righe_archivio_importato"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_modifica();
CREATE TRIGGER "documenti_archivio_importato_no_update" BEFORE UPDATE ON "documenti_archivio_importato"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_modifica();

CREATE TRIGGER "archivi_importati_no_delete" BEFORE DELETE ON "archivi_importati"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_delete();
CREATE TRIGGER "righe_archivio_importato_no_delete" BEFORE DELETE ON "righe_archivio_importato"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_delete();
CREATE TRIGGER "documenti_archivio_importato_no_delete" BEFORE DELETE ON "documenti_archivio_importato"
  FOR EACH ROW EXECUTE FUNCTION archivio_importato_no_delete();

CREATE TRIGGER "archivi_importati_no_truncate" BEFORE TRUNCATE ON "archivi_importati"
  FOR EACH STATEMENT EXECUTE FUNCTION archivio_importato_no_truncate();
CREATE TRIGGER "righe_archivio_importato_no_truncate" BEFORE TRUNCATE ON "righe_archivio_importato"
  FOR EACH STATEMENT EXECUTE FUNCTION archivio_importato_no_truncate();
CREATE TRIGGER "documenti_archivio_importato_no_truncate" BEFORE TRUNCATE ON "documenti_archivio_importato"
  FOR EACH STATEMENT EXECUTE FUNCTION archivio_importato_no_truncate();

-- 5. Privilegi: solo SELECT e INSERT ai ruoli applicativi, se esistono gia' (`ruoli-db.sql` rifa'
-- lo stesso a ogni esecuzione).
DO $priv$
DECLARE
  v_ruolo text;
  v_tabella text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      FOREACH v_tabella IN ARRAY ARRAY[
        'archivi_importati', 'righe_archivio_importato', 'documenti_archivio_importato'
      ] LOOP
        EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM %I', v_tabella, v_ruolo);
      END LOOP;
    END IF;
  END LOOP;
END
$priv$;

-- 6. RLS, in fondo (stessa forma della Fase 1).
ALTER TABLE "archivi_importati" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "archivi_importati" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "archivi_importati"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "archivi_importati" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "righe_archivio_importato" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "righe_archivio_importato" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "righe_archivio_importato"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "righe_archivio_importato" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "documenti_archivio_importato" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documenti_archivio_importato" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "documenti_archivio_importato"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "documenti_archivio_importato" FOR SELECT TO wasteflow_lettura USING (true);
