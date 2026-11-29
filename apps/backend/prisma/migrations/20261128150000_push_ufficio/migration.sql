-- App campo, pezzo P8: l'amministratore usa il frontend d'ufficio sul telefono e riceve avvisi push.
--
-- Solo aggiunte (migration additiva) su tabelle che hanno gia' RLS ENABLE + FORCE e i permessi del
-- ruolo applicativo (nessuna tabella nuova: il conteggio RLS non cambia).
--
--  * `sottoscrizioni_push.canale`: 'campo' (app autisti, valore delle righe esistenti) oppure
--    'ufficio' (frontend d'ufficio installato sul telefono). Un dispositivo riceve solo gli avvisi
--    del proprio canale: l'amministratore che ha anche l'app campo non riceve «il tuo giro e' cambiato».
--  * `preferenze_push.avvisi_ufficio`: interruttore per gli avvisi d'ufficio (predefinito acceso).
--
-- ROLLBACK (solo prima dell'uso): ALTER TABLE preferenze_push DROP COLUMN avvisi_ufficio;
-- ALTER TABLE sottoscrizioni_push DROP COLUMN canale; poi
-- `npx prisma migrate resolve --rolled-back 20261128150000_push_ufficio`.

SET LOCAL lock_timeout = '5s';

ALTER TABLE "sottoscrizioni_push" ADD COLUMN "canale" TEXT NOT NULL DEFAULT 'campo';
ALTER TABLE "sottoscrizioni_push" ADD CONSTRAINT "sottoscrizioni_push_canale_valido" CHECK ("canale" IN ('campo', 'ufficio'));

ALTER TABLE "preferenze_push" ADD COLUMN "avvisi_ufficio" BOOLEAN NOT NULL DEFAULT true;
