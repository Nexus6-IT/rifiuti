-- FIR RENTRI in viaggio, pezzo P8 (nuovo destinatario): `fir_destinatari_successivi`.
--
-- Snapshot del destinatario SUCCESSIVO che l'ente ha accettato dopo un respingimento o un'accettazione parziale.
-- NON sostituisce il destinatario del FIR (firmato all'emissione): il FIR ne conserva piu' di uno, in ordine.
-- Nasce solo dopo l'esito positivo dell'ente. `evento_invio_id` (riga dello storico dell'invio) rende la scrittura
-- idempotente; `annullato_il` segna un destinatario tolto dall'ente con un reset prima della firma.
-- Solo tabella nuova: nessuna riga esistente toccata. FK composta `(fir_id, tenant_id)` su `firs`, RLS
-- ENABLE + FORCE con `isolamento_azienda` e `sola_lettura`.
--
-- ROLLBACK (solo prima dell'uso):
--   DROP TABLE fir_destinatari_successivi;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261201120000_fir_destinatari_successivi';

SET LOCAL lock_timeout = '5s';

CREATE TABLE "fir_destinatari_successivi" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "fir_id" UUID NOT NULL,
    "ordine" INTEGER NOT NULL,
    "destinatario_id" UUID,
    "sede_id" UUID,
    "denominazione" VARCHAR(255) NOT NULL,
    "codice_fiscale" VARCHAR(20),
    "num_iscr_sito" VARCHAR(30),
    "indirizzo" VARCHAR(500),
    "corpo" JSONB NOT NULL,
    "evento_invio_id" UUID NOT NULL,
    "annullato_il" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fir_destinatari_successivi_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fir_destinatari_successivi_ordine_positivo" CHECK ("ordine" >= 1),
    CONSTRAINT "fir_destinatari_successivi_identita" CHECK ("codice_fiscale" IS NOT NULL OR "num_iscr_sito" IS NOT NULL)
);

CREATE UNIQUE INDEX "fir_destinatari_successivi_ordine_key" ON "fir_destinatari_successivi"("fir_id", "tenant_id", "ordine");
CREATE UNIQUE INDEX "fir_destinatari_successivi_evento_key" ON "fir_destinatari_successivi"("fir_id", "tenant_id", "evento_invio_id");
CREATE INDEX "fir_destinatari_successivi_fir_idx" ON "fir_destinatari_successivi"("tenant_id", "fir_id");

ALTER TABLE "fir_destinatari_successivi" ADD CONSTRAINT "fir_destinatari_successivi_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_destinatari_successivi" ADD CONSTRAINT "fir_destinatari_successivi_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "fir_destinatari_successivi" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fir_destinatari_successivi" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fir_destinatari_successivi"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fir_destinatari_successivi" FOR SELECT TO wasteflow_lettura USING (true);

-- Un destinatario indicato all'ente non si cancella (si segna annullato): REVOKE DELETE/TRUNCATE anche qui, se i
-- ruoli esistono gia' (`ruoli-db.sql` la rifa a ogni esecuzione: la tabella sta in `v_senza_cancellazione`).
DO $ruoli$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fir_destinatari_successivi" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$ruoli$;
