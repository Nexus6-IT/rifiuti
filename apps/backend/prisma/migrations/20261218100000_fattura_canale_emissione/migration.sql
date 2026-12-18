-- Pila 14 pezzo P2: marcatore del canale di emissione di un documento di fatturazione.
-- Segue `20261213100000_utenti_disabilitati`.
--
-- Cosa fa (additiva, nessun dato toccato, nessun backfill):
--  1. `documenti_fattura.canale_emissione` VARCHAR(10) nullable + CHECK `documenti_fattura_canale_emissione_valido`
--     (`SDI` | `ESTERNO`; `NOT VALID` poi `VALIDATE`: la colonna e' tutta NULL). `SDI` = emesso dall'invio allo SDI;
--     `ESTERNO` = emesso fuori SDI (XML scaricato o zip, «segna come emesso», export contabile). Si scrive insieme
--     a `emesso_il`, nella stessa UPDATE. Un documento emesso fuori SDI non si invia piu' allo SDI.
--  2. `documenti_fattura_immutabile()`: ripresa dal corpo di `20261122130000_sdi_scarto_produzione`; `canale_emissione`
--     entra fra le colonne permesse, ma nel documento non in bozza passa solo da NULL a valore e poi non cambia piu'.
--     Il valore si scrive solo su un documento con `emesso_il` valorizzato e non ANNULLATO. Il trigger NON impone che
--     il canale venga scritto insieme alla prima emissione: su un documento gia' emesso e senza canale (precedente
--     a questa migration) il canale si puo' ancora scrivere una volta; lo fa solo il codice, e solo con `emesso_il`.
--  3. `trasmissioni_sdi_documento_non_annullato()`: respinge anche l'INSERT di una trasmissione EMESSA su un documento
--     con canale `ESTERNO` (stessa riga gia' bloccata con `FOR NO KEY UPDATE`): chiude la gara fra la lettura senza lock
--     dell'invio e l'emissione fuori SDI. NON controlla i documenti senza canale (precedenti alla migration): per
--     quelli la regola «nessuna trasmissione EMESSA = fuori SDI» resta applicativa.
-- Come si annulla: riapplicare `documenti_fattura_immutabile()` e `trasmissioni_sdi_documento_non_annullato()` di
-- `20261122130000_sdi_scarto_produzione`; la colonna resta innocua (e va tolta a mano insieme al CHECK solo se serve).

SET LOCAL lock_timeout = '5s';

ALTER TABLE "documenti_fattura" ADD COLUMN "canale_emissione" VARCHAR(10);
ALTER TABLE "documenti_fattura" ADD CONSTRAINT "documenti_fattura_canale_emissione_valido"
  CHECK ("canale_emissione" IN ('SDI', 'ESTERNO')) NOT VALID;
ALTER TABLE "documenti_fattura" VALIDATE CONSTRAINT "documenti_fattura_canale_emissione_valido";

CREATE OR REPLACE FUNCTION documenti_fattura_immutabile() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  v_permesse text[] := ARRAY['stato', 'annullato_il', 'annullato_da', 'motivo_annullo', 'emesso_il',
                             'xml', 'xml_sha256', 'xml_generato_il', 'progressivo_file',
                             'versione', 'updated_at', 'canale_emissione'];
  v_scartato boolean;
  v_viva boolean;
BEGIN
  -- INSERT: la testata nasce solo in BOZZA (poi figlie, poi promozione): la creazione diretta come
  -- DEFINITIVO o ANNULLATO aggirerebbe il trigger delle figlie.
  IF TG_OP = 'INSERT' THEN
    IF NEW.stato <> 'BOZZA' THEN
      RAISE EXCEPTION 'documenti_fattura: un documento nasce in bozza';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.stato <> 'BOZZA' THEN
      RAISE EXCEPTION 'documenti_fattura: un documento non in bozza non si cancella';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.stato = 'BOZZA' THEN
    IF NEW.stato NOT IN ('BOZZA', 'DEFINITIVO') THEN
      RAISE EXCEPTION 'documenti_fattura: una bozza diventa solo definitiva';
    END IF;
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - v_permesse) IS DISTINCT FROM (to_jsonb(OLD) - v_permesse) THEN
    RAISE EXCEPTION 'documenti_fattura: documento non in bozza immutabile';
  END IF;
  IF NEW.stato <> OLD.stato THEN
    -- Solo DEFINITIVO -> ANNULLATO, e solo se non emesso (decisioni 3 e 12). L'annullo non scrive
    -- l'emissione: un annullato non diventa «emesso» e non consuma un progressivo_file.
    -- (Il divieto di annullare un TD04, decisione 18, e «solo l'ultimo numero» restano al servizio:
    -- 409 ANNULLO_NON_AMMESSO, Task 20.)
    IF NOT (OLD.stato = 'DEFINITIVO' AND NEW.stato = 'ANNULLATO') THEN
      RAISE EXCEPTION 'documenti_fattura: transizione di stato non ammessa';
    END IF;
    -- 4.5d (D3): un emesso si annulla solo se lo SDI l'ha scartato (una trasmissione SCARTATA) e non ne
    -- esiste una viva (un nuovo invio in corso o riuscito). Senza trasmissioni la regola e' quella di prima.
    IF OLD.emesso_il IS NOT NULL THEN
      SELECT EXISTS (SELECT 1 FROM "trasmissioni_sdi" t
                      WHERE t.tenant_id = OLD.tenant_id AND t.documento_id = OLD.id
                        AND t.direzione = 'EMESSA' AND t.ambiente = 'PRODUZIONE'
                        AND t.stato = 'SCARTATA'),
             EXISTS (SELECT 1 FROM "trasmissioni_sdi" t
                      WHERE t.tenant_id = OLD.tenant_id AND t.documento_id = OLD.id
                        AND t.stato NOT IN ('ERRORE_INVIO', 'SCARTATA'))
        INTO v_scartato, v_viva;
      IF NOT (v_scartato AND NOT v_viva) THEN
        RAISE EXCEPTION 'documenti_fattura: un documento emesso non si annulla';
      END IF;
    END IF;
    IF NEW.emesso_il IS DISTINCT FROM OLD.emesso_il OR NEW.xml IS DISTINCT FROM OLD.xml
       OR NEW.xml_sha256 IS DISTINCT FROM OLD.xml_sha256
       OR NEW.xml_generato_il IS DISTINCT FROM OLD.xml_generato_il
       OR NEW.progressivo_file IS DISTINCT FROM OLD.progressivo_file THEN
      RAISE EXCEPTION 'documenti_fattura: l''annullo non scrive i dati di emissione';
    END IF;
  ELSIF OLD.stato = 'ANNULLATO' THEN
    -- Un annullato resta com'e': passano solo versione e updated_at (le permesse dell'elenco).
    IF NEW.emesso_il IS DISTINCT FROM OLD.emesso_il OR NEW.xml IS DISTINCT FROM OLD.xml
       OR NEW.xml_sha256 IS DISTINCT FROM OLD.xml_sha256
       OR NEW.xml_generato_il IS DISTINCT FROM OLD.xml_generato_il
       OR NEW.progressivo_file IS DISTINCT FROM OLD.progressivo_file
       OR NEW.annullato_il IS DISTINCT FROM OLD.annullato_il
       OR NEW.annullato_da IS DISTINCT FROM OLD.annullato_da
       OR NEW.motivo_annullo IS DISTINCT FROM OLD.motivo_annullo THEN
      RAISE EXCEPTION 'documenti_fattura: un documento annullato non si modifica';
    END IF;
  ELSIF NEW.annullato_il IS DISTINCT FROM OLD.annullato_il
     OR NEW.annullato_da IS DISTINCT FROM OLD.annullato_da
     OR NEW.motivo_annullo IS DISTINCT FROM OLD.motivo_annullo THEN
    RAISE EXCEPTION 'documenti_fattura: i dati dell''annullo si scrivono solo con l''annullo';
  END IF;
  -- Da null a valore una sola volta.
  IF OLD.canale_emissione IS NOT NULL AND NEW.canale_emissione IS DISTINCT FROM OLD.canale_emissione THEN
    RAISE EXCEPTION 'documenti_fattura: canale_emissione gia'' scritto';
  END IF;
  IF NEW.canale_emissione IS NOT NULL AND OLD.canale_emissione IS NULL
     AND (NEW.emesso_il IS NULL OR OLD.stato = 'ANNULLATO') THEN
    RAISE EXCEPTION 'documenti_fattura: canale_emissione si scrive solo con l''emissione';
  END IF;
  IF OLD.emesso_il IS NOT NULL AND NEW.emesso_il IS DISTINCT FROM OLD.emesso_il THEN
    RAISE EXCEPTION 'documenti_fattura: emesso_il gia'' scritto';
  END IF;
  IF OLD.xml IS NOT NULL AND NEW.xml IS DISTINCT FROM OLD.xml THEN
    RAISE EXCEPTION 'documenti_fattura: xml gia'' scritto';
  END IF;
  IF OLD.xml_sha256 IS NOT NULL AND NEW.xml_sha256 IS DISTINCT FROM OLD.xml_sha256 THEN
    RAISE EXCEPTION 'documenti_fattura: xml_sha256 gia'' scritto';
  END IF;
  IF OLD.xml_generato_il IS NOT NULL AND NEW.xml_generato_il IS DISTINCT FROM OLD.xml_generato_il THEN
    RAISE EXCEPTION 'documenti_fattura: xml_generato_il gia'' scritto';
  END IF;
  IF OLD.progressivo_file IS NOT NULL AND NEW.progressivo_file IS DISTINCT FROM OLD.progressivo_file THEN
    RAISE EXCEPTION 'documenti_fattura: progressivo_file gia'' scritto';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE OR REPLACE FUNCTION trasmissioni_sdi_documento_non_annullato() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_stato "stato_documento_fattura";
  v_canale varchar(10);
BEGIN
  SELECT d.stato, d.canale_emissione INTO v_stato, v_canale FROM "documenti_fattura" d
    WHERE d.id = NEW.documento_id AND d.tenant_id = NEW.tenant_id
    FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'documento % non trovato per la trasmissione SDI', NEW.documento_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_stato = 'ANNULLATO' THEN
    RAISE EXCEPTION 'un documento annullato non si invia allo SDI (documento %)', NEW.documento_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.direzione = 'EMESSA' AND v_canale = 'ESTERNO' THEN
    RAISE EXCEPTION 'un documento emesso fuori SDI non si invia allo SDI (documento %)', NEW.documento_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$fn$;
