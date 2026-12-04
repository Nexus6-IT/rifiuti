-- Import dal gestionale precedente, I11 (piano import 4.3): ambito `ARCHIVIO` per gli anni precedenti
-- al taglio (sola consultazione).
--
-- Cosa fa: aggiunge il valore `ARCHIVIO` all'enum `ambito_lotto_import`. Sta in una migration a se':
-- un valore nuovo di un enum non si puo' usare nella stessa transazione in cui nasce, e le tabelle
-- dell'archivio (migration successiva `20261204180100_archivio_importato`) lo citano nei trigger.
--
-- Additiva: nessuna riga esistente cambia. `lotti_import_in_corso_key` (unico parziale su azienda,
-- archivio e ambito) vale anche per il nuovo ambito: un solo lotto ARCHIVIO in corso per anno.
--
-- Ripristino a mano: PostgreSQL non sa togliere un valore da un enum. Se non esiste nessun lotto
-- ARCHIVIO basta lasciarlo (inerte). Per toglierlo davvero: ricreare il tipo senza `ARCHIVIO`
-- (`ALTER TYPE ... RENAME`, `CREATE TYPE`, `ALTER TABLE lotti_import ALTER COLUMN ambito TYPE ... USING
-- ambito::text::...`, `DROP TYPE`) e poi
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261204180000_ambito_lotto_import_archivio';
--
-- Da migration fallita (P3009): se il valore non e' in `pg_enum` per `ambito_lotto_import`:
-- `npx prisma migrate resolve --rolled-back 20261204180000_ambito_lotto_import_archivio`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

ALTER TYPE "ambito_lotto_import" ADD VALUE IF NOT EXISTS 'ARCHIVIO';
