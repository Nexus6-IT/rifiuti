-- FIR in viaggio P7 (trasbordo parziale): il FIR figlio ricorda da quale FIR d'origine nasce.
-- Solo colonne nullable nuove e un indice: nessuna riscrittura delle righe esistenti, nessuna tabella nuova
-- (RLS e catalogo invariati: `firs` ha gia' ENABLE+FORCE). Le colonne non entrano nell'hash di integrita' ne'
-- nel documento firmato.
-- Rollback: ALTER TABLE "firs" DROP CONSTRAINT "firs_trasbordo_origine_fkey";
--           DROP INDEX "firs_tenant_trasbordo_origine_idx";
--           ALTER TABLE "firs" DROP COLUMN "rentri_trasbordo_origine_fir_id",
--             DROP COLUMN "rentri_trasbordo_origine_numero", DROP COLUMN "rentri_trasbordo_causale";

ALTER TABLE "firs"
  ADD COLUMN "rentri_trasbordo_origine_fir_id" UUID,
  ADD COLUMN "rentri_trasbordo_origine_numero" VARCHAR(50),
  ADD COLUMN "rentri_trasbordo_causale" VARCHAR(1000);

CREATE INDEX "firs_tenant_trasbordo_origine_idx" ON "firs"("tenant_id", "rentri_trasbordo_origine_fir_id");

ALTER TABLE "firs" ADD CONSTRAINT "firs_trasbordo_origine_fkey"
  FOREIGN KEY ("rentri_trasbordo_origine_fir_id", "tenant_id") REFERENCES "firs"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;
