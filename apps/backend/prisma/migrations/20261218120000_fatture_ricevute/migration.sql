-- Fase 4 pezzo 4.5p: fatture passive, modello dati (spec
-- `docs/superpowers/specs/2026-12-18-fatture-passive-design.md`). Segue `20261218110000_copie_cartacee_differite`.
--
-- Cosa fa: un tipo enum e due tabelle nuove e vuote, entrambe con `tenant_id`, RLS ENABLE + FORCE e le due
-- policy standard (`isolamento_azienda`, `sola_lettura`):
--   1. `file_fatture_ricevute`: il file originale (XML o p7m), IMMUTABILE: nessun UPDATE, nessun DELETE
--      diretto (la cancellazione SUPER_ADMIN e' un seguito).
--   2. `fatture_ricevute`: una riga per `FatturaElettronicaBody`, con la chiave anti-doppione (cedente, tipo,
--      numero, data) per azienda. Di una riga cambiano solo i canali di arrivo, da false a true.
-- Il DELETE a cascata dall'azienda resta possibile (profondita' di trigger > 1), come per la conservazione.
--
-- In piu' una colonna nullable `configurazioni_sdi.ricevute_riconciliate_fino_al`: l'ultimo giro riuscito
-- della riconciliazione delle fatture ricevute (null = mai).
--
-- Il valore `RICEVUTA` di `direzione_trasmissione_sdi` resta inutilizzato: le fatture ricevute hanno tabelle
-- proprie perche' `trasmissioni_sdi` e' legata a `documento_id` e alla macchina a stati dell'invio.
--
-- E' additiva e sicura in deploy: tipo, tabelle e colonna nuovi e vuoti, nessun DROP, nessun dato esistente cambia.
--
-- Ripristino a mano (si perdono le fatture ricevute archiviate: esportarle prima), in quest'ordine:
--   DROP TABLE fatture_ricevute;
--   DROP TABLE file_fatture_ricevute;
--   DROP FUNCTION fatture_ricevute_solo_canali();
--   DROP FUNCTION fatture_ricevute_no_delete();
--   DROP FUNCTION file_fatture_ricevute_immutabile();
--   DROP FUNCTION fatture_ricevute_no_truncate();
--   DROP TYPE origine_fattura_ricevuta;
--   ALTER TABLE configurazioni_sdi DROP COLUMN ricevute_riconciliate_fino_al;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261218120000_fatture_ricevute';

SET LOCAL lock_timeout = '5s';

-- Tipi ---------------------------------------------------------------------------

CREATE TYPE "origine_fattura_ricevuta" AS ENUM ('PROVIDER', 'CARICAMENTO');

-- Colonne -------------------------------------------------------------------------

ALTER TABLE "configurazioni_sdi" ADD COLUMN "ricevute_riconciliate_fino_al" TIMESTAMPTZ(3);

-- Tabelle -------------------------------------------------------------------------

CREATE TABLE "file_fatture_ricevute" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "nome_file" VARCHAR(255) NOT NULL,
    "contenuto" BYTEA NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "dimensione" INTEGER NOT NULL,
    "firmato" BOOLEAN NOT NULL DEFAULT false,
    "origine" "origine_fattura_ricevuta" NOT NULL,
    "provider" VARCHAR(20),
    "id_provider" VARCHAR(100),
    "caricato_da" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_fatture_ricevute_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "file_fatture_ricevute_contenuto_massimo" CHECK (octet_length("contenuto") <= 5242880),
    CONSTRAINT "file_fatture_ricevute_sha256_hex" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "file_fatture_ricevute_sha256_verificato" CHECK ("sha256" = encode(sha256("contenuto"), 'hex')),
    CONSTRAINT "file_fatture_ricevute_provider_in_coppia" CHECK (("provider" IS NULL) = ("id_provider" IS NULL)),
    CONSTRAINT "file_fatture_ricevute_dimensione_coerente" CHECK ("dimensione" = octet_length("contenuto")),
    CONSTRAINT "file_fatture_ricevute_origine_provider" CHECK (("origine" = 'PROVIDER') = ("provider" IS NOT NULL AND "id_provider" IS NOT NULL)),
    CONSTRAINT "file_fatture_ricevute_provider_ammesso" CHECK ("provider" IN ('fake', 'openapi', 'invoicetronic'))
);

CREATE TABLE "fatture_ricevute" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "indice_body" SMALLINT NOT NULL,
    "cedente_id" VARCHAR(40) NOT NULL,
    "cedente_denominazione" VARCHAR(200) NOT NULL,
    "tipo_documento" VARCHAR(4) NOT NULL,
    "numero" VARCHAR(20) NOT NULL,
    "data" DATE NOT NULL,
    "totale" DECIMAL(15,2) NOT NULL,
    "divisa" CHAR(3) NOT NULL,
    "cessionario_id" VARCHAR(40) NOT NULL,
    "dati" JSONB NOT NULL,
    "origine" "origine_fattura_ricevuta" NOT NULL,
    "da_provider" BOOLEAN NOT NULL DEFAULT false,
    "da_caricamento" BOOLEAN NOT NULL DEFAULT false,
    "caricata_da" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fatture_ricevute_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fatture_ricevute_tipo_documento" CHECK ("tipo_documento" ~ '^TD[0-9]{2}$'),
    CONSTRAINT "fatture_ricevute_almeno_un_canale" CHECK ("da_provider" OR "da_caricamento"),
    CONSTRAINT "fatture_ricevute_origine_coerente" CHECK (
      ("origine" = 'PROVIDER' AND "da_provider") OR ("origine" = 'CARICAMENTO' AND "da_caricamento"))
);

-- Indici e unici (prima delle chiavi esterne composite, che li usano) -------------------

CREATE UNIQUE INDEX "file_fatture_ricevute_id_tenant_id_key" ON "file_fatture_ricevute"("id", "tenant_id");
CREATE UNIQUE INDEX "file_fatture_ricevute_tenant_id_sha256_key" ON "file_fatture_ricevute"("tenant_id", "sha256");
-- Prisma non conosce il WHERE: l'indice vive solo in SQL (come `trasmissioni_sdi_una_viva`).
CREATE UNIQUE INDEX "file_fatture_ricevute_tenant_id_provider_id_provider_key" ON "file_fatture_ricevute"("tenant_id", "provider", "id_provider") WHERE "id_provider" IS NOT NULL;

-- Chiave anti-doppione fra i due canali.
CREATE UNIQUE INDEX "fatture_ricevute_chiave_key" ON "fatture_ricevute"("tenant_id", "cedente_id", "tipo_documento", "numero", "data");
CREATE UNIQUE INDEX "fatture_ricevute_file_id_indice_body_key" ON "fatture_ricevute"("file_id", "indice_body");
CREATE INDEX "fatture_ricevute_tenant_id_data_id_idx" ON "fatture_ricevute"("tenant_id", "data" DESC, "id");
CREATE INDEX "fatture_ricevute_tenant_id_tipo_documento_idx" ON "fatture_ricevute"("tenant_id", "tipo_documento");
-- Indice su espressione: solo in SQL.
CREATE INDEX "fatture_ricevute_tenant_id_cedente_denominazione_idx" ON "fatture_ricevute"("tenant_id", lower("cedente_denominazione"));

-- Chiavi esterne -----------------------------------------------------------------------

ALTER TABLE "file_fatture_ricevute" ADD CONSTRAINT "file_fatture_ricevute_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fatture_ricevute" ADD CONSTRAINT "fatture_ricevute_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fatture_ricevute" ADD CONSTRAINT "fatture_ricevute_file_fkey" FOREIGN KEY ("file_id", "tenant_id") REFERENCES "file_fatture_ricevute"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Trigger ------------------------------------------------------------------------------
-- Valgono anche per il proprietario. Il DELETE diretto ha profondita' di trigger 1; la cascata
-- dell'azienda e' un'azione RI (profondita' > 1) e passa, altrimenti l'azienda non si cancellerebbe.
-- NB: il bypass vale per OGNI DELETE a profondita' > 1: nessun trigger futuro deve cancellare righe di
-- queste tabelle.

CREATE FUNCTION file_fatture_ricevute_immutabile() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'il file della fattura ricevuta % e'' l''originale: non si modifica', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'il file della fattura ricevuta % e'' l''originale: non si cancella', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE TRIGGER file_fatture_ricevute_immutabile BEFORE UPDATE OR DELETE ON file_fatture_ricevute
  FOR EACH ROW EXECUTE FUNCTION file_fatture_ricevute_immutabile();

-- Confronto sull'intera riga meno le tre colonne ammesse: una colonna futura resta immutabile.
CREATE FUNCTION fatture_ricevute_solo_canali() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['da_provider', 'da_caricamento', 'updated_at'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['da_provider', 'da_caricamento', 'updated_at'])
     OR (OLD.da_provider AND NOT NEW.da_provider)
     OR (OLD.da_caricamento AND NOT NEW.da_caricamento) THEN
    RAISE EXCEPTION 'la fattura ricevuta % e'' archiviata: si aggiungono solo i canali di arrivo', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER fatture_ricevute_solo_canali BEFORE UPDATE ON fatture_ricevute
  FOR EACH ROW EXECUTE FUNCTION fatture_ricevute_solo_canali();

CREATE FUNCTION fatture_ricevute_no_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'la fattura ricevuta % e'' archiviata: non si cancella', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE TRIGGER fatture_ricevute_no_delete BEFORE DELETE ON fatture_ricevute
  FOR EACH ROW EXECUTE FUNCTION fatture_ricevute_no_delete();

CREATE FUNCTION fatture_ricevute_no_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION '%: non si svuota', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END
$fn$;

CREATE TRIGGER file_fatture_ricevute_no_truncate BEFORE TRUNCATE ON file_fatture_ricevute
  FOR EACH STATEMENT EXECUTE FUNCTION fatture_ricevute_no_truncate();
CREATE TRIGGER fatture_ricevute_no_truncate BEFORE TRUNCATE ON fatture_ricevute
  FOR EACH STATEMENT EXECUTE FUNCTION fatture_ricevute_no_truncate();

-- RLS, in fondo --------------------------------------------------------------------------

ALTER TABLE "file_fatture_ricevute" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file_fatture_ricevute" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "file_fatture_ricevute"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "file_fatture_ricevute" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "fatture_ricevute" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fatture_ricevute" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fatture_ricevute"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fatture_ricevute" FOR SELECT TO wasteflow_lettura USING (true);

-- Privilegi: l'originale e' di solo inserimento, la fattura non si cancella. Le REVOKE valgono se i ruoli
-- esistono gia'; altrimenti le applica `ops/db-ruoli.sh` (`v_solo_inserimento`, `v_senza_cancellazione`).
DO $privilegi$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON "file_fatture_ricevute" FROM %I', v_ruolo);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fatture_ricevute" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$privilegi$;
