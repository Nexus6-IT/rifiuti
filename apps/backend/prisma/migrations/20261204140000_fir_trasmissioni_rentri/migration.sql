-- FIR RENTRI in viaggio, pezzo P12 (trasmissione dei dati dei FIR pericolosi): `fir_trasmissioni_rentri`.
--
-- Registro locale delle trasmissioni dei dati di un FIR con rifiuti pericolosi verso l'ente
-- (`POST /trasmissioni/operatore/{num_iscr_sito}`). Una riga per tentativo: `ESTRATTA` (dati estratti dall'xFIR,
-- trasmissione non ancora inviata), `TRASMESSA` (l'ente ha risposto con l'identificativo), `ANNULLATA` (annullata dall'utente
-- o sostituita da una trasmissione successiva: `sostituita_da_id`), `ERRORE` (rifiutata o non conclusa). Per FIR e unita'
-- locale c'e' al piu' una trasmissione `TRASMESSA`: una nuova annulla e sostituisce la precedente, come fa l'ente.
-- Solo tabella nuova: nessuna riga esistente toccata. FK composta `(fir_id, tenant_id)` su `firs`, FK composta su se' stessa
-- per la sostituzione, RLS ENABLE + FORCE con `isolamento_azienda` e `sola_lettura`.
--
-- ROLLBACK (solo prima dell'uso):
--   DROP TABLE fir_trasmissioni_rentri;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204140000_fir_trasmissioni_rentri';

SET LOCAL lock_timeout = '5s';

CREATE TABLE "fir_trasmissioni_rentri" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "fir_id" UUID NOT NULL,
    "numero_fir" VARCHAR(50) NOT NULL,
    "num_iscr_sito" VARCHAR(40) NOT NULL,
    "num_iscr_sito_produttore" VARCHAR(40),
    "identificativo_ente" VARCHAR(100),
    "transazione_estrazione_id" VARCHAR(100),
    "stato" VARCHAR(20) NOT NULL,
    "xfir_sha256" VARCHAR(64),
    "codice_eer" VARCHAR(10),
    "sostituita_da_id" UUID,
    "errore" VARCHAR(1000),
    "utente_id" UUID,
    "trasmessa_il" TIMESTAMPTZ(3),
    "annullata_il" TIMESTAMPTZ(3),
    "creata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "aggiornata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fir_trasmissioni_rentri_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fir_trasmissioni_rentri_stato_valido" CHECK ("stato" IN ('ESTRATTA', 'TRASMESSA', 'ANNULLATA', 'ERRORE')),
    CONSTRAINT "fir_trasmissioni_rentri_sha256_formato" CHECK ("xfir_sha256" IS NULL OR "xfir_sha256" ~ '^[0-9a-f]{64}$'),
    -- Una trasmissione inviata (o poi annullata) ha l'identificativo dell'ente; una solo estratta o in errore no.
    CONSTRAINT "fir_trasmissioni_rentri_identificativo_coerente" CHECK (
      "stato" NOT IN ('TRASMESSA') OR "identificativo_ente" IS NOT NULL
    ),
    CONSTRAINT "fir_trasmissioni_rentri_trasmessa_il_coerente" CHECK ("stato" <> 'TRASMESSA' OR "trasmessa_il" IS NOT NULL),
    CONSTRAINT "fir_trasmissioni_rentri_annullata_il_coerente" CHECK (("stato" = 'ANNULLATA') = ("annullata_il" IS NOT NULL)),
    -- Solo una trasmissione annullata puo' essere stata sostituita da un'altra, mai da se' stessa.
    CONSTRAINT "fir_trasmissioni_rentri_sostituzione_coerente" CHECK (
      "sostituita_da_id" IS NULL OR ("stato" = 'ANNULLATA' AND "sostituita_da_id" <> "id")
    )
);

-- La chiave composta serve alla FK di sostituzione (stesso tenant).
CREATE UNIQUE INDEX "fir_trasmissioni_rentri_id_tenant_key" ON "fir_trasmissioni_rentri"("id", "tenant_id");
-- Al piu' una trasmissione in vigore per FIR e unita' locale.
CREATE UNIQUE INDEX "fir_trasmissioni_rentri_in_vigore_key" ON "fir_trasmissioni_rentri"("fir_id", "tenant_id", "num_iscr_sito") WHERE "stato" = 'TRASMESSA';
CREATE INDEX "fir_trasmissioni_rentri_fir_idx" ON "fir_trasmissioni_rentri"("tenant_id", "fir_id", "creata_il");
CREATE INDEX "fir_trasmissioni_rentri_elenco_idx" ON "fir_trasmissioni_rentri"("tenant_id", "creata_il");

ALTER TABLE "fir_trasmissioni_rentri" ADD CONSTRAINT "fir_trasmissioni_rentri_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_trasmissioni_rentri" ADD CONSTRAINT "fir_trasmissioni_rentri_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fir_trasmissioni_rentri" ADD CONSTRAINT "fir_trasmissioni_rentri_sostituita_da_fkey" FOREIGN KEY ("sostituita_da_id", "tenant_id") REFERENCES "fir_trasmissioni_rentri"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "fir_trasmissioni_rentri" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fir_trasmissioni_rentri" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "fir_trasmissioni_rentri"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "fir_trasmissioni_rentri" FOR SELECT TO wasteflow_lettura USING (true);

-- Una trasmissione registrata non si cancella (stato e sostituzione si aggiornano): REVOKE DELETE/TRUNCATE se i ruoli
-- esistono gia' (`ruoli-db.sql` la rifa a ogni esecuzione: la tabella sta in `v_senza_cancellazione`).
DO $ruoli$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON "fir_trasmissioni_rentri" FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$ruoli$;
