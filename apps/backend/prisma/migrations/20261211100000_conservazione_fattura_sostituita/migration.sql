-- Conservazione a norma (G10 della pila 7): fattura conservata come «emessa a mano» (canale ESTERNO) e poi passata
-- dallo SDI (decisione Q3 = A).
--
-- Perche': se il pacchetto ESTERNO e' ancora DA_VERSARE la riconciliazione lo annulla (SORGENTE_SUPERATA, nessuna
-- modifica al database) e la preparazione lo rifa' come SDI. Se e' gia' VERSATO o CONSERVATO non si annulla (e' cio' che
-- e' stato consegnato) ma si versa una VERSIONE NUOVA con canale SDI e notifiche, che lo sostituisce. Il database oggi
-- lo vieta due volte: l'unico parziale `pacchetti_conservazione_chiave_viva_key` tiene un solo pacchetto vivo per
-- chiave e ambiente (un CONSERVATO resta vivo), e `pacchetti_conservazione_sostituzione()` ammette come predecessore
-- solo RIFIUTATO, ERRORE_VERSAMENTO o ANNULLATO.
--
-- Cosa fa (un solo script, transazionale; 20261208100000, 20261209100000 e 20261210100000 NON sono toccate):
--   1. colonna `sostituito_il TIMESTAMPTZ(3)` NULL (nessun backfill), con CHECK: solo una FATTURA VERSATA, CONSERVATA o
--      RIFIUTATA (un VERSATO sostituito puo' ancora essere rifiutato dal conservatore);
--   2. il CHECK dei tipi di evento si ricrea (DROP e ADD per nome) con `SOSTITUITO`;
--   3. l'unico `pacchetti_conservazione_chiave_viva_key` si ricrea con `AND sostituito_il IS NULL`: un pacchetto
--      sostituito non occupa piu' la chiave. Era un sottoinsieme: nulla di oggi diventa rifiutato (nessuna riga ha la
--      colonna valorizzata);
--   4. `pacchetti_conservazione_transizione()` (CREATE OR REPLACE, stesso corpo di 20261209100000): la marcatura si
--      scrive una volta sola, solo su una FATTURA VERSATA o CONSERVATA e senza cambiare stato nello stesso UPDATE;
--   5. `pacchetti_conservazione_sostituzione()` (CREATE OR REPLACE): ammette anche un predecessore VERSATO o CONSERVATO
--      se e' una FATTURA gia' marcata come sostituita.
-- I trigger restano quelli creati da 20261208100000 (si sostituisce solo il corpo delle funzioni). RLS e GRANT invariati
-- (gli eventi restano di solo inserimento). Il pacchetto sostituito non cambia altro: resta CONSERVATO, con il suo
-- rapporto, e la riconciliazione continua a seguirlo se e' ancora VERSATO.
--
-- Il CHECK `sostituito_check` NON ammette ANNULLATO: un pacchetto sostituito resta com'e' (VERSATO, CONSERVATO o
-- RIFIUTATO dal conservatore) per tutta la vita, perche' e' la storia di cio' che e' stato consegnato. Le passate
-- automatiche della riconciliazione saltano i pacchetti che hanno una versione successiva.
--
-- Rollback (a mano, in UNA transazione e solo se nessun pacchetto e' stato sostituito: la marcatura e le versioni SDI sono
-- prova di cio' che e' stato consegnato e non si cancellano). Va rimesso anche il codice precedente (quello nuovo legge la
-- colonna). Le funzioni si ricreano PRIMA di togliere la colonna, altrimenti ogni UPDATE su `pacchetti_conservazione`
-- fallisce con `record "new" has no field "sostituito_il"`:
--   SELECT count(*) FROM pacchetti_conservazione WHERE sostituito_il IS NOT NULL;                -- deve dare 0
--   SELECT count(*) FROM eventi_pacchetto_conservazione WHERE tipo = 'SOSTITUITO';               -- deve dare 0
--   BEGIN;
--   CREATE OR REPLACE FUNCTION pacchetti_conservazione_transizione() ...   -- corpo di 20261209100000
--   CREATE OR REPLACE FUNCTION pacchetti_conservazione_sostituzione() ...  -- corpo di 20261208100000 (sezione 5a)
--   DROP INDEX "pacchetti_conservazione_chiave_viva_key";
--   CREATE UNIQUE INDEX "pacchetti_conservazione_chiave_viva_key"
--     ON "pacchetti_conservazione"("tenant_id", "ambiente", "chiave_naturale")
--     WHERE "stato" NOT IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO');
--   ALTER TABLE "pacchetti_conservazione" DROP CONSTRAINT "pacchetti_conservazione_sostituito_check";
--   ALTER TABLE "pacchetti_conservazione" DROP COLUMN "sostituito_il";
--   ALTER TABLE "eventi_pacchetto_conservazione" DROP CONSTRAINT "eventi_pacchetto_conservazione_tipo_check";
--   ALTER TABLE "eventi_pacchetto_conservazione" ADD CONSTRAINT "eventi_pacchetto_conservazione_tipo_check"
--     CHECK ("tipo" IN ('CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
--       'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
--       'RIPROVATO', 'NOTIFICATO', 'ANNULLATO', 'XFIR_RISCARICATO'));
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261211100000_conservazione_fattura_sostituita';
--   COMMIT;

SET LOCAL lock_timeout = '5s';

ALTER TABLE "pacchetti_conservazione" ADD COLUMN "sostituito_il" TIMESTAMPTZ(3);
ALTER TABLE "pacchetti_conservazione" ADD CONSTRAINT "pacchetti_conservazione_sostituito_check"
  CHECK ("sostituito_il" IS NULL
    OR ("tipo_documento" = 'FATTURA' AND "stato" IN ('VERSATO', 'CONSERVATO', 'RIFIUTATO')));

ALTER TABLE "eventi_pacchetto_conservazione" DROP CONSTRAINT "eventi_pacchetto_conservazione_tipo_check";
ALTER TABLE "eventi_pacchetto_conservazione" ADD CONSTRAINT "eventi_pacchetto_conservazione_tipo_check"
  CHECK ("tipo" IN (
    'CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
    'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
    'RIPROVATO', 'NOTIFICATO', 'ANNULLATO', 'XFIR_RISCARICATO', 'SOSTITUITO'));

DROP INDEX "pacchetti_conservazione_chiave_viva_key";
CREATE UNIQUE INDEX "pacchetti_conservazione_chiave_viva_key"
  ON "pacchetti_conservazione"("tenant_id", "ambiente", "chiave_naturale")
  WHERE "stato" NOT IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO') AND "sostituito_il" IS NULL;

CREATE OR REPLACE FUNCTION pacchetti_conservazione_transizione() RETURNS trigger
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

  -- G10: marcatura «sostituito» (la fattura conservata come emessa a mano e poi passata dallo SDI ha una versione
  -- successiva con canale SDI). Si scrive una volta sola, solo su una FATTURA VERSATA o CONSERVATA e senza cambiare
  -- stato nello stesso UPDATE; il predecessore non cambia altro, perche' e' cio' che e' stato consegnato.
  IF OLD.sostituito_il IS NOT NULL AND NEW.sostituito_il IS DISTINCT FROM OLD.sostituito_il THEN
    RAISE EXCEPTION 'pacchetti_conservazione: la marcatura di sostituzione si scrive una volta sola'
      USING ERRCODE = '23514';
  END IF;
  IF OLD.sostituito_il IS NULL AND NEW.sostituito_il IS NOT NULL
     AND (NEW.tipo_documento::text <> 'FATTURA' OR NEW.stato::text NOT IN ('VERSATO', 'CONSERVATO')
          OR NEW.stato IS DISTINCT FROM OLD.stato) THEN
    RAISE EXCEPTION 'pacchetti_conservazione: solo una fattura VERSATA o CONSERVATA si marca come sostituita (e senza cambiare stato)'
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
    -- B1: il motivo SORGENTE_ALTERATA vale solo da ERRORE_VERSAMENTO o RIFIUTATO e lo scrive un ADMIN dopo la verifica
    -- delle impronte (il service); SORGENTE_SUPERATA e TIPO_DISATTIVATO li scrive la riconciliazione, ma mai su un
    -- ERRORE_VERSAMENTO per SORGENTE_ALTERATA (manomissione: la chiude solo l'ADMIN). Il trigger non legge i byte
    -- delle sorgenti.
    IF NEW.stato = 'ANNULLATO' THEN
      -- RIFIUTATO ed ERRORE_VERSAMENTO: SORGENTE_ALTERATA (ADMIN, dopo la verifica delle impronte) oppure
      -- SORGENTE_SUPERATA (un pacchetto piu' recente dello stesso formulario) e TIPO_DISATTIVATO (il tipo non e'
      -- piu' attivo), che scrive la riconciliazione: un pacchetto chiuso e non piu' riprovabile non resta un
      -- problema aperto per sempre.
      IF OLD.stato IN ('ERRORE_VERSAMENTO', 'RIFIUTATO')
         AND NEW.motivo_annullamento NOT IN ('SORGENTE_ALTERATA', 'SORGENTE_SUPERATA', 'TIPO_DISATTIVATO') THEN
        RAISE EXCEPTION 'pacchetti_conservazione: un pacchetto in % si annulla solo con i motivi SORGENTE_ALTERATA, SORGENTE_SUPERATA o TIPO_DISATTIVATO', OLD.stato
          USING ERRCODE = '23514';
      END IF;
      IF OLD.stato = 'ERRORE_VERSAMENTO' AND OLD.ultimo_errore_codice = 'SORGENTE_ALTERATA'
         AND NEW.motivo_annullamento IN ('SORGENTE_SUPERATA', 'TIPO_DISATTIVATO') THEN
        RAISE EXCEPTION 'pacchetti_conservazione: un pacchetto in ERRORE_VERSAMENTO per SORGENTE_ALTERATA si annulla solo con il motivo SORGENTE_ALTERATA (decisione di un ADMIN)'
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

CREATE OR REPLACE FUNCTION pacchetti_conservazione_sostituzione() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  v_chiave text;
  v_tipo text;
  v_ambiente text;
  v_versione integer;
  v_stato text;
  v_sostituito timestamptz;
BEGIN
  IF NEW.sostituisce_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT p.chiave_naturale, p.tipo_documento::text, p.ambiente, p.versione, p.stato::text, p.sostituito_il
    INTO v_chiave, v_tipo, v_ambiente, v_versione, v_stato, v_sostituito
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
  -- G10: un VERSATO o CONSERVATO si sostituisce solo se e' una FATTURA gia' marcata come sostituita (la marcatura lo
  -- toglie dall'unico «vivo» ed e' scritta nella stessa transazione, prima dell'inserimento).
  IF NOT (v_stato IN ('RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO')
          OR (v_stato IN ('VERSATO', 'CONSERVATO') AND v_tipo = 'FATTURA' AND v_sostituito IS NOT NULL)) THEN
    RAISE EXCEPTION 'pacchetti_conservazione: si sostituisce solo un pacchetto RIFIUTATO, ANNULLATO o in ERRORE_VERSAMENTO (o una fattura VERSATA o CONSERVATA marcata come sostituita)'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
