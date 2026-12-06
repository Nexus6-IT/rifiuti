-- Import dal gestionale precedente, pezzo I12b: nuovo ambito di lotto `CONTRATTI` (clienti, contratti,
-- elenchi, righe di addebito e marcatori del pregresso).
--
-- Cosa fa:
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. aggiunge il valore `CONTRATTI` all'enum `ambito_lotto_import`.
-- E' una migration da sola (un valore di enum aggiunto in una transazione non si usa nella stessa
-- transazione): la migration successiva (`20261205100100_contratti_provenienza`) cita 'CONTRATTI' solo come
-- testo dentro il corpo di una funzione, mai come valore dell'enum. Additiva: nessun dato e nessuna
-- colonna cambiano; i lotti esistenti restano come sono.
--
-- Ripristino a mano: Postgres non sa togliere un valore da un enum. Se nessun lotto usa `CONTRATTI`
-- (`SELECT count(*) FROM lotti_import WHERE ambito = 'CONTRATTI'` = 0) il valore resta inerte e si lascia.
-- Per toglierlo davvero serve ricreare il tipo (vedi `20261204165900_ambito_lotto_import_addebiti`).
-- Ripristino da migration fallita (P3009): transazionale; se il valore non c'e':
-- `npx prisma migrate resolve --rolled-back 20261205100000_ambito_lotto_import_contratti`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

ALTER TYPE "ambito_lotto_import" ADD VALUE IF NOT EXISTS 'CONTRATTI';
