-- Conservazione a norma: un pacchetto in ERRORE_VERSAMENTO passa ad ANNULLATO anche con i motivi
-- SORGENTE_SUPERATA e TIPO_DISATTIVATO (prima solo SORGENTE_ALTERATA).
--
-- Perche': come per RIFIUTATO (20261208100000), un ERRORE_VERSAMENTO di un FIR superato da un pacchetto piu' recente
-- dello stesso formulario, o di un tipo di documento non piu' attivo, non e' piu' riprovabile e terrebbe la sonda e gli
-- avvisi rossi per sempre. La riconciliazione lo porta ad ANNULLATO con evento. Eccezione: un ERRORE_VERSAMENTO per
-- SORGENTE_ALTERATA (manomissione) non si chiude in automatico, solo l'ADMIN con il motivo SORGENTE_ALTERATA.
--
-- Cosa fa: sostituisce SOLO il corpo della funzione `pacchetti_conservazione_transizione()` (il trigger BEFORE UPDATE
-- resta quello creato da 20261208100000). Nessuna tabella, colonna, CHECK o indice cambia: i motivi
-- SORGENTE_SUPERATA e TIPO_DISATTIVATO sono gia' nel CHECK `pacchetti_conservazione_motivo_check`; nessun dato toccato.
-- Additiva e a basso rischio: sui pacchetti esistenti non cambia nessun esito tranne le due transizioni nuove.
--
-- Rollback (a mano): rieseguire `CREATE OR REPLACE FUNCTION pacchetti_conservazione_transizione()` con il corpo di
-- 20261208100000_conservazione_pacchetti (sezione 5a: li' ERRORE_VERSAMENTO -> ANNULLATO ammette solo
-- SORGENTE_ALTERATA, RIFIUTATO i tre motivi). Prima di tornare indietro controllare che nessun pacchetto sia
-- ANNULLATO da ERRORE_VERSAMENTO con SORGENTE_SUPERATA o TIPO_DISATTIVATO
-- (`SELECT count(*) FROM eventi_pacchetto_conservazione WHERE stato_da = 'ERRORE_VERSAMENTO' AND stato_a = 'ANNULLATO'
--  AND codice IN ('SORGENTE_SUPERATA','TIPO_DISATTIVATO')`): il rollback non li tocca, ma restano casi non piu'
-- ammessi dal vecchio trigger. Poi `DELETE FROM _prisma_migrations WHERE migration_name =
-- '20261209100000_conservazione_errore_superato';`.

SET LOCAL lock_timeout = '5s';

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
