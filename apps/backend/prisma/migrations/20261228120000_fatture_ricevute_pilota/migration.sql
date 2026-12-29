-- Fatture ricevute: cio' che serve prima di collegare un provider SDI reale (seguiti della 4.5p, vedi
-- `20261218120000_fatture_ricevute`).
--
-- Cosa fa:
--   1. `eventi_sdi_ricevuti.tentativi`: elaborazioni fallite; uno scarto per guasto ne chiede almeno 5.
--   2. `eventi_sdi_ricevuti.in_carico_fino_al`: chi elabora l'evento ora; con piu' istanze del backend, o due
--      giri insieme, lo prende una sola. Null o passato = libero.
--   3. indice parziale `eventi_sdi_ricevuti_id_fattura_idx` sull'id della fattura presso il provider, per
--      riconciliazione e arrivi scartati. Sui primi 200 caratteri: l'id arriva da fuori, senza un limite, e
--      una voce di indice oltre ~2700 byte farebbe fallire l'INSERT del webhook, cioe' perdere la fattura.
--      Le query confrontano anche il valore intero.
--   4. `configurazioni_sdi.collegamento_dal`: da quando vale l'account di ora. Gli arrivi precedenti sono di un
--      altro account e non si riaprono. Null = mai cambiato.
--   5. `tenants_registro_protetto_fn`: un'azienda con sole fatture ricevute non si cancella piu' (la cascata
--      porterebbe via gli originali archiviati). Per il resto e' quella di `20261121110000`.
--   6. `fatture_ricevute.ambiente`: da quale ambiente del provider e' arrivata. `SANDBOX` = fattura di prova.
--      Null = caricata a mano, o archiviata prima di questa colonna: non e' di prova. Il trigger
--      `fatture_ricevute_solo_canali` la rende immutabile come il resto della riga. I due unici si allargano
--      di «e' di prova»: una fattura di prova non deve nascondere quella vera con la stessa chiave.
--   7. `eventi_sdi_ricevuti.risolto_il`, `risolto_da`, `risolto_motivo`: un arrivo scartato segnato come
--      risolto da una persona. L'evento non si cancella; i tre campi stanno insieme (CHECK).
--
-- Sicura in deploy: nessun dato esistente cambia; i due DROP sono di indici sostituiti da altri piu' larghi,
-- che le righe esistenti rispettano gia'. Il codice precedente ignora le novita' (i suoi INSERT usano
-- `ON CONFLICT DO NOTHING` senza nominare l'indice). Le tabelle toccate hanno gia' RLS ENABLE + FORCE.
--
-- Ripristino a mano, in quest'ordine:
--   ALTER TABLE eventi_sdi_ricevuti DROP COLUMN risolto_il, DROP COLUMN risolto_da, DROP COLUMN risolto_motivo;
--   ricreare `fatture_ricevute_chiave_key` e `fatture_ricevute_file_id_indice_body_key` di `20261218120000`
--     (falliscono se intanto e' entrata una fattura di prova uguale a una vera: in quel caso tenere i nuovi);
--   DROP INDEX fatture_ricevute_chiave_prova_key, fatture_ricevute_file_id_indice_body_prova_key;
--   ALTER TABLE fatture_ricevute DROP COLUMN ambiente;
--   rieseguire il CREATE OR REPLACE FUNCTION di `20261121110000_tenants_registro_protetto`;
--   ALTER TABLE configurazioni_sdi DROP COLUMN collegamento_dal;
--   DROP INDEX eventi_sdi_ricevuti_id_fattura_idx;
--   ALTER TABLE eventi_sdi_ricevuti DROP COLUMN in_carico_fino_al, DROP COLUMN tentativi;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261228120000_fatture_ricevute_pilota';

SET LOCAL lock_timeout = '5s';

ALTER TABLE "eventi_sdi_ricevuti" ADD COLUMN "tentativi" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "in_carico_fino_al" TIMESTAMPTZ(3);

CREATE INDEX "eventi_sdi_ricevuti_id_fattura_idx" ON "eventi_sdi_ricevuti"
  ("tenant_id", "provider", (left("corpo"->>'idFatturaProvider', 200)))
  WHERE "corpo"->>'tipoEvento' = 'FATTURA_RICEVUTA';

ALTER TABLE "configurazioni_sdi" ADD COLUMN "collegamento_dal" TIMESTAMPTZ(3);

-- I permessi (REVOKE da PUBLIC) e il trigger restano quelli di prima.
CREATE OR REPLACE FUNCTION tenants_registro_protetto_fn() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_setting('app.consenti_cancellazione_azienda', true) = 'on'
     AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = session_user AND rolsuper) THEN
    RETURN OLD;
  END IF;

  IF EXISTS (SELECT 1 FROM public.waste_movements WHERE tenant_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.firs WHERE tenant_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.lotti_import WHERE tenant_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.file_fatture_ricevute WHERE tenant_id = OLD.id) THEN
    RAISE EXCEPTION 'cancellazione azienda rifiutata: l''azienda ha registro, FIR, lotti di import o fatture ricevute'
      USING ERRCODE = '23514';
  END IF;

  RETURN OLD;
END;
$$;

-- Fatture di prova -----------------------------------------------------------------------

ALTER TABLE "fatture_ricevute" ADD COLUMN "ambiente" VARCHAR(12),
  ADD CONSTRAINT "fatture_ricevute_ambiente_ammesso"
    CHECK ("ambiente" IN ('SANDBOX', 'PRODUZIONE')),
  ADD CONSTRAINT "fatture_ricevute_ambiente_solo_provider"
    CHECK ("ambiente" IS NULL OR "origine" = 'PROVIDER');

-- Prima i nuovi, poi via i vecchi: gli unici non mancano mai. Prisma non conosce le espressioni: solo in SQL.
CREATE UNIQUE INDEX "fatture_ricevute_chiave_prova_key" ON "fatture_ricevute"
  ("tenant_id", "cedente_id", "tipo_documento", "numero", "data", ("ambiente" IS NOT DISTINCT FROM 'SANDBOX'));
CREATE UNIQUE INDEX "fatture_ricevute_file_id_indice_body_prova_key" ON "fatture_ricevute"
  ("file_id", "indice_body", ("ambiente" IS NOT DISTINCT FROM 'SANDBOX'));
DROP INDEX "fatture_ricevute_chiave_key";
DROP INDEX "fatture_ricevute_file_id_indice_body_key";

-- Arrivi scartati segnati come risolti ---------------------------------------------------

ALTER TABLE "eventi_sdi_ricevuti" ADD COLUMN "risolto_il" TIMESTAMPTZ(3),
  ADD COLUMN "risolto_da" UUID,
  ADD COLUMN "risolto_motivo" VARCHAR(200),
  ADD CONSTRAINT "eventi_sdi_ricevuti_risolto_completo"
    CHECK (num_nonnulls("risolto_il", "risolto_da", "risolto_motivo") IN (0, 3));
