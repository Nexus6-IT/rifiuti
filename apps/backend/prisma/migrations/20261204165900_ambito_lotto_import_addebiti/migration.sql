-- Import dal gestionale precedente, pezzo I12a: nuovo ambito di lotto `ADDEBITI` (catalogo addebiti).
--
-- Cosa fa:
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. aggiunge il valore `ADDEBITI` all'enum `ambito_lotto_import`.
-- E' una migration da sola: un valore di enum aggiunto in una transazione non si puo' usare nella stessa
-- transazione, e la migration successiva (`20261204170000_addebiti_provenienza`) non lo usa, ma tenere
-- l'`ALTER TYPE` isolato evita ogni dubbio (stessa scelta del piano per l'enum `ARCHIVIO` di I11).
-- Additiva: nessun dato e nessuna colonna cambiano; i lotti esistenti restano come sono.
--
-- Ripristino a mano: Postgres non sa togliere un valore da un enum. Se nessun lotto usa `ADDEBITI`
-- (`SELECT count(*) FROM lotti_import WHERE ambito = 'ADDEBITI'` = 0) il valore resta inerte e si lascia.
-- Per toglierlo davvero serve ricreare il tipo (`ALTER TABLE lotti_import ALTER COLUMN ambito TYPE text`,
-- `DROP TYPE`, `CREATE TYPE` senza il valore, `ALTER COLUMN ... TYPE ambito_lotto_import USING ambito::...`)
-- con l'indice parziale `lotti_import_in_corso_key` rifatto: da fare solo a tabella senza lotti ADDEBITI.
-- Ripristino da migration fallita (P3009): transazionale; se il valore non c'e':
-- `npx prisma migrate resolve --rolled-back 20261204165900_ambito_lotto_import_addebiti`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

ALTER TYPE "ambito_lotto_import" ADD VALUE IF NOT EXISTS 'ADDEBITI';
