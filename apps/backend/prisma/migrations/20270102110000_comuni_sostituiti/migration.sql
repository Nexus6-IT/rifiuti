-- Comuni superati (fusioni, cambio di provincia): codice ISTAT del comune che li sostituisce.
-- NULL = comune attuale. Solo additiva; il valore lo scrive il seeder dei dati di riferimento.
ALTER TABLE "istat_comuni" ADD COLUMN "sostituito_da" VARCHAR(6);
