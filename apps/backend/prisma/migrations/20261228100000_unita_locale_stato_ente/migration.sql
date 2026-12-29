-- Stato della sede letto dall'ente all'ultima sincronizzazione: serve a dire perche' la sede
-- principale non e' attiva (cessata, sospesa, da confermare). NULL = inserita o cambiata a mano.
-- Solo additiva: la tabella ha gia' RLS ENABLE e FORCE.
ALTER TABLE "rentri_unita_locali" ADD COLUMN "stato_ente" VARCHAR(20);
