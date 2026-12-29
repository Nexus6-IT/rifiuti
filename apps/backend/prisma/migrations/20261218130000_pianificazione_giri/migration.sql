-- Pianificazione dei giri: modello dati (spec
-- `docs/superpowers/specs/2026-12-18-pianificazione-giri-design.md`). Segue `20261218120000_fatture_ricevute`.
--
-- Cosa fa:
--   1. due tipi enum e la funzione `indirizzo_sede_hash` (serve a capire se l'indirizzo di una sede e'
--      cambiato dopo il calcolo delle coordinate);
--   2. colonne nuove su `sedi_ditte` (coordinate), `automezzi` (portata, ADR), `ritiri` (origine della
--      pianificazione) e `trasportatori` (deposito);
--   3. tre tabelle per azienda, nuove e vuote, con RLS ENABLE + FORCE e le due policy standard
--      (`isolamento_azienda`, `sola_lettura`): `zone_giro`, `zone_giro_comuni`, `zone_giro_automezzi`;
--   4. due tabelle globali senza `tenant_id`: `coordinate_comuni` e `cache_geocodifica` (solo l'hash
--      dell'indirizzo, mai il testo);
--   5. backfill: i ritiri non annullati che hanno gia' mezzo, autista o ordine diventano MANUALE. Li ha
--      assegnati una persona prima che esistesse la pianificazione: senza origine la proposta li
--      tratterebbe come liberi e la conferma li riscriverebbe.
--
-- E' additiva e sicura in deploy: nessun DROP, nessuna colonna esistente cambia, le colonne nuove sono
-- nullable o con default costante (nessuna riscrittura delle tabelle). Il backfill scrive solo la colonna
-- nuova (`versione` e `updated_at` restano) e non aspetta altri lock: l'ADD COLUMN tiene gia' `ritiri` in
-- esclusiva fino al COMMIT. I ritiri scritti dal backend vecchio dopo il COMMIT restano senza origine:
-- li legge come MANUALE `origineEffettiva` (src/domain/ritiri).
--
-- FORCE ROW LEVEL SECURITY vale anche per il proprietario. Come negli altri backfill, il ruolo delle
-- migration (`wasteflow`) e' superuser e vede tutte le aziende; con un ruolo che non la supera
-- `row_security = off` fa FALLIRE l'UPDATE invece di fargli saltare le righe in silenzio.
--
-- Ripristino a mano (si perdono zone, depositi e coordinate), in quest'ordine:
--   DROP TABLE zone_giro_automezzi, zone_giro_comuni, zone_giro, cache_geocodifica, coordinate_comuni;
--   ALTER TABLE trasportatori DROP COLUMN deposito_sede_id;
--   ALTER TABLE ritiri DROP COLUMN pianificazione_origine;
--   ALTER TABLE automezzi DROP COLUMN portata_kg, DROP COLUMN adr;
--   ALTER TABLE sedi_ditte DROP COLUMN latitudine, DROP COLUMN longitudine, DROP COLUMN coordinate_origine,
--     DROP COLUMN coordinate_aggiornate_il, DROP COLUMN coordinate_indirizzo_hash, DROP COLUMN coordinate_da_confermare;
--   DROP FUNCTION indirizzo_sede_hash(text, text, text, text, text);
--   DROP TYPE origine_coordinate;
--   DROP TYPE origine_pianificazione;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261218130000_pianificazione_giri';
-- Ripristino da migration fallita (P3009): transazionale; se `to_regclass('public.zone_giro')` e' NULL:
-- `npx prisma migrate resolve --rolled-back 20261218130000_pianificazione_giri`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- Tipi e funzione ----------------------------------------------------------------------

CREATE TYPE "origine_coordinate" AS ENUM ('GEOCODIFICA', 'CENTRO_COMUNE', 'MANUALE');
CREATE TYPE "origine_pianificazione" AS ENUM ('PROPOSTA', 'MANUALE');

-- md5 di via, civico, CAP, comune e provincia senza spazi ai bordi e in minuscolo, uniti con `|`.
CREATE FUNCTION indirizzo_sede_hash(via text, civico text, cap text, comune text, provincia text)
RETURNS varchar(32)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT md5(
    lower(btrim(coalesce(via, ''))) || '|' ||
    lower(btrim(coalesce(civico, ''))) || '|' ||
    lower(btrim(coalesce(cap, ''))) || '|' ||
    lower(btrim(coalesce(comune, ''))) || '|' ||
    lower(btrim(coalesce(provincia, '')))
  )::varchar(32)
$fn$;

-- Colonne nuove -------------------------------------------------------------------------

ALTER TABLE "sedi_ditte"
  ADD COLUMN "latitudine" DECIMAL(9,6),
  ADD COLUMN "longitudine" DECIMAL(9,6),
  ADD COLUMN "coordinate_origine" "origine_coordinate",
  ADD COLUMN "coordinate_aggiornate_il" TIMESTAMPTZ(3),
  ADD COLUMN "coordinate_indirizzo_hash" VARCHAR(32),
  ADD COLUMN "coordinate_da_confermare" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "sedi_ditte" ADD CONSTRAINT "sedi_ditte_coordinate_coerenti" CHECK (
  ("latitudine" IS NULL) = ("longitudine" IS NULL)
  AND ("latitudine" IS NULL) = ("coordinate_origine" IS NULL)
  AND ("latitudine" IS NULL OR "latitudine" BETWEEN -90 AND 90)
  AND ("longitudine" IS NULL OR "longitudine" BETWEEN -180 AND 180));

ALTER TABLE "automezzi"
  ADD COLUMN "portata_kg" DECIMAL(10,2),
  ADD COLUMN "adr" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "automezzi" ADD CONSTRAINT "automezzi_portata_positiva" CHECK ("portata_kg" > 0);

ALTER TABLE "ritiri" ADD COLUMN "pianificazione_origine" "origine_pianificazione";

SET LOCAL row_security = off;

-- Tutte le date, anche i ritiri futuri delle serie. NON_ESEGUITO si puo' riprogrammare; ANNULLATO e' finale.
UPDATE "ritiri" SET "pianificazione_origine" = 'MANUALE'
WHERE "stato" IN ('PROGRAMMATO', 'NON_ESEGUITO')
  AND num_nonnulls("automezzo_id", "autista_id", "ordine_giro") > 0;

ALTER TABLE "trasportatori" ADD COLUMN "deposito_sede_id" UUID;

-- Il deposito e' una sede della stessa ditta e della stessa azienda del trasportatore.
ALTER TABLE "trasportatori" ADD CONSTRAINT "trasportatori_deposito_fkey"
  FOREIGN KEY ("deposito_sede_id", "ditta_id", "tenant_id") REFERENCES "sedi_ditte"("id", "ditta_id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Tabelle -------------------------------------------------------------------------------

CREATE TABLE "zone_giro" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "nome" VARCHAR(100) NOT NULL,
    -- Bit 0 = lunedi' ... bit 6 = domenica.
    "giorni_settimana" SMALLINT NOT NULL DEFAULT 127,
    "versione" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "zone_giro_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "zone_giro_giorni_validi" CHECK ("giorni_settimana" BETWEEN 1 AND 127)
);

CREATE TABLE "zone_giro_comuni" (
    "zona_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "codice_istat" VARCHAR(6) NOT NULL,

    CONSTRAINT "zone_giro_comuni_pkey" PRIMARY KEY ("zona_id", "codice_istat")
);

CREATE TABLE "zone_giro_automezzi" (
    "zona_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "automezzo_id" UUID NOT NULL,

    CONSTRAINT "zone_giro_automezzi_pkey" PRIMARY KEY ("zona_id", "automezzo_id")
);

CREATE TABLE "coordinate_comuni" (
    "codice_istat" VARCHAR(6) NOT NULL,
    "latitudine" DECIMAL(9,6) NOT NULL,
    "longitudine" DECIMAL(9,6) NOT NULL,
    "fonte" VARCHAR(30) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coordinate_comuni_pkey" PRIMARY KEY ("codice_istat"),
    CONSTRAINT "coordinate_comuni_limiti" CHECK (
      "latitudine" BETWEEN -90 AND 90 AND "longitudine" BETWEEN -180 AND 180)
);

-- Coordinate NULL = indirizzo cercato e non trovato.
CREATE TABLE "cache_geocodifica" (
    "indirizzo_hash" VARCHAR(32) NOT NULL,
    "latitudine" DECIMAL(9,6),
    "longitudine" DECIMAL(9,6),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cache_geocodifica_pkey" PRIMARY KEY ("indirizzo_hash"),
    CONSTRAINT "cache_geocodifica_coordinate_coerenti" CHECK (
      ("latitudine" IS NULL) = ("longitudine" IS NULL)
      AND ("latitudine" IS NULL OR "latitudine" BETWEEN -90 AND 90)
      AND ("longitudine" IS NULL OR "longitudine" BETWEEN -180 AND 180))
);

-- Indici e unici (prima delle chiavi esterne composite, che li usano) -------------------

CREATE UNIQUE INDEX "zone_giro_id_tenant_id_key" ON "zone_giro"("id", "tenant_id");
-- Indice su espressione: solo in SQL.
CREATE UNIQUE INDEX "zone_giro_tenant_id_nome_key" ON "zone_giro"("tenant_id", lower("nome"));
-- Un comune sta in al piu' una zona dell'azienda.
CREATE UNIQUE INDEX "zone_giro_comuni_tenant_id_codice_istat_key" ON "zone_giro_comuni"("tenant_id", "codice_istat");
CREATE INDEX "zone_giro_automezzi_tenant_id_automezzo_id_idx" ON "zone_giro_automezzi"("tenant_id", "automezzo_id");

-- Chiavi esterne -----------------------------------------------------------------------

ALTER TABLE "zone_giro" ADD CONSTRAINT "zone_giro_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Anche le figlie cascano direttamente dall'azienda: con la sola cascata a due livelli (azienda, zona) il
-- controllo NO ACTION sul mezzo scatterebbe prima che le righe di `zone_giro_automezzi` spariscano.
ALTER TABLE "zone_giro_comuni" ADD CONSTRAINT "zone_giro_comuni_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "zone_giro_automezzi" ADD CONSTRAINT "zone_giro_automezzi_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "zone_giro_comuni" ADD CONSTRAINT "zone_giro_comuni_zona_fkey" FOREIGN KEY ("zona_id", "tenant_id") REFERENCES "zone_giro"("id", "tenant_id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "zone_giro_automezzi" ADD CONSTRAINT "zone_giro_automezzi_zona_fkey" FOREIGN KEY ("zona_id", "tenant_id") REFERENCES "zone_giro"("id", "tenant_id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "zone_giro_automezzi" ADD CONSTRAINT "zone_giro_automezzi_automezzo_fkey" FOREIGN KEY ("automezzo_id", "tenant_id") REFERENCES "automezzi"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- RLS, in fondo ------------------------------------------------------------------------

ALTER TABLE "zone_giro" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "zone_giro" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "zone_giro"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "zone_giro" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "zone_giro_comuni" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "zone_giro_comuni" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "zone_giro_comuni"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "zone_giro_comuni" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "zone_giro_automezzi" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "zone_giro_automezzi" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "zone_giro_automezzi"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "zone_giro_automezzi" FOR SELECT TO wasteflow_lettura USING (true);
