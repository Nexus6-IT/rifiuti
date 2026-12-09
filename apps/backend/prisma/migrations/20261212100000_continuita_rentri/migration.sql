-- Continuita' RENTRI (pila 8, pezzo K3): modello dati. Piano docs/superpowers/plans/2026-12-08-continuita-rentri.md, §5 e §6.
--
-- Cosa fa (un solo script, transazionale, additivo; le migration esistenti NON sono toccate):
--   1. due valori di `notification_type` (`ADD VALUE IF NOT EXISTS`; non si usano in questa transazione);
--   2. cinque enum: `rentri_servizio`, `rentri_stato_ente`, `rentri_fonte_stato_ente`, `rentri_riallineamento_tipo`,
--      `rentri_riallineamento_stato`;
--   3. `rentri_stato_ente_eventi`: storico GLOBALE (nessun `tenant_id`, quindi fuori dal catalogo RLS) delle transizioni di
--      stato dell'ente. Solo inserimento, anche per il proprietario (trigger: nessun UPDATE, DELETE o TRUNCATE).
--      `riepilogo` e' un oggetto jsonb senza id di azienda (lo garantisce il codice che lo scrive; il CHECK impone solo che
--      sia un oggetto). Lo scrive solo `wasteflow_sistema`; `wasteflow_app` e `wasteflow_lettura` la leggono;
--   4. `rentri_continuita_periodi` (per azienda, RLS ENABLE+FORCE): un solo periodo aperto per azienda (unico parziale),
--      CHECK `chiuso_il >= aperto_il`, trigger: nasce aperto, i dati di apertura sono immutabili, la chiusura e l'elenco
--      completo si scrivono una volta sola (l'elenco solo dopo la chiusura);
--   5. `firs.continuita_periodo_id` (nullable, FK composta `(continuita_periodo_id, tenant_id)`): fuori dall'hash di
--      vidimazione e dai campi firmati; il trigger lo accetta solo all'emissione (da una bozza, DRAFT o AWAITING_PRODUCER
--      come `STATI_FIR_IN_BOZZA`, a uno stato che non e' bozza ne' CANCELLED, nello stesso UPDATE) e poi lo rende immutabile; un FIR non nasce col periodo. UNICA tabella esistente modificata;
--   6. `rentri_riallineamenti` (per azienda, RLS ENABLE+FORCE): due unici (§5.3): `(tenant_id, tipo, oggetto_id, periodo_id)` (rigenerare l'elenco dello stesso periodo non duplica
--      nulla, nemmeno dopo FATTA) e un unico parziale `(tenant_id, tipo, oggetto_id) WHERE stato NOT IN ('FATTA', 'NON_DOVUTA',
--      'FATTA_ALTROVE')` (mai due voci aperte sullo stesso oggetto; un periodo successivo puo' riaprire un oggetto la cui voce
--      precedente e' terminale). L'esecutore usa `ON CONFLICT DO NOTHING` (senza target) o i due target; nasce DA_FARE; trigger
--      delle transizioni ammesse (§5.3), identita' immutabile, le terminali (FATTA, NON_DOVUTA, FATTA_ALTROVE) non si
--      riaprono ne' cambiano;
--   7. REVOKE ai ruoli applicativi se esistono gia' (`prisma/sql/ruoli-db.sql` rifa' lo stesso a ogni esecuzione) e
--      `GRANT SELECT` dello storico a `wasteflow_lettura`;
--   7b. (K2, M3) unico parziale `rentri_numeri_vidimati_fir_usato_key` su `(tenant_id, fir_id) WHERE stato = 'USATO'`: un FIR
--      consuma un solo numero vidimato. Prima si controlla che non esistano duplicati e, se ci sono, la migration si ferma
--      con un messaggio che li elenca (in produzione non ce ne sono: 0 FIR RENTRI). Seconda tabella esistente toccata
--      (solo un indice, nessuna colonna);
--   8. RLS ENABLE + FORCE e le policy `isolamento_azienda` e `sola_lettura` in FONDO, solo sulle due tabelle con tenant.
--
-- Catalogo RLS: 120 -> 122 (le due tabelle con `tenant_id`).
-- Nessun backfill: le tabelle nascono vuote e la colonna di `firs` resta NULL per tutti i FIR esistenti.
--
-- Rollback (a mano, in UNA transazione, solo se nessun periodo e' stato aperto: sono evidenza di cio' che e' successo e non
-- si cancellano; va ritirato PRIMA il codice che le legge). I valori aggiunti a `notification_type` restano (PostgreSQL non
-- sa togliere un valore da un enum; sono innocui, vedi `20261208200000_notifiche_conservazione` per la ricreazione del tipo):
-- DA ESEGUIRE COME `wasteflow` (superuser): con FORCE RLS un ruolo non superuser vedrebbe 0 righe e non cancellerebbe nulla.
--   SELECT count(*) FROM rentri_continuita_periodi;            -- deve dare 0
--   SELECT count(*) FROM rentri_stato_ente_eventi;             -- storico: se non e' vuoto, esportarlo prima
--   DELETE FROM notifications WHERE type::text IN ('RENTRI_ENTE_NON_DISPONIBILE', 'RENTRI_CONTINUITA_RIALLINEAMENTO');
--   BEGIN;
--   DROP TRIGGER firs_continuita_periodo_aggiornamento ON firs;
--   DROP TRIGGER firs_continuita_periodo_inserimento ON firs;
--   DROP FUNCTION firs_continuita_periodo();
--   DROP INDEX rentri_numeri_vidimati_fir_usato_key;
--   DROP INDEX firs_tenant_continuita_idx;
--   ALTER TABLE firs DROP CONSTRAINT firs_continuita_periodo_fkey;
--   ALTER TABLE firs DROP COLUMN continuita_periodo_id;
--   DROP TABLE rentri_riallineamenti;
--   DROP TABLE rentri_continuita_periodi;
--   DROP TABLE rentri_stato_ente_eventi;
--   DROP FUNCTION rentri_riallineamenti_transizione();
--   DROP FUNCTION rentri_continuita_periodi_controlli();
--   DROP FUNCTION rentri_stato_ente_eventi_no_modifica();
--   DROP FUNCTION rentri_stato_ente_eventi_no_truncate();
--   DROP TYPE rentri_riallineamento_stato;
--   DROP TYPE rentri_riallineamento_tipo;
--   DROP TYPE rentri_fonte_stato_ente;
--   DROP TYPE rentri_stato_ente;
--   DROP TYPE rentri_servizio;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261212100000_continuita_rentri';
--   COMMIT;

SET LOCAL lock_timeout = '5s';

-- 1. Tipi di notifica (blocco separato, come la conservazione).
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'RENTRI_ENTE_NON_DISPONIBILE';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'RENTRI_CONTINUITA_RIALLINEAMENTO';

-- 2. Enum.
CREATE TYPE "rentri_servizio" AS ENUM (
  'FORMULARI', 'CA_RENTRI', 'VIDIMAZIONE_FORMULARI', 'DATI_REGISTRI', 'ANAGRAFICHE', 'CODIFICHE');
CREATE TYPE "rentri_stato_ente" AS ENUM ('SCONOSCIUTO', 'OPERATIVO', 'LENTO', 'NON_DISPONIBILE', 'IN_RIPRESA');
CREATE TYPE "rentri_fonte_stato_ente" AS ENUM ('PASSIVO', 'SONDA', 'DICHIARAZIONE');
CREATE TYPE "rentri_riallineamento_tipo" AS ENUM (
  'TRASMISSIONE_PERICOLOSO', 'COPIA_CARTACEA', 'TRASMISSIONE_REGISTRO', 'OPERAZIONE_SOSPESA',
  'NUMERO_DA_ANNULLARE', 'FIR_DIGITALE_DA_VERIFICARE');
CREATE TYPE "rentri_riallineamento_stato" AS ENUM (
  'DA_FARE', 'IN_CORSO', 'FATTA', 'IN_ERRORE', 'NON_DOVUTA', 'FATTA_ALTROVE');

-- 3. Storico globale dello stato dell'ente (solo inserimento).
CREATE TABLE "rentri_stato_ente_eventi" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "servizio" "rentri_servizio" NOT NULL,
  "stato_da" "rentri_stato_ente" NOT NULL,
  "stato_a" "rentri_stato_ente" NOT NULL,
  "fonte" "rentri_fonte_stato_ente" NOT NULL,
  "riepilogo" JSONB NOT NULL,
  "messaggio_ente" VARCHAR(500),
  "dichiarato_da" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "rentri_stato_ente_eventi_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rentri_stato_ente_eventi_transizione_check" CHECK ("stato_da" <> "stato_a"),
  CONSTRAINT "rentri_stato_ente_eventi_riepilogo_check" CHECK (jsonb_typeof("riepilogo") = 'object'),
  CONSTRAINT "rentri_stato_ente_eventi_dichiarato_check"
    CHECK (("fonte" = 'DICHIARAZIONE') = ("dichiarato_da" IS NOT NULL))
);
CREATE INDEX "rentri_stato_ente_eventi_servizio_idx" ON "rentri_stato_ente_eventi"("servizio", "created_at" DESC);

CREATE FUNCTION rentri_stato_ente_eventi_no_modifica() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION '%: solo inserimento, la riga non si modifica ne'' si cancella', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;

CREATE FUNCTION rentri_stato_ente_eventi_no_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION '%: non si svuota', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;

CREATE TRIGGER "rentri_stato_ente_eventi_no_update" BEFORE UPDATE ON "rentri_stato_ente_eventi"
  FOR EACH ROW EXECUTE FUNCTION rentri_stato_ente_eventi_no_modifica();
CREATE TRIGGER "rentri_stato_ente_eventi_no_delete" BEFORE DELETE ON "rentri_stato_ente_eventi"
  FOR EACH ROW EXECUTE FUNCTION rentri_stato_ente_eventi_no_modifica();
CREATE TRIGGER "rentri_stato_ente_eventi_no_truncate" BEFORE TRUNCATE ON "rentri_stato_ente_eventi"
  FOR EACH STATEMENT EXECUTE FUNCTION rentri_stato_ente_eventi_no_truncate();

-- 4. Periodi di continuita' (per azienda).
CREATE TABLE "rentri_continuita_periodi" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "aperto_il" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "aperto_da" UUID,
  "motivo_apertura" VARCHAR(500) NOT NULL,
  "stato_ente_all_apertura" JSONB NOT NULL,
  "chiuso_il" TIMESTAMPTZ(3),
  "chiuso_da" UUID,
  "motivo_chiusura" VARCHAR(500),
  "elenco_completo_il" TIMESTAMPTZ(3),
  CONSTRAINT "rentri_continuita_periodi_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rentri_continuita_periodi_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rentri_continuita_periodi_chiusura_check" CHECK ("chiuso_il" IS NULL OR "chiuso_il" >= "aperto_il"),
  CONSTRAINT "rentri_continuita_periodi_chiuso_dati_check"
    CHECK ("chiuso_il" IS NOT NULL OR ("chiuso_da" IS NULL AND "motivo_chiusura" IS NULL AND "elenco_completo_il" IS NULL))
);
CREATE UNIQUE INDEX "rentri_continuita_periodi_id_tenant_id_key" ON "rentri_continuita_periodi"("id", "tenant_id");
CREATE UNIQUE INDEX "rentri_continuita_periodi_aperto_key" ON "rentri_continuita_periodi"("tenant_id") WHERE "chiuso_il" IS NULL;
CREATE INDEX "rentri_continuita_periodi_lista_idx" ON "rentri_continuita_periodi"("tenant_id", "aperto_il");

CREATE FUNCTION rentri_continuita_periodi_controlli() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.chiuso_il IS NOT NULL OR NEW.chiuso_da IS NOT NULL OR NEW.motivo_chiusura IS NOT NULL
       OR NEW.elenco_completo_il IS NOT NULL THEN
      RAISE EXCEPTION 'rentri_continuita_periodi: un periodo nasce aperto (la chiusura si scrive dopo)'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.aperto_il IS DISTINCT FROM OLD.aperto_il
     OR NEW.aperto_da IS DISTINCT FROM OLD.aperto_da
     OR NEW.motivo_apertura IS DISTINCT FROM OLD.motivo_apertura
     OR NEW.stato_ente_all_apertura IS DISTINCT FROM OLD.stato_ente_all_apertura THEN
    RAISE EXCEPTION 'rentri_continuita_periodi: i dati di apertura sono immutabili (sono l''evidenza del periodo)'
      USING ERRCODE = '23514';
  END IF;
  -- Chiusura una volta sola.
  IF OLD.chiuso_il IS NOT NULL
     AND (NEW.chiuso_il IS DISTINCT FROM OLD.chiuso_il
          OR NEW.chiuso_da IS DISTINCT FROM OLD.chiuso_da
          OR NEW.motivo_chiusura IS DISTINCT FROM OLD.motivo_chiusura) THEN
    RAISE EXCEPTION 'rentri_continuita_periodi: la chiusura si scrive una volta sola'
      USING ERRCODE = '23514';
  END IF;
  -- L'elenco completo: una volta sola, e solo a periodo chiuso.
  IF OLD.elenco_completo_il IS NOT NULL AND NEW.elenco_completo_il IS DISTINCT FROM OLD.elenco_completo_il THEN
    RAISE EXCEPTION 'rentri_continuita_periodi: l''elenco completo si scrive una volta sola'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.elenco_completo_il IS NOT NULL AND NEW.chiuso_il IS NULL THEN
    RAISE EXCEPTION 'rentri_continuita_periodi: l''elenco completo si scrive solo a periodo chiuso'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "rentri_continuita_periodi_controlli_ins" BEFORE INSERT ON "rentri_continuita_periodi"
  FOR EACH ROW EXECUTE FUNCTION rentri_continuita_periodi_controlli();
CREATE TRIGGER "rentri_continuita_periodi_controlli_upd" BEFORE UPDATE ON "rentri_continuita_periodi"
  FOR EACH ROW EXECUTE FUNCTION rentri_continuita_periodi_controlli();

-- 5. `firs.continuita_periodo_id` (unica tabella esistente modificata).
ALTER TABLE "firs" ADD COLUMN "continuita_periodo_id" UUID;
ALTER TABLE "firs" ADD CONSTRAINT "firs_continuita_periodo_fkey"
  FOREIGN KEY ("continuita_periodo_id", "tenant_id") REFERENCES "rentri_continuita_periodi"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;
-- La colonna e' tutta NULL: la convalida e' immediata. Il lock esclusivo su firs preso da ADD COLUMN resta comunque fino al COMMIT (breve: nessuna riscrittura della tabella).
ALTER TABLE "firs" VALIDATE CONSTRAINT "firs_continuita_periodo_fkey";
CREATE INDEX "firs_tenant_continuita_idx" ON "firs"("tenant_id", "continuita_periodo_id");

-- NOTA per chi scrive la colonna: il valore va nei soli dati di UPDATE dell'emissione, mai nei dati di creazione di un upsert
-- (un `INSERT ... ON CONFLICT DO UPDATE` farebbe scattare il trigger BEFORE INSERT anche quando poi diventa un UPDATE).
CREATE FUNCTION firs_continuita_periodo() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'firs: un FIR non nasce con il periodo di continuita'' (si scrive all''emissione)'
      USING ERRCODE = '23514';
  END IF;
  -- UPDATE (il trigger parte solo se il valore cambia): una volta scritto e' immutabile; si scrive solo all'emissione.
  IF OLD.continuita_periodo_id IS NOT NULL THEN
    RAISE EXCEPTION 'firs: continuita_periodo_id e'' immutabile una volta scritto'
      USING ERRCODE = '23514';
  END IF;
  -- Bozze = STATI_FIR_IN_BOZZA (domain/fir/stati-fir.ts): DRAFT e AWAITING_PRODUCER.
  IF OLD.status::text NOT IN ('DRAFT', 'AWAITING_PRODUCER')
     OR NEW.status::text IN ('DRAFT', 'AWAITING_PRODUCER', 'CANCELLED') THEN
    RAISE EXCEPTION 'firs: continuita_periodo_id si scrive solo all''emissione (da una bozza a uno stato di emissione, nello stesso UPDATE)'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "firs_continuita_periodo_inserimento" BEFORE INSERT ON "firs"
  FOR EACH ROW WHEN (NEW.continuita_periodo_id IS NOT NULL) EXECUTE FUNCTION firs_continuita_periodo();
-- AFTER e non BEFORE, di proposito: un trigger BEFORE ROW fa leggere la riga con FOR UPDATE quando l'elenco SET dell'UPDATE
-- contiene una colonna chiave (Prisma riscrive tutti gli scalari, compresa `id`), e quel lock confligge con il FOR KEY SHARE
-- che l'inserimento di un movimento con fir_id prende sul FIR (spec «un salvataggio non aspetta il FOR KEY SHARE»). Un
-- trigger AFTER non prende lock sulla riga; il RAISE annulla comunque l'intero UPDATE.
CREATE TRIGGER "firs_continuita_periodo_aggiornamento" AFTER UPDATE OF "continuita_periodo_id" ON "firs"
  FOR EACH ROW WHEN (OLD.continuita_periodo_id IS DISTINCT FROM NEW.continuita_periodo_id)
  EXECUTE FUNCTION firs_continuita_periodo();

-- 6. Elenco di riallineamento (per azienda).
CREATE TABLE "rentri_riallineamenti" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "periodo_id" UUID NOT NULL,
  "tipo" "rentri_riallineamento_tipo" NOT NULL,
  "oggetto_tipo" VARCHAR(40) NOT NULL,
  "oggetto_id" UUID NOT NULL,
  "stato" "rentri_riallineamento_stato" NOT NULL DEFAULT 'DA_FARE',
  "scadenza" DATE,
  "tentativi" INTEGER NOT NULL DEFAULT 0,
  "bloccata_fino" TIMESTAMPTZ(3),
  "ultimo_errore_codice" VARCHAR(100),
  "ultimo_errore" VARCHAR(500),
  -- Motivo di una chiusura decisa da una persona (oggi: «non dovuta», ADMIN). Non e' un errore: non usa `ultimo_errore`.
  "motivo_chiusura" VARCHAR(500),
  "chiusa_da" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "rentri_riallineamenti_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rentri_riallineamenti_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rentri_riallineamenti_periodo_fkey" FOREIGN KEY ("periodo_id", "tenant_id")
    REFERENCES "rentri_continuita_periodi"("id", "tenant_id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "rentri_riallineamenti_tentativi_check" CHECK ("tentativi" >= 0)
);
CREATE UNIQUE INDEX "rentri_riallineamenti_id_tenant_id_key" ON "rentri_riallineamenti"("id", "tenant_id");
CREATE UNIQUE INDEX "rentri_riallineamenti_periodo_oggetto_key"
  ON "rentri_riallineamenti"("tenant_id", "tipo", "oggetto_id", "periodo_id");
CREATE UNIQUE INDEX "rentri_riallineamenti_oggetto_aperto_key"
  ON "rentri_riallineamenti"("tenant_id", "tipo", "oggetto_id")
  WHERE "stato" NOT IN ('FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE');
CREATE INDEX "rentri_riallineamenti_periodo_idx" ON "rentri_riallineamenti"("tenant_id", "periodo_id", "stato");
CREATE INDEX "rentri_riallineamenti_job_idx" ON "rentri_riallineamenti"("tenant_id", "stato", "scadenza");

CREATE FUNCTION rentri_riallineamenti_transizione() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.stato::text <> 'DA_FARE' OR NEW.tentativi <> 0 THEN
      RAISE EXCEPTION 'rentri_riallineamenti: una voce nasce DA_FARE e senza tentativi'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.periodo_id IS DISTINCT FROM OLD.periodo_id
     OR NEW.tipo IS DISTINCT FROM OLD.tipo
     OR NEW.oggetto_tipo IS DISTINCT FROM OLD.oggetto_tipo
     OR NEW.oggetto_id IS DISTINCT FROM OLD.oggetto_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'rentri_riallineamenti: identita'' della voce immutabile (periodo, tipo, oggetto)'
      USING ERRCODE = '23514';
  END IF;

  -- Le terminali non si riaprono e non cambiano piu'.
  IF OLD.stato::text IN ('FATTA', 'NON_DOVUTA', 'FATTA_ALTROVE') THEN
    IF NEW.stato IS DISTINCT FROM OLD.stato THEN
      RAISE EXCEPTION 'rentri_riallineamenti: transizione di stato non ammessa (% -> %)', OLD.stato, NEW.stato
        USING ERRCODE = '23514';
    END IF;
    IF NEW.scadenza IS DISTINCT FROM OLD.scadenza
       OR NEW.tentativi IS DISTINCT FROM OLD.tentativi
       OR NEW.bloccata_fino IS DISTINCT FROM OLD.bloccata_fino
       OR NEW.ultimo_errore_codice IS DISTINCT FROM OLD.ultimo_errore_codice
       OR NEW.ultimo_errore IS DISTINCT FROM OLD.ultimo_errore
       OR NEW.motivo_chiusura IS DISTINCT FROM OLD.motivo_chiusura
       OR NEW.chiusa_da IS DISTINCT FROM OLD.chiusa_da THEN
      RAISE EXCEPTION 'rentri_riallineamenti: una voce in stato terminale (%) non cambia piu''', OLD.stato
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.stato IS DISTINCT FROM OLD.stato
     AND NOT ((OLD.stato::text, NEW.stato::text) IN (
       ('DA_FARE', 'IN_CORSO'),
       ('DA_FARE', 'FATTA'),
       ('DA_FARE', 'NON_DOVUTA'),
       ('DA_FARE', 'FATTA_ALTROVE'),
       ('IN_CORSO', 'DA_FARE'),
       ('IN_CORSO', 'FATTA'),
       ('IN_CORSO', 'IN_ERRORE'),
       ('IN_CORSO', 'NON_DOVUTA'),
       ('IN_CORSO', 'FATTA_ALTROVE'),
       ('IN_ERRORE', 'DA_FARE'),
       ('IN_ERRORE', 'IN_CORSO'),
       ('IN_ERRORE', 'FATTA'),
       ('IN_ERRORE', 'NON_DOVUTA'),
       ('IN_ERRORE', 'FATTA_ALTROVE')
     )) THEN
    RAISE EXCEPTION 'rentri_riallineamenti: transizione di stato non ammessa (% -> %)', OLD.stato, NEW.stato
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "rentri_riallineamenti_transizione_ins" BEFORE INSERT ON "rentri_riallineamenti"
  FOR EACH ROW EXECUTE FUNCTION rentri_riallineamenti_transizione();
CREATE TRIGGER "rentri_riallineamenti_transizione_upd" BEFORE UPDATE ON "rentri_riallineamenti"
  FOR EACH ROW EXECUTE FUNCTION rentri_riallineamenti_transizione();

-- 7. Privilegi, se i ruoli esistono gia' (`ruoli-db.sql` rifa' lo stesso a ogni esecuzione).
DO $priv$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON rentri_continuita_periodi FROM %I', v_ruolo);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON rentri_riallineamenti FROM %I', v_ruolo);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON rentri_stato_ente_eventi FROM %I', v_ruolo);
    END IF;
  END LOOP;
  -- Lo storico lo scrive solo il ruolo di sistema: l'applicativo lo legge soltanto.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_app') THEN
    REVOKE INSERT ON rentri_stato_ente_eventi FROM wasteflow_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wasteflow_lettura') THEN
    GRANT SELECT ON rentri_stato_ente_eventi TO wasteflow_lettura;
  END IF;
END
$priv$;

-- 7b. Un FIR consuma un solo numero vidimato (K2, M3). Controllo dei duplicati PRIMA dell'indice, con un messaggio chiaro.
DO $dup$
DECLARE
  v_dup text;
BEGIN
  SELECT string_agg(format('fir %s (tenant %s): %s numeri USATO', fir_id, tenant_id, n), '; ')
    INTO v_dup
    FROM (SELECT tenant_id, fir_id, count(*) AS n FROM "rentri_numeri_vidimati"
          WHERE "stato" = 'USATO' GROUP BY tenant_id, fir_id HAVING count(*) > 1 LIMIT 20) d;
  IF v_dup IS NOT NULL THEN
    RAISE EXCEPTION 'rentri_numeri_vidimati: esistono FIR con piu'' di un numero USATO, risolverli a mano prima di applicare la migration: %', v_dup;
  END IF;
END
$dup$;
CREATE UNIQUE INDEX "rentri_numeri_vidimati_fir_usato_key"
  ON "rentri_numeri_vidimati"("tenant_id", "fir_id") WHERE "stato" = 'USATO';

-- 8. RLS, in fondo (stessa forma della Fase 1). `rentri_stato_ente_eventi` e' globale: nessuna RLS.
ALTER TABLE "rentri_continuita_periodi" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rentri_continuita_periodi" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "rentri_continuita_periodi"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "rentri_continuita_periodi" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "rentri_riallineamenti" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rentri_riallineamenti" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "rentri_riallineamenti"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "rentri_riallineamenti" FOR SELECT TO wasteflow_lettura USING (true);
