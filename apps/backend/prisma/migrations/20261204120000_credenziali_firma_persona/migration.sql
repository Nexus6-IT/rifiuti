-- App campo, pezzo C1: credenziale CA-RENTRI per persona.
--
-- Solo aggiunte (migration additiva): una tabella nuova con RLS ENABLE + FORCE e due colonne nullable
-- sulla sessione di firma RENTRI.
--
--  * `credenziali_firma_persona`: il `credentials_id` (9 caratteri, NON un segreto: la chiave sta
--    nell'HSM di RENTRI) con cui una persona firma al posto della credenziale dell'azienda. Una sola
--    ATTIVA per utente e una sola ATTIVA per `credentials_id` nell'azienda (indici unici parziali).
--    Mai cancellata: la revoca e' un UPDATE (`v_senza_cancellazione`), cosi' le firme gia' apposte
--    restano tracciabili. Il backend non conosce ne' salva mai un PIN.
--  * `fir_sessioni_firma_rentri.credentials_id` / `credenziale_persona_id`: la credenziale scelta per
--    la sessione. NULL = credenziale dell'azienda (sessioni precedenti incluse).
--
-- ROLLBACK (solo prima dell'uso): ALTER TABLE fir_sessioni_firma_rentri DROP COLUMN credenziale_persona_id,
-- DROP COLUMN credentials_id; DROP TABLE credenziali_firma_persona; poi
-- `npx prisma migrate resolve --rolled-back 20261204120000_credenziali_firma_persona`.

SET LOCAL lock_timeout = '5s';

CREATE TABLE "credenziali_firma_persona" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "utente_id" UUID NOT NULL,
    "credentials_id" VARCHAR(9) NOT NULL,
    "stato" VARCHAR(12) NOT NULL DEFAULT 'ATTIVA',
    "verificata_il" TIMESTAMPTZ(3) NOT NULL,
    "stato_ente" VARCHAR(20),
    "siti_abilitati" INTEGER,
    "sostituisce_id" UUID,
    "creata_da" UUID NOT NULL,
    "creata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revocata_da" UUID,
    "revocata_il" TIMESTAMPTZ(3),
    "motivo_revoca" VARCHAR(200),

    CONSTRAINT "credenziali_firma_persona_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credenziali_firma_persona_credentials_id_len" CHECK (char_length("credentials_id") = 9),
    CONSTRAINT "credenziali_firma_persona_stato_valido" CHECK ("stato" IN ('ATTIVA', 'REVOCATA')),
    CONSTRAINT "credenziali_firma_persona_revoca_coerente" CHECK (("stato" = 'REVOCATA') = ("revocata_il" IS NOT NULL))
);

CREATE UNIQUE INDEX "credenziali_firma_persona_id_tenant_id_key" ON "credenziali_firma_persona"("id", "tenant_id");
CREATE INDEX "credenziali_firma_persona_utente_idx" ON "credenziali_firma_persona"("tenant_id", "utente_id", "creata_il");
CREATE UNIQUE INDEX "credenziali_firma_persona_utente_attiva_key" ON "credenziali_firma_persona"("tenant_id", "utente_id") WHERE "stato" = 'ATTIVA';
CREATE UNIQUE INDEX "credenziali_firma_persona_credentials_attiva_key" ON "credenziali_firma_persona"("tenant_id", "credentials_id") WHERE "stato" = 'ATTIVA';

ALTER TABLE "credenziali_firma_persona" ADD CONSTRAINT "credenziali_firma_persona_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "credenziali_firma_persona" ADD CONSTRAINT "credenziali_firma_persona_utente_fkey" FOREIGN KEY ("utente_id", "tenant_id") REFERENCES "users"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "credenziali_firma_persona" ADD CONSTRAINT "credenziali_firma_persona_sostituisce_fkey" FOREIGN KEY ("sostituisce_id", "tenant_id") REFERENCES "credenziali_firma_persona"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "fir_sessioni_firma_rentri" ADD COLUMN "credentials_id" VARCHAR(9);
ALTER TABLE "fir_sessioni_firma_rentri" ADD COLUMN "credenziale_persona_id" UUID;
ALTER TABLE "fir_sessioni_firma_rentri" ADD CONSTRAINT "fir_sessioni_firma_rentri_cred_persona_fkey" FOREIGN KEY ("credenziale_persona_id", "tenant_id") REFERENCES "credenziali_firma_persona"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- RLS --------------------------------------------------------------------------------------------

ALTER TABLE "credenziali_firma_persona" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "credenziali_firma_persona" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "credenziali_firma_persona"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "credenziali_firma_persona" FOR SELECT TO wasteflow_lettura USING (true);

-- Se i ruoli esistono gia' (database con `ops/db-ruoli.sh` eseguito), niente cancellazione:
-- la revoca e' un UPDATE. Su un database nuovo ci pensa `prisma/sql/ruoli-db.sql`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_app') THEN
    REVOKE DELETE, TRUNCATE ON "credenziali_firma_persona" FROM wasteflow_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_sistema') THEN
    REVOKE DELETE, TRUNCATE ON "credenziali_firma_persona" FROM wasteflow_sistema;
  END IF;
END
$$;
