-- Ruoli database di WasteFlow e relativi GRANT (RLS pezzo 1).
--
-- Eseguito dall'OWNER delle tabelle (oggi `wasteflow`), idempotente:
--   ops/db-ruoli.sh (anteponendo a questo file due righe \set app_password '...'
--   e \set sistema_password '...' sullo stdin di psql: cosi' le password non
--   stanno in nessun argv)
--
-- Le password arrivano come variabili psql e vengono passate al blocco DO
-- tramite set_config: psql NON interpola le variabili dentro i dollar-quoted
-- string, quindi il blocco non potrebbe leggerle altrimenti. Questo vincolo
-- e' anche cio' che permette al test di eseguire lo STESSO file senza psql
-- (sostituisce i due `:'...'` con letterali e lo spezza in statement).
-- Non usare meta-comandi psql (\gexec, \set...) in questo file.
--
-- ORDINE: va eseguito DOPO `prisma migrate deploy`, ovunque (dev, CI, deploy,
-- restore). Se `_prisma_migrations` non esiste lo script si ferma: i default
-- privileges darebbero CRUD completo a quella tabella, quando verra' creata.
-- Va eseguito da un SUPERUSER (oggi `wasteflow`, bootstrap): in PostgreSQL 16
-- solo un superuser puo' assegnare BYPASSRLS.
--
-- Nessuna policy: ENABLE ROW LEVEL SECURITY / CREATE POLICY non fanno parte
-- di questo pezzo.
--
-- TABELLE GLOBALI IN SOLA LETTURA: le tabelle elencate in `v_sola_lettura` (oggi
-- `causali_registro`, il catalogo di sistema che scrive solo la migration) ricevono
-- solo SELECT e una REVOKE esplicita di INSERT/UPDATE/DELETE/TRUNCATE a ogni
-- esecuzione. I default privileges restano CRUD (valgono per le tabelle future):
-- una nuova tabella globale in sola lettura va AGGIUNTA a quell'elenco.
--
-- `tenants` (I3): un'azienda non si cancella dall'applicazione (nessun codice lo fa); il trigger
-- `tenants_registro_protetto` protegge il registro anche dal proprietario.
-- `autisti` (app campo, P1): un autista si disattiva, non si cancella.
-- `eventi_campo` (app campo, P4): append-only, sta in `v_solo_inserimento` (SELECT e INSERT, mai UPDATE/DELETE).
-- `sottoscrizioni_push`, `preferenze_push` (app campo, P7): mutabili e cancellabili (logout, 404/410 del servizio push), restano CRUD.
-- `allegati_campo` (app campo, P5): append-only come `eventi_campo`, in `v_solo_inserimento`.
-- `ricevute_ritiro` e `invii_ricevuta_ritiro` (app campo, P6): idem, append-only in `v_solo_inserimento`.
-- `credenziali_firma_persona` (app campo, C1): la revoca e' un UPDATE, la riga resta a tracciare le firme.
-- `fir_sessioni_firma_rentri` (FIR in viaggio, P1): una sessione di firma chiusa resta come traccia.
-- `fir_destinatari_successivi` (FIR in viaggio, P8): un destinatario indicato all'ente non si cancella, si segna annullato (UPDATE).
-- `fir_xfir_rentri` (FIR in viaggio, P9): una versione dell'xFIR archiviata non si cancella (l'esito di validazione si scrive dopo: UPDATE).
-- `fir_copie_rentri` (FIR in viaggio, P10): una copia digitale registrata non si cancella (stato e conferma si aggiornano: UPDATE).
-- `fir_trasmissioni_rentri` (FIR in viaggio, P12): una trasmissione dei dati dei pericolosi non si cancella (si annulla o si sostituisce: UPDATE).
-- `fir_copie_cartacee_rentri` (FIR in viaggio, P11): una copia cartacea registrata non si cancella (stato e conferma si aggiornano: UPDATE).
-- `esportazioni_registro_rentri` (eREGI E6): un file firmato della catena dei digest non si cancella.
-- `rapporti_riconciliazione`, `campioni_riconciliazione` (import I8): una versione del rapporto non si cancella, il campione
-- riceve l'esito a mano (UPDATE) e non si cancella: `v_senza_cancellazione`; `verbali_riconciliazione` e' append-only: `v_solo_inserimento`.
-- `archivi_importati`, `righe_archivio_importato`, `documenti_archivio_importato` (import I11, anni precedenti in sola consultazione): append-only,
-- in `v_solo_inserimento`; i trigger della migration le proteggono anche dal proprietario.
-- `pacchetti_conservazione` (conservazione, C1): un pacchetto versato non si cancella (un nuovo tentativo e' un pacchetto nuovo):
-- `v_senza_cancellazione`; `documenti_pacchetto_conservazione` ed `eventi_pacchetto_conservazione` sono append-only:
-- `v_solo_inserimento`; i trigger della migration le proteggono anche dal proprietario. `configurazioni_conservazione` resta CRUD.
-- `rentri_continuita_periodi`, `rentri_riallineamenti` (continuita' RENTRI, K3): un periodo e una voce non si cancellano
-- (evidenza e traccia): `v_senza_cancellazione`. `rentri_copie_cartacee_differite` (pila 14, P3a) idem: cambia stato e perde il file, mai DELETE. `rentri_stato_ente_eventi` (storico globale, senza tenant) la scrive solo
-- `wasteflow_sistema` (SELECT e INSERT); `wasteflow_app` la legge soltanto; `wasteflow_lettura` la legge (GRANT nella migration).
-- `lotti_import` (Fase 3, 3.1): un lotto non si cancella, si annulla: sta in `v_senza_cancellazione`.
-- `sblocchi_import` (import I9): la traccia dello sblocco dell'invio la scrive solo la funzione `sblocca_importati`
-- (SECURITY DEFINER, col proprietario): i due ruoli la leggono soltanto (`v_sola_lettura`). `EXECUTE` sulla funzione
-- va al solo ruolo applicativo (stesso schema della sonda della fatturazione, piu' sotto).
-- `annullamenti_lotto_import` (import I10): la traccia dell'annullamento di un lotto la scrive solo la funzione
-- `annulla_lotto_import` (SECURITY DEFINER, col proprietario): i due ruoli la leggono soltanto (`v_sola_lettura`).
-- Chiave legata al proprietario (I9, I10): i flag `app.sblocco_import` e `app.annullamento_import` aprono i trigger solo se
-- chi scrive e' il proprietario della funzione SECURITY DEFINER corrispondente (`sblocco_importati_consentito`,
-- `annullamento_import_consentito`): il ruolo applicativo puo' impostare un flag a mano ma non diventa il proprietario.
-- Le due funzioni azzerano il flag dell'altra all'ingresso (migration `20261206100100`): nessuna eredita il flag altrui.
-- I dati legali importati (movimenti, FIR, giacenze iniziali) non si cancellano con un DELETE diretto neppure col GRANT
-- (trigger `<tabella>_importato_no_delete`): si cancellano solo annullando il lotto. Le anagrafiche importate no.
-- TABELLE IN SOLO INSERIMENTO (pese, Fase 4 pezzo 8a; `letture_pesa` dal pezzo 8b): `v_solo_inserimento`
-- (`pesate`, `rettifiche_peso`, `allegati_pesa`, `letture_pesa`, `notifiche_sdi` dalla 4.5a, `fir_eventi_rentri` dal FIR in viaggio P2) ricevono solo SELECT e INSERT, con una REVOKE esplicita di
-- UPDATE/DELETE/TRUNCATE a ogni esecuzione (sono documentazione del registro e del FIR: i trigger
-- dei loro modelli le proteggono anche dal proprietario). `v_senza_cancellazione` (`accessi_pesa`,
-- `collegamenti_accesso`, `automezzi`, `strumenti_pesa`) ricevono SELECT, INSERT, UPDATE e una REVOKE
-- esplicita di DELETE/TRUNCATE. Valgono per ENTRAMBI i ruoli. La cancellazione a cascata da
-- `tenants` resta possibile: le azioni referenziali girano coi privilegi del proprietario.
-- La migration `20261101600000_pese_modello_dati` fa le stesse REVOKE se i ruoli esistono gia'.
-- Fatture ricevute (4.5p): `file_fatture_ricevute` (l'originale) in `v_solo_inserimento`; `fatture_ricevute` cambia
-- solo i canali di arrivo, quindi `v_senza_cancellazione`. I trigger della migration valgono anche per il proprietario.

SELECT set_config('ruoli.app_password', :'app_password', false);
SELECT set_config('ruoli.sistema_password', :'sistema_password', false);

DO $ruoli$
DECLARE
  v_owner   text := current_user;
  v_db      text := current_database();
  v_ruolo   text;
  v_pwd     text;
  v_tabella text;
  v_sola_lettura text[] := ARRAY['causali_registro', 'sblocchi_import', 'annullamenti_lotto_import'];
  v_solo_inserimento text[] := ARRAY['pesate', 'rettifiche_peso', 'allegati_pesa', 'letture_pesa', 'notifiche_sdi', 'fir_eventi_rentri', 'eventi_campo', 'allegati_campo', 'ricevute_ritiro', 'invii_ricevuta_ritiro', 'verbali_riconciliazione', 'archivi_importati', 'righe_archivio_importato', 'documenti_archivio_importato', 'documenti_pacchetto_conservazione', 'eventi_pacchetto_conservazione', 'file_fatture_ricevute'];
  v_senza_cancellazione text[] :=
    ARRAY['accessi_pesa', 'collegamenti_accesso', 'automezzi', 'strumenti_pesa', 'ritiri', 'agenti_pesa', 'lotti_import', 'autisti', 'fir_sessioni_firma_rentri', 'credenziali_firma_persona', 'esportazioni_registro_rentri', 'rapporti_riconciliazione', 'campioni_riconciliazione', 'fir_destinatari_successivi', 'fir_xfir_rentri', 'fir_copie_rentri', 'fir_trasmissioni_rentri', 'fir_copie_cartacee_rentri', 'pacchetti_conservazione', 'rentri_continuita_periodi', 'rentri_riallineamenti', 'rentri_copie_cartacee_differite', 'fatture_ricevute', 'tenants'];
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'lo script va eseguito da un superuser (serve per BYPASSRLS), non da %', current_user;
  END IF;
  IF to_regclass('public._prisma_migrations') IS NULL THEN
    RAISE EXCEPTION 'public._prisma_migrations non esiste: eseguire dopo prisma migrate deploy';
  END IF;

  -- Creazione o aggiornamento password dei due ruoli.
  FOR v_ruolo, v_pwd IN
    SELECT 'wasteflow_app', current_setting('ruoli.app_password')
    UNION ALL
    SELECT 'wasteflow_sistema', current_setting('ruoli.sistema_password')
  LOOP
    IF v_pwd IS NULL OR v_pwd = '' THEN
      RAISE EXCEPTION 'password vuota per il ruolo %', v_ruolo;
    END IF;
    -- Il messaggio d'errore NON deve contenere lo statement (c'e' la password):
    -- si riraise con un testo fisso, senza SQLERRM.
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_ruolo) THEN
        EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', v_ruolo, v_pwd);
      ELSE
        EXECUTE format('ALTER ROLE %I LOGIN PASSWORD %L', v_ruolo, v_pwd);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'creazione/aggiornamento ruolo % fallita', v_ruolo;
    END;
  END LOOP;

  -- Attributi (riallineati a ogni esecuzione).
  ALTER ROLE wasteflow_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ALTER ROLE wasteflow_sistema NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;

  FOREACH v_ruolo IN ARRAY ARRAY['wasteflow_app', 'wasteflow_sistema'] LOOP
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', v_db, v_ruolo);
    -- Solo USAGE: niente CREATE sullo schema.
    EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', v_ruolo);
    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', v_ruolo);

    -- CRUD su tutte le tabelle tranne _prisma_migrations. Mai TRUNCATE. Le tabelle
    -- globali in sola lettura (v_sola_lettura) ricevono solo SELECT.
    FOR v_tabella IN
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    LOOP
      IF v_tabella = 'rentri_stato_ente_eventi' THEN
        -- Continuita' RENTRI (K3): storico globale dello stato dell'ente, solo inserimento e solo dal ruolo di sistema;
        -- l'applicativo e `wasteflow_lettura` lo leggono soltanto. I trigger della migration lo proteggono anche dal proprietario.
        EXECUTE format(
          'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM %I',
          v_tabella, v_ruolo);
        EXECUTE format('GRANT SELECT ON TABLE public.%I TO %I', v_tabella, v_ruolo);
        IF v_ruolo = 'wasteflow_sistema' THEN
          EXECUTE format('GRANT INSERT ON TABLE public.%I TO %I', v_tabella, v_ruolo);
        END IF;
      ELSIF v_tabella = 'token_webhook_sdi_precedenti' THEN
        -- Indirizzi del webhook SDI di prima di un cambio (pila 19): mai UPDATE; il ruolo di sistema trova
        -- l'azienda dall'hash del token e non legge il segreto della firma.
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', v_tabella, v_ruolo);
        IF v_ruolo = 'wasteflow_app' THEN
          EXECUTE format('GRANT SELECT, INSERT, DELETE ON TABLE public.%I TO %I', v_tabella, v_ruolo);
        ELSE
          EXECUTE format(
            'GRANT SELECT (id, tenant_id, provider, ambiente, token_sha256) ON TABLE public.%I TO %I',
            v_tabella, v_ruolo);
        END IF;
      ELSIF v_tabella = ANY (v_sola_lettura) THEN
        EXECUTE format(
          'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM %I',
          v_tabella, v_ruolo);
        EXECUTE format(
          'GRANT SELECT ON TABLE public.%I TO %I',
          v_tabella, v_ruolo);
      ELSIF v_tabella = ANY (v_solo_inserimento) THEN
        EXECUTE format(
          'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM %I',
          v_tabella, v_ruolo);
        EXECUTE format(
          'GRANT SELECT, INSERT ON TABLE public.%I TO %I',
          v_tabella, v_ruolo);
      ELSIF v_tabella = ANY (v_senza_cancellazione) THEN
        EXECUTE format(
          'REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM %I',
          v_tabella, v_ruolo);
        EXECUTE format(
          'GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO %I',
          v_tabella, v_ruolo);
      ELSE
        EXECUTE format(
          'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO %I',
          v_tabella, v_ruolo);
      END IF;
    END LOOP;

    EXECUTE format(
      'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', v_ruolo);

    -- Sonda della numerazione della fatturazione (4.4a): SECURITY INVOKER e leggibile solo da chi
    -- aggira la RLS (`wasteflow_sistema`). La migration fa il REVOKE da PUBLIC; il GRANT sta qui
    -- perche' alla prima `migrate deploy` il ruolo puo' non esistere ancora.
    IF to_regprocedure('public.fatturazione_violazioni_numerazione()') IS NOT NULL THEN
      IF v_ruolo = 'wasteflow_sistema' THEN
        EXECUTE format(
          'GRANT EXECUTE ON FUNCTION public.fatturazione_violazioni_numerazione() TO %I', v_ruolo);
      ELSE
        EXECUTE format(
          'REVOKE EXECUTE ON FUNCTION public.fatturazione_violazioni_numerazione() FROM %I', v_ruolo);
      END IF;
    END IF;

    -- Sblocco dell'invio dell'import (I9): la funzione SECURITY DEFINER la esegue solo il ruolo
    -- applicativo (dentro il contesto dell'azienda; la funzione controlla che coincida). Il ruolo di
    -- sistema non sblocca: lo sblocco e' un'azione dell'utente SUPER_ADMIN, con la sua traccia.
    IF to_regprocedure('public.sblocca_importati(uuid,uuid,uuid,integer,uuid)') IS NOT NULL THEN
      IF v_ruolo = 'wasteflow_app' THEN
        EXECUTE format(
          'GRANT EXECUTE ON FUNCTION public.sblocca_importati(uuid,uuid,uuid,integer,uuid) TO %I', v_ruolo);
      ELSE
        EXECUTE format(
          'REVOKE EXECUTE ON FUNCTION public.sblocca_importati(uuid,uuid,uuid,integer,uuid) FROM %I', v_ruolo);
      END IF;
    END IF;

    -- Annullamento del lotto di import (I10): stessa logica dello sblocco, solo il ruolo applicativo.
    IF to_regprocedure('public.annulla_lotto_import(uuid,uuid,uuid,text)') IS NOT NULL THEN
      IF v_ruolo = 'wasteflow_app' THEN
        EXECUTE format(
          'GRANT EXECUTE ON FUNCTION public.annulla_lotto_import(uuid,uuid,uuid,text) TO %I', v_ruolo);
      ELSE
        EXECUTE format(
          'REVOKE EXECUTE ON FUNCTION public.annulla_lotto_import(uuid,uuid,uuid,text) FROM %I', v_ruolo);
      END IF;
    END IF;

    -- _prisma_migrations: solo lettura (la scrive solo `prisma migrate`).
    EXECUTE format(
      'REVOKE ALL ON TABLE public._prisma_migrations FROM %I', v_ruolo);
    EXECUTE format(
      'GRANT SELECT ON TABLE public._prisma_migrations TO %I', v_ruolo);

    -- Oggetti futuri creati dall'owner (le nuove migration).
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
      v_owner, v_ruolo);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public '
      'GRANT USAGE, SELECT ON SEQUENCES TO %I',
      v_owner, v_ruolo);
  END LOOP;
END
$ruoli$;

RESET ruoli.app_password;
RESET ruoli.sistema_password;
