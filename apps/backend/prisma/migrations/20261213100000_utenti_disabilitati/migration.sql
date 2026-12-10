-- Utenti disabilitati nel DB (pila 9, pezzo H5).
--
-- Cosa fa (additivo, una sola colonna, nessun trigger, nessun GRANT nuovo: e' una colonna di una tabella esistente):
--   `users.disabilitato_il` TIMESTAMPTZ NULL. NULL = utente abilitato; valorizzato = disabilitato da quel momento.
--   Prima la disabilitazione viveva solo su Keycloak: il DB non la conosceva, quindi destinatari delle email e
--   avvisi non potevano escludere chi non lavora piu' li', e la riabilitazione non era possibile dall'app.
--   Nessun DEFAULT e nessun NOT NULL: l'ADD COLUMN resta solo metadati (nessuna riscrittura della tabella, letta da
--   ogni richiesta). Gli utenti gia' disabilitati su Keycloak restano NULL finche' non si esegue la CLI di
--   allineamento (docs/operazioni/allineamento-utenti-disabilitati.md).
--
-- Rollback (a mano, solo se nessun codice nuovo e' in esecuzione):
--   BEGIN;
--   ALTER TABLE "users" DROP COLUMN "disabilitato_il";
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261213100000_utenti_disabilitati';
--   COMMIT;

SET LOCAL lock_timeout = '5s';

ALTER TABLE "users" ADD COLUMN "disabilitato_il" TIMESTAMPTZ(3);
