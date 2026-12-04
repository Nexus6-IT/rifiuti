-- FIR RENTRI in viaggio, pezzo P10 (quarta copia digitale): `fir_copie_rentri`.
--
-- Registro locale delle copie digitali del formulario presso l'ente: una riga per FIR e per ruolo in cui la nostra
-- azienda compare (`DESTINATARIO` = l'abbiamo restituita noi; `PRODUTTORE`/`TRASPORTATORE`/`INTERMEDIARIO` = l'ente
-- l'ha resa disponibile a noi, da confermare). La conferma della presa visione e' sempre un gesto dell'utente.
-- Solo tabella nuova: nessuna riga esistente toccata. FK composta `(fir_id, tenant_id)` su `firs`, RLS ENABLE +
-- FORCE con `isolamento_azienda` e `sola_lettura`.
--
-- ROLLBACK (solo prima dell'uso):
--   DROP TABLE fir_copie_rentri;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204130000_fir_copie_rentri';

SET LOCAL lock_timeout = '5s';

CREATE TABLE "fir_copie_rentri" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "fir_id" UUID NOT NULL,
    "numero_fir" VARCHAR(50) NOT NULL,
    "ruolo" VARCHAR(20) NOT NULL,
    "stato" VARCHAR(20) NOT NULL,
    "identificativo_ente" VARCHAR(100) NOT NULL,
    "num_iscr_sito" VARCHAR(40),
    "xfir_sha256" VARCHAR(64),
    "caricata_il" TIMESTAMPTZ(3),
    "confermata_il" TIMESTAMPTZ(3),
    "rilevata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "aggiornata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fir_copie_rentri_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fir_copie_rentri_ruolo_valido" CHECK ("ruolo" IN ('DESTINATARIO', 'PRODUTTORE', 'TRASPORTATORE', 'INTERMEDIARIO')),
    CONSTRAINT "fir_copie_rentri_stato_valido" CHECK ("stato" IN ('CARICATA', 'DA_CONFERMARE', 'CONFERMATA')),
    CONSTRAINT "fir_copie_rentri_sha256_formato" CHECK ("xfir_sha256" IS NULL OR "xfir_sha256" ~ '^[0-9a-f]{64}$'),
    -- Il destinatario restituisce la copia (`CARICATA`); gli altri ruoli la ricevono (`DA_CONFERMARE`/`CONFERMATA`).
    CONSTRAINT "fir_copie_rentri_stato_per_ruolo" CHECK (
      ("ruolo" = 'DESTINATARIO' AND "stato" = 'CARICATA')
      OR ("ruolo" <> 'DESTINATARIO' AND "stato" IN ('DA_CONFERMARE', 'CONFERMATA'))
    ),
    CONSTRAINT "fir_copie_rentri_conferma_coerente" CHECK (("stato" = 'CONFERMATA') = ("confermata_il" IS NOT NULL))
);

CREATE UNIQUE INDEX "fir_copie_rentri_ruolo_key" ON "fir_copie_rentri"("fir_id", "tenant_id", "ruolo");
CREATE INDEX "fir_copie_rentri_da_confermare_idx" ON "fir_copie_rentri"("tenant_id", "rilevata_il") WHERE "stato" = 'DA_CONFERMARE';

ALTER TABLE "fir_copie_rentri" ADD CONSTRAINT "fir_copie_rentri_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_copie_rentri" ADD CONSTRAINT "fir_copie_rentri_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "fir_copie_rentri" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fir_copie_rentri" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fir_copie_rentri"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fir_copie_rentri" FOR SELECT TO wasteflow_lettura USING (true);

-- Una copia registrata non si cancella (stato e conferma si aggiornano): REVOKE DELETE/TRUNCATE se i ruoli esistono
-- gia' (`ruoli-db.sql` la rifa a ogni esecuzione: la tabella sta in `v_senza_cancellazione`).
DO $ruoli$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fir_copie_rentri" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$ruoli$;
