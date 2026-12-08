-- xFIR: riscarico dall'ente dopo una sorgente alterata (conservazione a norma, G2 della pila 7).
--
-- Perche': il pacchetto di conservazione di un FIR punta a una riga di `fir_xfir_rentri` e ne ricontrolla l'impronta.
-- Se i byte di quella riga vengono alterati, il pacchetto va in ANNULLATO (SORGENTE_ALTERATA) e la preparazione salta il
-- FIR per sempre (SHA_NON_CORRISPONDE): scaricare di nuovo lo stesso xFIR dall'ente ha lo STESSO hash della riga
-- alterata, quindi l'unico `(fir_id, tenant_id, sha256)` impediva di archiviarlo. Le sorgenti sono immutabili: la riga
-- alterata non si corregge, si archivia accanto una riga NUOVA con gli stessi byte che l'ente restituisce.
--
-- Cosa fa: aggiunge `riscarico SMALLINT NOT NULL DEFAULT 0` (0 = prima copia di quell'hash, n = n-esimo riscarico dopo
-- un'alterazione) e porta l'unico a `(fir_id, tenant_id, sha256, riscarico)`. Le righe esistenti ricevono 0 e non
-- cambiano altro: nessun dato riscritto. Il nome dell'indice resta `fir_xfir_rentri_sha256_key` (lo schema Prisma lo
-- dichiara con `map`). L'origine di un riscarico resta `MANUALE` (lo chiede l'ADMIN): il marcatore e' `riscarico > 0`.
-- Audit: ogni riscarico lascia un evento sul pacchetto. Il CHECK dei tipi di evento
-- (`eventi_pacchetto_conservazione_tipo_check`, creato da 20261208100000, gia' applicata altrove e quindi NON toccata)
-- si ricrea con il tipo in piu' `XFIR_RISCARICATO`: DROP e ADD per nome nella stessa transazione. Gli eventi esistenti
-- hanno tutti tipi gia' ammessi, quindi la ricreazione non puo' fallire.
-- Nessuna tabella nuova, nessun trigger toccato: RLS e GRANT delle tabelle restano quelli di 20261204100000 e
-- 20261208100000 (gli eventi restano di solo inserimento).
-- Additiva: il vecchio unico e' un sottoinsieme del nuovo, quindi nulla che oggi sia ammesso diventa rifiutato.
--
-- Rollback (a mano, solo se nessuna riga ha `riscarico > 0`; altrimenti il vecchio unico fallirebbe sui doppioni):
--   SELECT count(*) FROM fir_xfir_rentri WHERE riscarico > 0;   -- deve dare 0
--   DROP INDEX "fir_xfir_rentri_sha256_key";
--   CREATE UNIQUE INDEX "fir_xfir_rentri_sha256_key" ON "fir_xfir_rentri"("fir_id", "tenant_id", "sha256");
--   ALTER TABLE "fir_xfir_rentri" DROP COLUMN "riscarico";
--   -- eventi: prima controllare che nessun evento usi il tipo nuovo (gli eventi non si cancellano: se ce ne sono,
--   -- il rollback del CHECK fallirebbe e vanno tenuti):
--   SELECT count(*) FROM eventi_pacchetto_conservazione WHERE tipo = 'XFIR_RISCARICATO';   -- deve dare 0
--   ALTER TABLE "eventi_pacchetto_conservazione" DROP CONSTRAINT "eventi_pacchetto_conservazione_tipo_check";
--   ALTER TABLE "eventi_pacchetto_conservazione" ADD CONSTRAINT "eventi_pacchetto_conservazione_tipo_check"
--     CHECK ("tipo" IN ('CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
--       'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
--       'RIPROVATO', 'NOTIFICATO', 'ANNULLATO'));
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261210100000_xfir_riscarico';

SET LOCAL lock_timeout = '5s';

ALTER TABLE "fir_xfir_rentri" ADD COLUMN "riscarico" SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE "fir_xfir_rentri" ADD CONSTRAINT "fir_xfir_rentri_riscarico_check" CHECK ("riscarico" >= 0);

DROP INDEX "fir_xfir_rentri_sha256_key";
CREATE UNIQUE INDEX "fir_xfir_rentri_sha256_key" ON "fir_xfir_rentri"("fir_id", "tenant_id", "sha256", "riscarico");

ALTER TABLE "eventi_pacchetto_conservazione" DROP CONSTRAINT "eventi_pacchetto_conservazione_tipo_check";
ALTER TABLE "eventi_pacchetto_conservazione" ADD CONSTRAINT "eventi_pacchetto_conservazione_tipo_check"
  CHECK ("tipo" IN (
    'CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
    'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
    'RIPROVATO', 'NOTIFICATO', 'ANNULLATO', 'XFIR_RISCARICATO'));
