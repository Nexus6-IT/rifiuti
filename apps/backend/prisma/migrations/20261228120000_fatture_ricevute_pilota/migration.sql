-- Fatture ricevute: cio' che serve prima di collegare un provider SDI reale (seguiti della 4.5p, vedi
-- `20261218120000_fatture_ricevute`).
--
-- Cosa fa:
--   1. `eventi_sdi_ricevuti.tentativi`: elaborazioni fallite; uno scarto per guasto ne chiede almeno 5.
--   2. `eventi_sdi_ricevuti.in_carico_fino_al`: chi elabora l'evento ora; con piu' istanze del backend, o due
--      giri insieme, lo prende una sola. Null o passato = libero.
--
-- E' additiva e sicura in deploy: nessun DROP, nessun dato esistente cambia; il codice precedente ignora
-- le novita'. Le tabelle toccate hanno gia' RLS ENABLE + FORCE.
--
-- Ripristino a mano, in quest'ordine:
--   ALTER TABLE eventi_sdi_ricevuti DROP COLUMN in_carico_fino_al, DROP COLUMN tentativi;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261228120000_fatture_ricevute_pilota';

SET LOCAL lock_timeout = '5s';

ALTER TABLE "eventi_sdi_ricevuti" ADD COLUMN "tentativi" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "in_carico_fino_al" TIMESTAMPTZ(3);
