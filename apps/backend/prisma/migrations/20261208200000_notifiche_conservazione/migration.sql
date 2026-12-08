-- Conservazione a norma (C9): tipi di notifica degli avvisi agli ADMIN.
--   CONSERVAZIONE_VERSAMENTO_FALLITO: pacchetto in errore, rifiutato, incerto da oltre un'ora, con rapporto non
--     corrispondente o versato senza rapporto da oltre 48 ore; anche documenti esclusi dalla preparazione.
--   CONSERVAZIONE_IN_SCADENZA: registro dell'anno non ancora conservato a 30 giorni dalla scadenza del versamento.
-- Additiva: nessun valore rimosso o rinominato. Va applicata FUORI da una transazione (come le altre migration su
-- questo enum): un valore aggiunto non e' utilizzabile nella stessa transazione che lo crea, e `IF NOT EXISTS` la
-- rende ripetibile.
--
-- ROLLBACK: PostgreSQL non permette di togliere un valore da un enum. Se serve tornare indietro, le righe di
-- `notifications` con questi tipi vanno prima cancellate (`DELETE FROM notifications WHERE type::text LIKE
-- 'CONSERVAZIONE_%'`); poi il tipo si ricrea senza i due valori (CREATE TYPE ... nuovo, ALTER TABLE notifications
-- ALTER COLUMN type TYPE ... USING type::text::..., DROP TYPE vecchio). In pratica i due valori inutilizzati sono
-- innocui e si lasciano: basta spegnere il job `conservazione-avvisi`.
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CONSERVAZIONE_VERSAMENTO_FALLITO';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'CONSERVAZIONE_IN_SCADENZA';
