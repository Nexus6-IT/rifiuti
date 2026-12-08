-- Conservazione a norma (piano H, pezzo C1): modello dati.
--
-- Cosa fa, in quest'ordine (un solo script, transazionale):
--   1. crea gli enum `tipo_documento_conservazione` e `stato_pacchetto_conservazione`;
--   2. crea `configurazioni_conservazione`: una riga per azienda (UNIQUE su `tenant_id`) con il conservatore
--      scelto, le credenziali CIFRATE (mai in chiaro), l'archivio, le classi documentali, i tipi attivi,
--      il responsabile, l'onboarding. CHECK: `versamento_attivo` richiede `verificata_il`; `tipi_attivi`
--      sottoinsieme di REGISTRO/FIR/FATTURA; conservatore e ambiente in elenco chiuso;
--   3. crea `pacchetti_conservazione` (PdV): un pacchetto per tentativo di versamento di una chiave naturale.
--      Unici: (azienda, ambiente, chiave, versione) e, PARZIALE, un solo pacchetto «vivo» per chiave E ambiente (`stato` non in
--      RIFIUTATO/ERRORE_VERSAMENTO/ANNULLATO: un CONSERVATO resta vivo, la stessa chiave non si riversa). CHECK di
--      coerenza fra stato, id del versamento, rapporto ed errore, versione 1 <=> nessun predecessore. L'impronta
--      sha256 dei byte (indice, rapporto) NON e' un CHECK (si ricalcolerebbe a ogni UPDATE): la verificano i trigger
--      una volta sola, all'inserimento dell'indice e alla prima scrittura del rapporto;
--      ANNULLATO (D5): unica uscita da DA_VERSARE oltre alla prenotazione, terminale, con `motivo_annullamento`
--      obbligatorio (CHECK su elenco chiuso) solo in quello stato; non occupa la chiave naturale. B1 (C8): si raggiunge
--      anche da ERRORE_VERSAMENTO (solo SORGENTE_ALTERATA) e da RIFIUTATO (SORGENTE_ALTERATA, SORGENTE_SUPERATA o
--      TIPO_DISATTIVATO; gli ultimi due li scrive la riconciliazione), e SORGENTE_ALTERATA solo da quegli due stati: l'ADMIN scioglie una chiave bloccata da una sorgente manomessa (il service verifica le impronte) e
--      la preparazione ricostruisce da dati correnti.
--      SORGENTE_SUPERATA: un FIR DA_VERSARE sostituito da uno piu' recente dello stesso formulario (riconciliazione);
--   4. crea `documenti_pacchetto_conservazione` ed `eventi_pacchetto_conservazione`: SOLO INSERIMENTO (gli eventi hanno
--      `creato_il` con precisione al microsecondo e `ordine`, un identity BIGINT unico che fissa l'ordine della cronologia);
--   5. trigger (fuori da Prisma, `migrate diff` non li confronta):
--      - pacchetti, INSERT: un pacchetto nasce DA_VERSARE e senza esiti (id del versamento, rapporto, errori, tentativi,
--        prenotazioni vuoti) e con l'impronta dell'indice giusta;
--      - pacchetti, UPDATE: le transizioni di stato ammesse sono quelle del piano §4.4 (la stessa tabella di
--        `transizioneAmmessa` nel dominio); gli stati terminali non cambiano (salvo ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO, B1); chiave, versione, tipo, indice e
--        impronta, conservatore/ambiente/archivio e periodo non si modificano mai; `id_versamento` e le
--        colonne `rapporto*` si scrivono una volta sola e solo in VERSATO o CONSERVATO; la prenotazione
--        (DA_VERSARE -> IN_VERSAMENTO) richiede tanti documenti quanti ne dichiara `numero_documenti`; DELETE diretto e TRUNCATE vietati (la cascata
--        dell'azienda passa);
--      - un pacchetto che «sostituisce» un altro: stessa azienda (FK composta), stessa chiave e tipo,
--        stesso ambiente, predecessore RIFIUTATO, ERRORE_VERSAMENTO o ANNULLATO, versione = predecessore + 1;
--      - documenti: si aggiungono solo a un pacchetto DA_VERSARE (la composizione del pacchetto non cambia
--        dopo la prenotazione); nessun UPDATE, nessun DELETE diretto, nessun TRUNCATE, anche per il proprietario;
--      - eventi: nessun UPDATE, nessun DELETE diretto, nessun TRUNCATE, anche per il proprietario;
--   6. REVOKE ai ruoli applicativi, se esistono gia': UPDATE/DELETE/TRUNCATE su documenti ed eventi,
--      DELETE/TRUNCATE sui pacchetti (`ruoli-db.sql` rifa' lo stesso a ogni esecuzione);
--   7. RLS ENABLE + FORCE e le policy `isolamento_azienda` e `sola_lettura` in FONDO.
--
-- Additiva: quattro tabelle nuove e vuote, due enum nuovi, nessuna tabella esistente modificata, nessun
-- backfill. I GRANT dei ruoli vengono dai default privileges di `ops/db-ruoli.sh`; `prisma/sql/ruoli-db.sql`
-- mette documenti ed eventi in `v_solo_inserimento` e i pacchetti in `v_senza_cancellazione`.
--
-- Rollback (a mano, solo se nessun pacchetto e' stato versato o se il cliente ha gia' il pacchetto presso il
-- conservatore (la colonna `ambiente` e i due unici per ambiente nascono con la tabella e se ne vanno con lei): sono la prova di cio' che e' stato consegnato; controllare prima
-- `SELECT count(*) FROM pacchetti_conservazione WHERE stato <> 'DA_VERSARE'`):
--   DROP TABLE eventi_pacchetto_conservazione, documenti_pacchetto_conservazione,  -- (con loro se ne va la sequenza identity di `ordine`)
--     pacchetti_conservazione, configurazioni_conservazione;
--   DROP FUNCTION pacchetti_conservazione_inserimento(), pacchetti_conservazione_transizione(), pacchetti_conservazione_sostituzione(),
--     pacchetti_conservazione_no_delete(), documenti_pacchetto_conservazione_pacchetto_aperto(),
--     conservazione_solo_inserimento_no_modifica(), conservazione_solo_inserimento_no_delete(),
--     conservazione_no_truncate();
--   DROP TYPE stato_pacchetto_conservazione, tipo_documento_conservazione;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261208100000_conservazione_pacchetti';
--   (B1/C8: i pacchetti ANNULLATO con motivo SORGENTE_ALTERATA o SORGENTE_SUPERATA e i loro eventi sono prova di una
--   manomissione o di una sostituzione: se ce ne sono, esportarli prima del DROP; i nuovi motivi non esistono in
--   nessuna tabella oltre a questa, quindi il DROP li porta via con il resto, senza altri passi.)
--
-- Da migration fallita (P3009): lo script e' transazionale; se `to_regclass('public.pacchetti_conservazione')`
-- e' NULL: `npx prisma migrate resolve --rolled-back 20261208100000_conservazione_pacchetti`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

-- 1. Enum.
CREATE TYPE "tipo_documento_conservazione" AS ENUM ('REGISTRO', 'FIR', 'FATTURA');
CREATE TYPE "stato_pacchetto_conservazione" AS ENUM (
  'DA_VERSARE', 'IN_VERSAMENTO', 'INCERTO', 'VERSATO', 'CONSERVATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO'
);

-- 2. Configurazione (una per azienda).
CREATE TABLE "configurazioni_conservazione" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "conservatore" VARCHAR(20) NOT NULL,
  "ambiente" VARCHAR(20) NOT NULL,
  "credenziali_cifrate" TEXT NOT NULL,
  "id_archivio" VARCHAR(200) NOT NULL,
  "classi_documentali" JSONB NOT NULL DEFAULT '{}',
  "tipi_attivi" TEXT[] NOT NULL DEFAULT '{}',
  "responsabile_nome" VARCHAR(200),
  "responsabile_ruolo" VARCHAR(200),
  "onboarding" JSONB NOT NULL DEFAULT '{}',
  "versamento_attivo" BOOLEAN NOT NULL DEFAULT false,
  "data_inizio" DATE,
  "verificata_il" TIMESTAMPTZ(3),
  "ultimo_esito_verifica" VARCHAR(500),
  "versione" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "configurazioni_conservazione_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "configurazioni_conservazione_conservatore_check" CHECK ("conservatore" IN ('fake', 'aruba')),
  CONSTRAINT "configurazioni_conservazione_ambiente_check" CHECK ("ambiente" IN ('TEST', 'PRODUZIONE')),
  CONSTRAINT "configurazioni_conservazione_credenziali_check" CHECK (char_length("credenziali_cifrate") >= 1),
  CONSTRAINT "configurazioni_conservazione_archivio_check" CHECK (char_length("id_archivio") >= 1),
  CONSTRAINT "configurazioni_conservazione_classi_check" CHECK (jsonb_typeof("classi_documentali") = 'object'),
  CONSTRAINT "configurazioni_conservazione_onboarding_check" CHECK (jsonb_typeof("onboarding") = 'object'),
  CONSTRAINT "configurazioni_conservazione_tipi_attivi_check"
    CHECK ("tipi_attivi" <@ ARRAY['REGISTRO', 'FIR', 'FATTURA']::text[]),
  CONSTRAINT "configurazioni_conservazione_versamento_verificato_check"
    CHECK (NOT "versamento_attivo" OR "verificata_il" IS NOT NULL),
  CONSTRAINT "configurazioni_conservazione_versione_check" CHECK ("versione" >= 1)
);

CREATE UNIQUE INDEX "configurazioni_conservazione_tenant_id_key" ON "configurazioni_conservazione"("tenant_id");
CREATE UNIQUE INDEX "configurazioni_conservazione_id_tenant_id_key"
  ON "configurazioni_conservazione"("id", "tenant_id");

ALTER TABLE "configurazioni_conservazione"
  ADD CONSTRAINT "configurazioni_conservazione_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Pacchetti di versamento.
CREATE TABLE "pacchetti_conservazione" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "tipo_documento" "tipo_documento_conservazione" NOT NULL,
  "chiave_naturale" VARCHAR(200) NOT NULL,
  "versione" INTEGER NOT NULL DEFAULT 1,
  "sostituisce_id" UUID,
  "conservatore" VARCHAR(20) NOT NULL,
  "ambiente" VARCHAR(20) NOT NULL,
  "id_archivio" VARCHAR(200) NOT NULL,
  "periodo_da" DATE NOT NULL,
  "periodo_a" DATE NOT NULL,
  "scadenza_versamento" DATE,
  "indice" BYTEA NOT NULL,
  "indice_sha256" CHAR(64) NOT NULL,
  "numero_documenti" INTEGER NOT NULL,
  "dimensione_byte" BIGINT NOT NULL,
  "stato" "stato_pacchetto_conservazione" NOT NULL DEFAULT 'DA_VERSARE',
  "id_versamento" VARCHAR(200),
  "tentativi" INTEGER NOT NULL DEFAULT 0,
  "prossimo_tentativo_il" TIMESTAMPTZ(3),
  "prenotato_il" TIMESTAMPTZ(3),
  "ultimo_errore_codice" VARCHAR(100),
  "ultimo_errore_messaggio" VARCHAR(500),
  "rapporto" BYTEA,
  "rapporto_sha256" CHAR(64),
  "rapporto_tipo_mime" VARCHAR(100),
  "rapporto_firmato" BOOLEAN,
  "preso_in_carico_il" TIMESTAMPTZ(3),
  "rapporto_ricevuto_il" TIMESTAMPTZ(3),
  "rapporto_corrisponde" BOOLEAN,
  "motivo_annullamento" VARCHAR(40),
  "creato_da" UUID,
  "versione_riga" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "pacchetti_conservazione_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pacchetti_conservazione_conservatore_check" CHECK ("conservatore" IN ('fake', 'aruba')),
  CONSTRAINT "pacchetti_conservazione_ambiente_check" CHECK ("ambiente" IN ('TEST', 'PRODUZIONE')),
  CONSTRAINT "pacchetti_conservazione_chiave_check"
    CHECK (char_length("chiave_naturale") > char_length("tipo_documento"::text) + 1
      AND left("chiave_naturale", char_length("tipo_documento"::text) + 1) = "tipo_documento"::text || ':'),
  CONSTRAINT "pacchetti_conservazione_versione_check" CHECK ("versione" >= 1),
  -- La versione 1 non ha predecessore e ogni versione > 1 ne ha uno: solo «Riprova» (C7) crea versioni successive,
  -- il job di preparazione crea sempre la v1 (un RIFIUTATO non si riversa da solo).
  CONSTRAINT "pacchetti_conservazione_sostituisce_check"
    CHECK (("versione" = 1) = ("sostituisce_id" IS NULL)),
  CONSTRAINT "pacchetti_conservazione_periodo_check" CHECK ("periodo_da" <= "periodo_a"),
  CONSTRAINT "pacchetti_conservazione_indice_check"
    CHECK ("indice_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "pacchetti_conservazione_numeri_check"
    CHECK ("numero_documenti" >= 1 AND "dimensione_byte" >= 0 AND "tentativi" >= 0),
  CONSTRAINT "pacchetti_conservazione_versato_check"
    CHECK ("stato" NOT IN ('VERSATO', 'CONSERVATO') OR "id_versamento" IS NOT NULL),
  CONSTRAINT "pacchetti_conservazione_conservato_check"
    CHECK ("stato" <> 'CONSERVATO' OR ("rapporto" IS NOT NULL AND "rapporto_sha256" IS NOT NULL)),
  CONSTRAINT "pacchetti_conservazione_errore_check"
    CHECK ("stato" NOT IN ('ERRORE_VERSAMENTO', 'RIFIUTATO') OR "ultimo_errore_codice" IS NOT NULL),
  -- ANNULLATO (terminale; da DA_VERSARE, o da ERRORE_VERSAMENTO/RIFIUTATO col solo motivo SORGENTE_ALTERATA): il motivo e' obbligatorio con quello stato e vuoto con ogni altro.
  CONSTRAINT "pacchetti_conservazione_motivo_check"
    CHECK (("stato" = 'ANNULLATO') = ("motivo_annullamento" IS NOT NULL)
      AND ("motivo_annullamento" IS NULL OR "motivo_annullamento" IN
        ('CAMBIO_AMBIENTE', 'CAMBIO_CONSERVATORE', 'CAMBIO_ARCHIVIO', 'TIPO_DISATTIVATO', 'CAMBIO_CLASSE', 'MANUALE',
         'SORGENTE_ALTERATA', 'SORGENTE_SUPERATA'))),
  CONSTRAINT "pacchetti_conservazione_rapporto_check"
    CHECK (("rapporto" IS NULL) = ("rapporto_sha256" IS NULL)
      AND ("rapporto_sha256" IS NULL OR "rapporto_sha256" ~ '^[0-9a-f]{64}$'))
);

CREATE UNIQUE INDEX "pacchetti_conservazione_id_tenant_id_key" ON "pacchetti_conservazione"("id", "tenant_id");
CREATE UNIQUE INDEX "pacchetti_conservazione_chiave_versione_key"
  ON "pacchetti_conservazione"("tenant_id", "ambiente", "chiave_naturale", "versione");
-- L'AMBIENTE (TEST/PRODUZIONE) e' parte dell'identita' del pacchetto: la chiave naturale vale dentro un ambiente. Un
-- pacchetto CONSERVATO, VERSATO o in corso in TEST non deve impedire di versare lo stesso documento in PRODUZIONE
-- (e viceversa): ogni ambiente ha la sua catena di versioni e il suo pacchetto vivo.
-- Unico PARZIALE: un solo pacchetto «vivo» per chiave e ambiente (Prisma non conosce il WHERE: nello schema.prisma non compare).
-- Un CONSERVATO resta vivo: la stessa chiave non si riversa. RIFIUTATO ed ERRORE_VERSAMENTO escono: «Riprova».
-- ANNULLATO esce anch'esso: un nuovo pacchetto della stessa chiave e' la versione SUCCESSIVA (pred + 1) che
-- «sostituisce» l'annullato; la v1 non si rifa' perche' resta l'unico completo (chiave, versione) e, per il CHECK
-- `sostituisce_check`, ogni versione > 1 ha un predecessore. Cosi' la catena di una chiave e' sempre lineare.
CREATE UNIQUE INDEX "pacchetti_conservazione_chiave_viva_key"
  ON "pacchetti_conservazione"("tenant_id", "ambiente", "chiave_naturale")
  WHERE "stato" NOT IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO');
CREATE INDEX "pacchetti_conservazione_job_idx"
  ON "pacchetti_conservazione"("tenant_id", "stato", "prossimo_tentativo_il");
CREATE INDEX "pacchetti_conservazione_lista_idx"
  ON "pacchetti_conservazione"("tenant_id", "tipo_documento", "periodo_da");

ALTER TABLE "pacchetti_conservazione"
  ADD CONSTRAINT "pacchetti_conservazione_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pacchetti_conservazione"
  ADD CONSTRAINT "pacchetti_conservazione_sostituisce_fkey"
  FOREIGN KEY ("sostituisce_id", "tenant_id") REFERENCES "pacchetti_conservazione"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;
-- Un solo pacchetto puo' essere sostituito da una versione successiva: la catena non si biforca.
CREATE UNIQUE INDEX "pacchetti_conservazione_sostituisce_key"
  ON "pacchetti_conservazione"("tenant_id", "sostituisce_id") WHERE "sostituisce_id" IS NOT NULL;

-- 4. Documenti del pacchetto (solo inserimento): i byte stanno nelle sorgenti immutabili, qui solo l'impronta.
CREATE TABLE "documenti_pacchetto_conservazione" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "pacchetto_id" UUID NOT NULL,
  "ordine" INTEGER NOT NULL,
  "nome_file" VARCHAR(255) NOT NULL,
  "tipo_mime" VARCHAR(100) NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "dimensione" BIGINT NOT NULL,
  "metadati" JSONB NOT NULL DEFAULT '{}',
  "sorgente_tabella" VARCHAR(50) NOT NULL,
  "sorgente_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "documenti_pacchetto_conservazione_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "documenti_pacchetto_conservazione_ordine_check" CHECK ("ordine" >= 1),
  CONSTRAINT "documenti_pacchetto_conservazione_nome_check"
    CHECK (char_length("nome_file") >= 1 AND "nome_file" !~ '[/\\]'
      AND "nome_file" NOT IN ('.', '..') AND "nome_file" !~ '[[:cntrl:]]'),
  CONSTRAINT "documenti_pacchetto_conservazione_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "documenti_pacchetto_conservazione_dimensione_check" CHECK ("dimensione" > 0),
  CONSTRAINT "documenti_pacchetto_conservazione_metadati_check" CHECK (jsonb_typeof("metadati") = 'object'),
  CONSTRAINT "documenti_pacchetto_conservazione_sorgente_check" CHECK ("sorgente_tabella" IN
    ('esportazioni_registro_rentri', 'fir_xfir_rentri', 'documenti_fattura', 'notifiche_sdi'))
);

CREATE UNIQUE INDEX "documenti_pacchetto_conservazione_ordine_key"
  ON "documenti_pacchetto_conservazione"("tenant_id", "pacchetto_id", "ordine");
CREATE UNIQUE INDEX "documenti_pacchetto_conservazione_nome_key"
  ON "documenti_pacchetto_conservazione"("tenant_id", "pacchetto_id", "nome_file");
CREATE INDEX "documenti_pacchetto_conservazione_pacchetto_idx"
  ON "documenti_pacchetto_conservazione"("pacchetto_id", "tenant_id");

ALTER TABLE "documenti_pacchetto_conservazione"
  ADD CONSTRAINT "documenti_pacchetto_conservazione_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "documenti_pacchetto_conservazione"
  ADD CONSTRAINT "documenti_pacchetto_conservazione_pacchetto_fkey"
  FOREIGN KEY ("pacchetto_id", "tenant_id") REFERENCES "pacchetti_conservazione"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 4b. Eventi del pacchetto (solo inserimento): cronologia e audit.
CREATE TABLE "eventi_pacchetto_conservazione" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "pacchetto_id" UUID NOT NULL,
  "tipo" VARCHAR(40) NOT NULL,
  "stato_da" "stato_pacchetto_conservazione",
  "stato_a" "stato_pacchetto_conservazione",
  "codice" VARCHAR(100),
  "messaggio" VARCHAR(500),
  "utente_id" UUID,
  "creato_il" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Ordine di inserimento, monotono e non modificabile (trigger solo inserimento): la cronologia di un pacchetto si legge
  -- ordinando per `ordine` e basta, MAI per `creato_il` (nemmeno come primo criterio): piu' eventi della stessa
  -- transazione condividono lo stesso istante e una transazione iniziata prima puo' scrivere dopo. `creato_il` resta il tempo vero dell'evento, senza ritocchi.
  "ordine" BIGINT GENERATED ALWAYS AS IDENTITY,
  CONSTRAINT "eventi_pacchetto_conservazione_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "eventi_pacchetto_conservazione_ordine_key" UNIQUE ("ordine"),
  CONSTRAINT "eventi_pacchetto_conservazione_tipo_check" CHECK ("tipo" IN (
    'CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
    'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
    'RIPROVATO', 'NOTIFICATO', 'ANNULLATO'))
);

CREATE INDEX "eventi_pacchetto_conservazione_cronologia_idx"
  ON "eventi_pacchetto_conservazione"("tenant_id", "pacchetto_id", "creato_il", "ordine");

ALTER TABLE "eventi_pacchetto_conservazione"
  ADD CONSTRAINT "eventi_pacchetto_conservazione_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "eventi_pacchetto_conservazione"
  ADD CONSTRAINT "eventi_pacchetto_conservazione_pacchetto_fkey"
  FOREIGN KEY ("pacchetto_id", "tenant_id") REFERENCES "pacchetti_conservazione"("id", "tenant_id")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

-- 5. Trigger. Fuori da Prisma.

-- 5.0 Pacchetti, INSERT: si entra solo da DA_VERSARE e senza esiti (il diagramma §4.4 parte da `[*] --> DA_VERSARE`).
-- Senza questo, il ruolo applicativo (ha INSERT) potrebbe creare un pacchetto gia' CONSERVATO o RIFIUTATO.
CREATE FUNCTION pacchetti_conservazione_inserimento() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NEW.stato <> 'DA_VERSARE'
     OR NEW.id_versamento IS NOT NULL
     OR NEW.rapporto IS NOT NULL OR NEW.rapporto_sha256 IS NOT NULL OR NEW.rapporto_tipo_mime IS NOT NULL
     OR NEW.rapporto_firmato IS NOT NULL OR NEW.rapporto_ricevuto_il IS NOT NULL
     OR NEW.rapporto_corrisponde IS NOT NULL OR NEW.preso_in_carico_il IS NOT NULL
     OR NEW.ultimo_errore_codice IS NOT NULL OR NEW.ultimo_errore_messaggio IS NOT NULL
     OR NEW.motivo_annullamento IS NOT NULL
     OR NEW.tentativi <> 0 OR NEW.prenotato_il IS NOT NULL OR NEW.prossimo_tentativo_il IS NOT NULL THEN
    RAISE EXCEPTION 'pacchetti_conservazione: un pacchetto nasce DA_VERSARE e senza esiti (stato, versamento, rapporto, errori e tentativi si scrivono solo con le transizioni)'
      USING ERRCODE = '23514';
  END IF;
  -- L'impronta dell'indice si verifica una sola volta, qui (l'indice non cambia piu': trigger di transizione).
  IF NEW.indice_sha256 IS DISTINCT FROM encode(sha256(NEW.indice), 'hex') THEN
    RAISE EXCEPTION 'pacchetti_conservazione: l''impronta dell''indice non corrisponde ai suoi byte'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "pacchetti_conservazione_inserimento"
  BEFORE INSERT ON "pacchetti_conservazione"
  FOR EACH ROW EXECUTE FUNCTION pacchetti_conservazione_inserimento();

-- 5a. Pacchetti: transizioni di stato e immutabilita'. La tabella delle coppie ammesse e' quella del piano
-- §4.4 e di `transizioneAmmessa` nel dominio (stesso elenco, copiato nello spec Postgres).
-- Gli stati terminali (CONSERVATO, RIFIUTATO, ERRORE_VERSAMENTO, ANNULLATO) non hanno uscite: un nuovo tentativo e' un
-- pacchetto nuovo (versione + 1). Eccezioni (B1, C8): ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO con motivo SORGENTE_ALTERATA.
CREATE FUNCTION pacchetti_conservazione_transizione() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.tipo_documento IS DISTINCT FROM OLD.tipo_documento
     OR NEW.chiave_naturale IS DISTINCT FROM OLD.chiave_naturale
     OR NEW.versione IS DISTINCT FROM OLD.versione
     OR NEW.sostituisce_id IS DISTINCT FROM OLD.sostituisce_id
     OR NEW.conservatore IS DISTINCT FROM OLD.conservatore
     OR NEW.ambiente IS DISTINCT FROM OLD.ambiente
     OR NEW.id_archivio IS DISTINCT FROM OLD.id_archivio
     OR NEW.periodo_da IS DISTINCT FROM OLD.periodo_da
     OR NEW.periodo_a IS DISTINCT FROM OLD.periodo_a
     OR NEW.indice IS DISTINCT FROM OLD.indice
     OR NEW.indice_sha256 IS DISTINCT FROM OLD.indice_sha256
     OR NEW.numero_documenti IS DISTINCT FROM OLD.numero_documenti
     OR NEW.dimensione_byte IS DISTINCT FROM OLD.dimensione_byte
     OR NEW.creato_da IS DISTINCT FROM OLD.creato_da
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'pacchetti_conservazione: dato immutabile (chiave, versione, tipo, indice, impronta, archivio e periodo non si modificano)'
      USING ERRCODE = '23514';
  END IF;

  -- Scrittura unica: una volta valorizzati, id del versamento e rapporto non cambiano piu'.
  IF (OLD.id_versamento IS NOT NULL AND NEW.id_versamento IS DISTINCT FROM OLD.id_versamento)
     OR (OLD.rapporto IS NOT NULL AND NEW.rapporto IS DISTINCT FROM OLD.rapporto)
     OR (OLD.rapporto_sha256 IS NOT NULL AND NEW.rapporto_sha256 IS DISTINCT FROM OLD.rapporto_sha256)
     OR (OLD.rapporto_tipo_mime IS NOT NULL AND NEW.rapporto_tipo_mime IS DISTINCT FROM OLD.rapporto_tipo_mime)
     OR (OLD.rapporto_firmato IS NOT NULL AND NEW.rapporto_firmato IS DISTINCT FROM OLD.rapporto_firmato)
     OR (OLD.rapporto_ricevuto_il IS NOT NULL AND NEW.rapporto_ricevuto_il IS DISTINCT FROM OLD.rapporto_ricevuto_il)
     OR (OLD.rapporto_corrisponde IS NOT NULL AND NEW.rapporto_corrisponde IS DISTINCT FROM OLD.rapporto_corrisponde) THEN
    RAISE EXCEPTION 'pacchetti_conservazione: id del versamento e rapporto si scrivono una volta sola'
      USING ERRCODE = '23514';
  END IF;

  -- Il rapporto esiste solo in VERSATO (arrivato) o CONSERVATO: mai su un pacchetto rifiutato, in errore o in corso.
  IF NEW.stato NOT IN ('VERSATO', 'CONSERVATO')
     AND (NEW.rapporto IS DISTINCT FROM OLD.rapporto
          OR NEW.rapporto_sha256 IS DISTINCT FROM OLD.rapporto_sha256
          OR NEW.rapporto_tipo_mime IS DISTINCT FROM OLD.rapporto_tipo_mime
          OR NEW.rapporto_firmato IS DISTINCT FROM OLD.rapporto_firmato
          OR NEW.rapporto_ricevuto_il IS DISTINCT FROM OLD.rapporto_ricevuto_il
          OR NEW.rapporto_corrisponde IS DISTINCT FROM OLD.rapporto_corrisponde) THEN
    RAISE EXCEPTION 'pacchetti_conservazione: il rapporto si scrive solo in VERSATO o CONSERVATO'
      USING ERRCODE = '23514';
  END IF;
  -- L'impronta del rapporto si verifica alla sua prima scrittura (poi non cambia): niente sha256 a ogni UPDATE.
  IF OLD.rapporto IS NULL AND NEW.rapporto IS NOT NULL AND NEW.rapporto_sha256 IS NOT NULL
     AND NEW.rapporto_sha256 <> encode(sha256(NEW.rapporto), 'hex') THEN
    RAISE EXCEPTION 'pacchetti_conservazione: l''impronta del rapporto non corrisponde ai suoi byte'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.stato IS DISTINCT FROM OLD.stato THEN
    -- Prenotazione: il pacchetto ha tutti i documenti che dichiara (nessun pacchetto vuoto o incompleto).
    IF OLD.stato = 'DA_VERSARE' AND NEW.stato = 'IN_VERSAMENTO'
       AND (SELECT count(*) FROM public.documenti_pacchetto_conservazione d
            WHERE d.pacchetto_id = OLD.id AND d.tenant_id = OLD.tenant_id) <> OLD.numero_documenti THEN
      RAISE EXCEPTION 'pacchetti_conservazione: i documenti del pacchetto non sono quanti ne dichiara numero_documenti'
        USING ERRCODE = '23514';
    END IF;
    IF NOT ((OLD.stato::text, NEW.stato::text) IN (
      ('DA_VERSARE', 'IN_VERSAMENTO'),
      ('IN_VERSAMENTO', 'VERSATO'),
      ('IN_VERSAMENTO', 'DA_VERSARE'),
      ('IN_VERSAMENTO', 'ERRORE_VERSAMENTO'),
      ('IN_VERSAMENTO', 'RIFIUTATO'),
      ('IN_VERSAMENTO', 'INCERTO'),
      ('INCERTO', 'VERSATO'),
      ('INCERTO', 'DA_VERSARE'),
      ('VERSATO', 'CONSERVATO'),
      ('VERSATO', 'RIFIUTATO'),
      ('DA_VERSARE', 'ANNULLATO'),
      ('ERRORE_VERSAMENTO', 'ANNULLATO'),
      ('RIFIUTATO', 'ANNULLATO')
    )) THEN
      RAISE EXCEPTION 'pacchetti_conservazione: transizione di stato non ammessa (% -> %)', OLD.stato, NEW.stato
        USING ERRCODE = '23514';
    END IF;
    -- B1: l'uscita da ERRORE_VERSAMENTO e da RIFIUTATO e' ammessa solo con il motivo SORGENTE_ALTERATA (qualunque sia
    -- l'ultimo errore), e quel motivo non vale altrove. Che la sorgente sia davvero alterata lo verifica il service
    -- (impronte dei documenti contro le sorgenti): il trigger non puo' leggere i byte delle sorgenti.
    IF NEW.stato = 'ANNULLATO' THEN
      IF OLD.stato = 'ERRORE_VERSAMENTO' AND NEW.motivo_annullamento IS DISTINCT FROM 'SORGENTE_ALTERATA' THEN
        RAISE EXCEPTION 'pacchetti_conservazione: un pacchetto in ERRORE_VERSAMENTO si annulla solo con il motivo SORGENTE_ALTERATA'
          USING ERRCODE = '23514';
      END IF;
      -- RIFIUTATO: anche SORGENTE_SUPERATA (un pacchetto piu' recente dello stesso formulario) e TIPO_DISATTIVATO
      -- (il tipo non e' piu' attivo): li scrive la riconciliazione, perche' un rifiutato non piu' riprovabile non
      -- resti un problema aperto per sempre.
      IF OLD.stato = 'RIFIUTATO'
         AND NEW.motivo_annullamento NOT IN ('SORGENTE_ALTERATA', 'SORGENTE_SUPERATA', 'TIPO_DISATTIVATO') THEN
        RAISE EXCEPTION 'pacchetti_conservazione: un pacchetto in RIFIUTATO si annulla solo con i motivi SORGENTE_ALTERATA, SORGENTE_SUPERATA o TIPO_DISATTIVATO'
          USING ERRCODE = '23514';
      END IF;
      IF OLD.stato = 'DA_VERSARE' AND NEW.motivo_annullamento = 'SORGENTE_ALTERATA' THEN
        RAISE EXCEPTION 'pacchetti_conservazione: il motivo SORGENTE_ALTERATA vale solo da ERRORE_VERSAMENTO o RIFIUTATO'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF OLD.stato IN ('CONSERVATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO')
        AND (NEW.id_versamento IS DISTINCT FROM OLD.id_versamento
             OR NEW.ultimo_errore_codice IS DISTINCT FROM OLD.ultimo_errore_codice
             OR NEW.ultimo_errore_messaggio IS DISTINCT FROM OLD.ultimo_errore_messaggio
             OR NEW.tentativi IS DISTINCT FROM OLD.tentativi
             OR NEW.prossimo_tentativo_il IS DISTINCT FROM OLD.prossimo_tentativo_il
             OR NEW.prenotato_il IS DISTINCT FROM OLD.prenotato_il
             OR NEW.preso_in_carico_il IS DISTINCT FROM OLD.preso_in_carico_il
             OR NEW.motivo_annullamento IS DISTINCT FROM OLD.motivo_annullamento) THEN
    RAISE EXCEPTION 'pacchetti_conservazione: uno stato terminale (%) non cambia piu'' (un nuovo tentativo e'' un pacchetto nuovo)', OLD.stato
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "pacchetti_conservazione_transizione"
  BEFORE UPDATE ON "pacchetti_conservazione"
  FOR EACH ROW EXECUTE FUNCTION pacchetti_conservazione_transizione();

-- Il pacchetto che «sostituisce» un altro e' un nuovo tentativo della STESSA chiave e lo STESSO ambiente, dopo un esito che lo
-- consente (RIFIUTATO, ERRORE_VERSAMENTO o ANNULLATO). La FK composta garantisce la stessa azienda.
CREATE FUNCTION pacchetti_conservazione_sostituzione() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_chiave text;
  v_tipo text;
  v_ambiente text;
  v_versione integer;
  v_stato text;
BEGIN
  IF NEW.sostituisce_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT p.chiave_naturale, p.tipo_documento::text, p.ambiente, p.versione, p.stato::text
    INTO v_chiave, v_tipo, v_ambiente, v_versione, v_stato
    FROM public.pacchetti_conservazione p WHERE p.id = NEW.sostituisce_id AND p.tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN
    RETURN NEW; -- predecessore inesistente o di un'altra azienda: lo respinge la FK composta
  END IF;
  IF v_chiave IS DISTINCT FROM NEW.chiave_naturale OR v_tipo IS DISTINCT FROM NEW.tipo_documento::text THEN
    RAISE EXCEPTION 'pacchetti_conservazione: il pacchetto sostituito e'' di un''altra chiave'
      USING ERRCODE = '23514';
  END IF;
  -- La catena resta dentro lo stesso ambiente: un pacchetto di TEST non e' il predecessore di uno di PRODUZIONE.
  IF v_ambiente IS DISTINCT FROM NEW.ambiente THEN
    RAISE EXCEPTION 'pacchetti_conservazione: il pacchetto sostituito e'' di un altro ambiente'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.versione <> v_versione + 1 THEN
    RAISE EXCEPTION 'pacchetti_conservazione: la versione deve essere quella successiva al pacchetto sostituito'
      USING ERRCODE = '23514';
  END IF;
  IF v_stato NOT IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO') THEN
    RAISE EXCEPTION 'pacchetti_conservazione: si sostituisce solo un pacchetto RIFIUTATO, ANNULLATO o in ERRORE_VERSAMENTO'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "pacchetti_conservazione_sostituzione"
  BEFORE INSERT ON "pacchetti_conservazione"
  FOR EACH ROW EXECUTE FUNCTION pacchetti_conservazione_sostituzione();

-- DELETE diretto vietato (profondita' di trigger 1). La cascata dell'azienda e' un'azione RI: il trigger
-- gira a profondita' > 1 e passa, altrimenti l'azienda non si cancellerebbe.
-- NB: il bypass vale per OGNI DELETE a profondita' > 1: nessun trigger futuro deve cancellare righe di
-- queste tabelle.
CREATE FUNCTION pacchetti_conservazione_no_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION '%: non si cancella (e'' la prova di cio'' che e'' stato versato)', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE TRIGGER "pacchetti_conservazione_no_delete" BEFORE DELETE ON "pacchetti_conservazione"
  FOR EACH ROW EXECUTE FUNCTION pacchetti_conservazione_no_delete();

-- 5b. Documenti ed eventi: solo inserimento, anche per il proprietario.
CREATE FUNCTION conservazione_solo_inserimento_no_modifica() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION '%: solo inserimento, la riga non si modifica', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;

CREATE FUNCTION conservazione_solo_inserimento_no_delete() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION '%: solo inserimento, la riga non si cancella', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END
$fn$;

CREATE FUNCTION conservazione_no_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION '%: non si svuota', TG_TABLE_NAME USING ERRCODE = '23514';
END
$fn$;

CREATE TRIGGER "documenti_pacchetto_conservazione_no_update" BEFORE UPDATE ON "documenti_pacchetto_conservazione"
  FOR EACH ROW EXECUTE FUNCTION conservazione_solo_inserimento_no_modifica();
CREATE TRIGGER "eventi_pacchetto_conservazione_no_update" BEFORE UPDATE ON "eventi_pacchetto_conservazione"
  FOR EACH ROW EXECUTE FUNCTION conservazione_solo_inserimento_no_modifica();

CREATE TRIGGER "documenti_pacchetto_conservazione_no_delete" BEFORE DELETE ON "documenti_pacchetto_conservazione"
  FOR EACH ROW EXECUTE FUNCTION conservazione_solo_inserimento_no_delete();
CREATE TRIGGER "eventi_pacchetto_conservazione_no_delete" BEFORE DELETE ON "eventi_pacchetto_conservazione"
  FOR EACH ROW EXECUTE FUNCTION conservazione_solo_inserimento_no_delete();

CREATE TRIGGER "pacchetti_conservazione_no_truncate" BEFORE TRUNCATE ON "pacchetti_conservazione"
  FOR EACH STATEMENT EXECUTE FUNCTION conservazione_no_truncate();
CREATE TRIGGER "documenti_pacchetto_conservazione_no_truncate" BEFORE TRUNCATE ON "documenti_pacchetto_conservazione"
  FOR EACH STATEMENT EXECUTE FUNCTION conservazione_no_truncate();
CREATE TRIGGER "eventi_pacchetto_conservazione_no_truncate" BEFORE TRUNCATE ON "eventi_pacchetto_conservazione"
  FOR EACH STATEMENT EXECUTE FUNCTION conservazione_no_truncate();

-- I documenti si aggiungono solo a un pacchetto ancora DA_VERSARE: dopo la prenotazione la composizione
-- non cambia (l'indice e il numero di documenti sono gia' fissati).
CREATE FUNCTION documenti_pacchetto_conservazione_pacchetto_aperto() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_stato text;
BEGIN
  SELECT p.stato::text INTO v_stato
    FROM public.pacchetti_conservazione p WHERE p.id = NEW.pacchetto_id AND p.tenant_id = NEW.tenant_id
    FOR SHARE OF p;
  IF NOT FOUND THEN
    RETURN NEW; -- pacchetto inesistente o di un'altra azienda: lo respinge la FK composta
  END IF;
  IF v_stato IS DISTINCT FROM 'DA_VERSARE' THEN
    RAISE EXCEPTION 'documenti_pacchetto_conservazione: il pacchetto non e'' piu'' DA_VERSARE, la composizione non cambia'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER "documenti_pacchetto_conservazione_pacchetto_aperto"
  BEFORE INSERT ON "documenti_pacchetto_conservazione"
  FOR EACH ROW EXECUTE FUNCTION documenti_pacchetto_conservazione_pacchetto_aperto();

-- 6. Privilegi, se i ruoli esistono gia' (`ruoli-db.sql` rifa' lo stesso a ogni esecuzione).
DO $priv$
DECLARE
  v_ruolo text;
BEGIN
  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
      EXECUTE format('REVOKE DELETE, TRUNCATE ON pacchetti_conservazione FROM %I', v_ruolo);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON documenti_pacchetto_conservazione FROM %I', v_ruolo);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON eventi_pacchetto_conservazione FROM %I', v_ruolo);
    END IF;
  END LOOP;
END
$priv$;

-- 7. RLS, in fondo (stessa forma della Fase 1).
ALTER TABLE "configurazioni_conservazione" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "configurazioni_conservazione" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "configurazioni_conservazione"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "configurazioni_conservazione" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "pacchetti_conservazione" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pacchetti_conservazione" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "pacchetti_conservazione"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "pacchetti_conservazione" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "documenti_pacchetto_conservazione" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "documenti_pacchetto_conservazione" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "documenti_pacchetto_conservazione"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "documenti_pacchetto_conservazione" FOR SELECT TO wasteflow_lettura USING (true);

ALTER TABLE "eventi_pacchetto_conservazione" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "eventi_pacchetto_conservazione" FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_azienda ON "eventi_pacchetto_conservazione"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY sola_lettura ON "eventi_pacchetto_conservazione" FOR SELECT TO wasteflow_lettura USING (true);
