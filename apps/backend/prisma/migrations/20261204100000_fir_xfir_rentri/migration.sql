-- FIR RENTRI in viaggio, pezzo P9 (xFIR collegato al flusso): `fir_xfir_rentri`.
--
-- Archivio dei contenitori xFIR (ASiC-E) scaricati dall'ente. L'xFIR cambia a ogni firma: un FIR ne ha piu' versioni,
-- distinte dall'hash (`sha256`); la stessa versione non si salva due volte. `contenuto` e' lo ZIP tale e quale
-- (BYTEA). `esito_validazione` e' scritto dopo, dalla validazione dell'ente (`POST /xfir/valida`).
-- Solo tabella nuova: nessuna riga esistente toccata. FK composta `(fir_id, tenant_id)` su `firs`, RLS
-- ENABLE + FORCE con `isolamento_azienda` e `sola_lettura`.
--
-- ROLLBACK (solo prima dell'uso):
--   DROP TABLE fir_xfir_rentri;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204100000_fir_xfir_rentri';

SET LOCAL lock_timeout = '5s';

CREATE TABLE "fir_xfir_rentri" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "fir_id" UUID NOT NULL,
    "numero_fir" VARCHAR(50) NOT NULL,
    "contenuto" BYTEA NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "dimensione" INTEGER NOT NULL,
    "nome_file" VARCHAR(255),
    "stato_formulario" VARCHAR(50),
    "scaricato_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "origine" VARCHAR(20) NOT NULL,
    "esito_validazione" JSONB,
    "validato_il" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fir_xfir_rentri_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fir_xfir_rentri_dimensione_positiva" CHECK ("dimensione" > 0),
    CONSTRAINT "fir_xfir_rentri_sha256_formato" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "fir_xfir_rentri_origine_valida" CHECK ("origine" IN ('AUTOMATICO', 'MANUALE'))
);

CREATE UNIQUE INDEX "fir_xfir_rentri_sha256_key" ON "fir_xfir_rentri"("fir_id", "tenant_id", "sha256");
CREATE INDEX "fir_xfir_rentri_fir_idx" ON "fir_xfir_rentri"("tenant_id", "fir_id", "scaricato_il");

ALTER TABLE "fir_xfir_rentri" ADD CONSTRAINT "fir_xfir_rentri_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_xfir_rentri" ADD CONSTRAINT "fir_xfir_rentri_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "fir_xfir_rentri" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fir_xfir_rentri" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fir_xfir_rentri"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fir_xfir_rentri" FOR SELECT TO wasteflow_lettura USING (true);

-- Una versione dell'xFIR archiviata non si cancella: REVOKE DELETE/TRUNCATE se i ruoli esistono gia'
-- (`ruoli-db.sql` la rifa a ogni esecuzione: la tabella sta in `v_senza_cancellazione`).
DO $ruoli$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fir_xfir_rentri" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$ruoli$;
