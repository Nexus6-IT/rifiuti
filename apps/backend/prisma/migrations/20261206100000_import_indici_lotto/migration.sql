-- Import dal gestionale precedente, seguiti I10 (L4): indici parziali sul lotto di provenienza.
--
-- Cosa fa:
--   1. `SET LOCAL lock_timeout = '5s'`;
--   2. per le 15 tabelle con `lotto_import_id` NULLABLE crea l'indice parziale
--      `<tabella>_tenant_lotto_import_idx` su `(tenant_id, lotto_import_id) WHERE lotto_import_id IS NOT NULL`:
--      firs, waste_movements, giacenze_iniziali, ditte, sedi_ditte, produttori, trasportatori, destinatari,
--      automezzi (I10), addebiti, clienti, contratti_cliente, elenchi_addebiti, righe_addebito,
--      marcatori_addebiti_fatturati. Servono alle ricerche per lotto (annullamento, riconciliazione, sblocco):
--      senza indice ognuna scandisce l'intera tabella dell'azienda. Parziali: le righe non importate (la gran
--      parte) non entrano nell'indice. `archivi_importati` ha `lotto_import_id` NOT NULL e un indice proprio: fuori.
-- Additiva: nessuna colonna, nessun dato, nessuna policy, nessun grant.
--
-- ATTENZIONE: `CREATE INDEX` prende un lock che blocca le scritture sulla tabella per la durata della
-- costruzione. Su `firs` e `waste_movements` (le piu' grandi) lanciare `migrate deploy` FUORI dalle ore di
-- carico. Il `lock_timeout` di 5 secondi fa fallire la migration invece di accodare le scritture dietro
-- un lock lungo: in tal caso si rilancia piu' tardi.
--
-- Ripristino a mano (nessun effetto sui dati):
--   DROP INDEX <tabella>_tenant_lotto_import_idx;   -- per ciascuna delle 15 tabelle
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261206100000_import_indici_lotto';
-- Ripristino da migration fallita (P3009): transazionale, nessun indice resta a meta'. Se l'ultimo indice
-- (`marcatori_addebiti_fatturati_tenant_lotto_import_idx`) non esiste:
-- `npx prisma migrate resolve --rolled-back 20261206100000_import_indici_lotto`, poi si rilancia.

SET LOCAL lock_timeout = '5s';

DO $migrazione$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'firs', 'waste_movements', 'giacenze_iniziali', 'ditte', 'sedi_ditte', 'produttori', 'trasportatori',
    'destinatari', 'automezzi', 'addebiti', 'clienti', 'contratti_cliente', 'elenchi_addebiti',
    'righe_addebito', 'marcatori_addebiti_fatturati'
  ]
  LOOP
    EXECUTE format(
      'CREATE INDEX %I ON %I ("tenant_id", "lotto_import_id") WHERE "lotto_import_id" IS NOT NULL',
      t || '_tenant_lotto_import_idx', t);
  END LOOP;
END
$migrazione$;
