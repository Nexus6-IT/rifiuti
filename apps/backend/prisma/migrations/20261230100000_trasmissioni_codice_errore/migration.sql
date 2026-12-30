-- Codice dell'errore di una trasmissione dei dati dei pericolosi (`fir_trasmissioni_rentri`).
--
-- `codice_errore` permette di riconoscere un motivo (il rifiuto dell'unita' locale) senza leggere il testo di
-- `errore`. NULL: righe senza codice, comprese quelle precedenti a questa migration (per loro vale ancora il testo).
--
-- Una sola colonna NULLABLE senza default, nessun backfill, nessuna riga toccata; la RLS della tabella non cambia.
--
-- ROLLBACK (a mano, dopo aver ritirato il codice che la legge; si perde solo il codice):
--   ALTER TABLE fir_trasmissioni_rentri DROP COLUMN codice_errore;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261230100000_trasmissioni_codice_errore';

SET LOCAL lock_timeout = '5s';

ALTER TABLE "fir_trasmissioni_rentri" ADD COLUMN "codice_errore" VARCHAR(60);
