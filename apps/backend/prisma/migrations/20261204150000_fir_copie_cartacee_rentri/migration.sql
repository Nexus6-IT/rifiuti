-- FIR RENTRI in viaggio, pezzo P11 (copie cartacee): `fir_copie_cartacee_rentri`.
--
-- Registro locale delle copie del FIR CARTACEO presso l'ente. Il trasportatore carica la scansione (`verso`
-- `CARICATA`); l'ente la rende disponibile a produttore, trasportatori e intermediari, che la confermano o la
-- respingono (`verso` `RICEVUTA`, una riga per ruolo in cui la nostra azienda compare). `fir_id` e' NULLABLE: la copia
-- cartacea puo' riguardare un FIR che in WasteFlow non c'e' (formulario cartaceo senza dettaglio digitale).
-- Il documento NON si conserva qui (solo nome, tipo, dimensione e impronta): si scarica dall'ente quando serve.
-- Solo tabella nuova: nessuna riga esistente toccata. FK composta `(fir_id, tenant_id)` su `firs` (con `fir_id` nullo
-- non si applica), RLS ENABLE + FORCE con `isolamento_azienda` e `sola_lettura`.
--
-- ROLLBACK (solo prima dell'uso):
--   DROP TABLE fir_copie_cartacee_rentri;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204150000_fir_copie_cartacee_rentri';

SET LOCAL lock_timeout = '5s';

CREATE TABLE "fir_copie_cartacee_rentri" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "fir_id" UUID,
    "numero_fir" VARCHAR(50) NOT NULL,
    "verso" VARCHAR(10) NOT NULL,
    "ruolo" VARCHAR(20) NOT NULL,
    "stato" VARCHAR(20) NOT NULL,
    "identificativo_ente" VARCHAR(100) NOT NULL,
    "num_iscr_sito" VARCHAR(40),
    "nome_file" VARCHAR(255),
    "mime" VARCHAR(30),
    "dimensione_byte" INTEGER,
    "sha256" VARCHAR(64),
    "data_emissione" TIMESTAMPTZ(3),
    "produttore_denominazione" VARCHAR(255),
    "caricata_il" TIMESTAMPTZ(3),
    "confermata_il" TIMESTAMPTZ(3),
    "rilevata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "aggiornata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fir_copie_cartacee_rentri_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fir_copie_cartacee_rentri_verso_valido" CHECK ("verso" IN ('CARICATA', 'RICEVUTA')),
    CONSTRAINT "fir_copie_cartacee_rentri_ruolo_valido" CHECK ("ruolo" IN ('PRODUTTORE', 'TRASPORTATORE', 'INTERMEDIARIO')),
    CONSTRAINT "fir_copie_cartacee_rentri_stato_valido" CHECK ("stato" IN ('CARICATA', 'DA_CONFERMARE', 'CONFERMATA', 'RESPINTA')),
    CONSTRAINT "fir_copie_cartacee_rentri_mime_valido" CHECK ("mime" IS NULL OR "mime" IN ('application/pdf', 'image/jpeg', 'image/png')),
    CONSTRAINT "fir_copie_cartacee_rentri_dimensione_valida" CHECK ("dimensione_byte" IS NULL OR ("dimensione_byte" > 0 AND "dimensione_byte" <= 5242880)),
    CONSTRAINT "fir_copie_cartacee_rentri_sha256_formato" CHECK ("sha256" IS NULL OR "sha256" ~ '^[0-9a-f]{64}$'),
    -- Chi carica (il trasportatore) la restituisce (`CARICATA`); chi la riceve la conferma o la respinge.
    CONSTRAINT "fir_copie_cartacee_rentri_stato_per_verso" CHECK (
      ("verso" = 'CARICATA' AND "stato" = 'CARICATA' AND "ruolo" = 'TRASPORTATORE')
      OR ("verso" = 'RICEVUTA' AND "stato" IN ('DA_CONFERMARE', 'CONFERMATA', 'RESPINTA'))
    ),
    CONSTRAINT "fir_copie_cartacee_rentri_conferma_coerente" CHECK (("stato" = 'CONFERMATA') = ("confermata_il" IS NOT NULL))
);

CREATE UNIQUE INDEX "fir_copie_cartacee_rentri_chiave_key" ON "fir_copie_cartacee_rentri"("tenant_id", "identificativo_ente", "verso", "ruolo");
CREATE INDEX "fir_copie_cartacee_rentri_numero_idx" ON "fir_copie_cartacee_rentri"("tenant_id", "numero_fir");
CREATE INDEX "fir_copie_cartacee_rentri_fir_idx" ON "fir_copie_cartacee_rentri"("fir_id", "tenant_id") WHERE "fir_id" IS NOT NULL;
CREATE INDEX "fir_copie_cartacee_rentri_da_confermare_idx" ON "fir_copie_cartacee_rentri"("tenant_id", "rilevata_il") WHERE "stato" = 'DA_CONFERMARE';

ALTER TABLE "fir_copie_cartacee_rentri" ADD CONSTRAINT "fir_copie_cartacee_rentri_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_copie_cartacee_rentri" ADD CONSTRAINT "fir_copie_cartacee_rentri_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "fir_copie_cartacee_rentri" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fir_copie_cartacee_rentri" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fir_copie_cartacee_rentri"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fir_copie_cartacee_rentri" FOR SELECT TO wasteflow_lettura USING (true);

-- Una copia registrata non si cancella (stato e conferma si aggiornano): REVOKE DELETE/TRUNCATE se i ruoli esistono
-- gia' (`ruoli-db.sql` la rifa a ogni esecuzione: la tabella sta in `v_senza_cancellazione`).
DO $ruoli$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fir_copie_cartacee_rentri" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$ruoli$;
