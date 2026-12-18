-- Scansioni del FIR cartaceo salvate in continuita' RENTRI e caricate al ritorno (pila 14, P3a).
--
-- Una sola tabella nuova e vuota, `rentri_copie_cartacee_differite` (per azienda, RLS ENABLE+FORCE):
--   * una riga per FIR: la scansione (`file`, bytea, al massimo 5 MB) e i dati validati (`dati`, jsonb: soggetti, data di
--     emissione, note) con cui la si caricara' all'ente quando il servizio torna disponibile;
--   * `stato`: DA_CARICARE, IN_CORSO (caricamento all'ente in atto: claim atomico contro il doppio POST, riprendibile dopo 15 minuti) e IN_ERRORE tengono il file; CARICATA e ANNULLATA lo hanno cancellato (CHECK). Il file non e'
--     un documento da conservare: serve solo a essere inviato, poi si cancella (nessuna scadenza automatica in questa pila);
--   * unico parziale `(tenant_id, fir_id)` per le righe DA_CARICARE/IN_ERRORE: una sola scansione in attesa o in corso per FIR;
--   * `copia_id` collega la riga alla copia registrata presso l'ente (`fir_copie_cartacee_rentri`) a caricamento riuscito.
--
-- Nessuna colonna aggiunta a tabelle esistenti, nessun backfill. Catalogo RLS: 122 -> 123.
-- Il caricamento AUTOMATICO resta dietro `RENTRI_COPIA_DIFFERITA_AUTOMATICA` (spento): non cambia lo schema.
--
-- Rollback (a mano, COME `wasteflow` superuser, dopo aver ritirato il codice che la legge; se la tabella non e' vuota
-- esportare prima le righe: i file sono dati di clienti):
--   SELECT count(*) FROM rentri_copie_cartacee_differite;
--   BEGIN;
--   DROP TABLE rentri_copie_cartacee_differite;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261218110000_copie_cartacee_differite';
--   COMMIT;

SET LOCAL lock_timeout = '5s';

CREATE TABLE "rentri_copie_cartacee_differite" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "fir_id" UUID NOT NULL,
  "periodo_id" UUID NOT NULL,
  "numero_fir" VARCHAR(50) NOT NULL,
  "dati" JSONB NOT NULL,
  "file" BYTEA,
  "nome_file" VARCHAR(255) NOT NULL,
  "mime" VARCHAR(30) NOT NULL,
  "dimensione_byte" INTEGER NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "stato" VARCHAR(20) NOT NULL DEFAULT 'DA_CARICARE',
  "copia_id" UUID,
  "errore_codice" VARCHAR(100),
  "salvata_da" UUID,
  "salvata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "caricata_il" TIMESTAMPTZ(3),
  "aggiornata_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rentri_copie_cartacee_differite_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rentri_copie_cartacee_differite_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rentri_copie_cartacee_differite_fir_fkey" FOREIGN KEY ("fir_id", "tenant_id")
    REFERENCES "firs"("id", "tenant_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rentri_copie_cartacee_differite_periodo_fkey" FOREIGN KEY ("periodo_id", "tenant_id")
    REFERENCES "rentri_continuita_periodi"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "rentri_copie_cartacee_differite_copia_fkey" FOREIGN KEY ("copia_id")
    REFERENCES "fir_copie_cartacee_rentri"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "rentri_copie_cartacee_differite_stato_check"
    CHECK ("stato" IN ('DA_CARICARE', 'IN_CORSO', 'CARICATA', 'IN_ERRORE', 'ANNULLATA')),
  CONSTRAINT "rentri_copie_cartacee_differite_file_check"
    CHECK (("file" IS NULL) = ("stato" IN ('CARICATA', 'ANNULLATA'))),
  CONSTRAINT "rentri_copie_cartacee_differite_dimensione_check"
    CHECK ("dimensione_byte" > 0 AND "dimensione_byte" <= 5242880 AND ("file" IS NULL OR octet_length("file") = "dimensione_byte"))
);
CREATE UNIQUE INDEX "rentri_copie_cartacee_differite_id_tenant_id_key"
  ON "rentri_copie_cartacee_differite"("id", "tenant_id");
CREATE UNIQUE INDEX "rentri_copie_cartacee_differite_in_attesa_key"
  ON "rentri_copie_cartacee_differite"("tenant_id", "fir_id") WHERE "stato" IN ('DA_CARICARE', 'IN_CORSO', 'IN_ERRORE');
CREATE INDEX "rentri_copie_cartacee_differite_fir_idx"
  ON "rentri_copie_cartacee_differite"("tenant_id", "fir_id", "stato");
CREATE INDEX "rentri_copie_cartacee_differite_periodo_idx"
  ON "rentri_copie_cartacee_differite"("tenant_id", "periodo_id", "stato");

-- Privilegi, se i ruoli esistono gia' (`ruoli-db.sql` rifa' lo stesso a ogni esecuzione): le righe non si cancellano
-- (cambiano stato e perdono il file), come le voci di riallineamento.
DO $priv$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON rentri_copie_cartacee_differite FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$priv$;

-- RLS, in fondo (stessa forma di `rentri_riallineamenti`).
ALTER TABLE "rentri_copie_cartacee_differite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rentri_copie_cartacee_differite" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "rentri_copie_cartacee_differite"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "rentri_copie_cartacee_differite" FOR SELECT TO wasteflow_lettura USING (true);
