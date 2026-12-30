-- Provenienza della registrazione di una copia cartacea caricata (`fir_copie_cartacee_rentri`, pila 20).
--
-- `provenienza` dice come sappiamo che la copia presso l'ente e' quella del file di cui la riga porta l'impronta:
--   * `ESITO_INVIO`: lo ha confermato l'esito del NOSTRO invio;
--   * `ELENCO_ENTE`: la copia e' stata adottata dall'elenco dell'ente, che non espone ne' nome ne' impronta del file:
--     potrebbe essere un altro file (caricato dal portale). La scansione salvata in continuita' non si cancella;
--   * NULL: righe precedenti a questa migration, copie ricevute e invii senza esito: vale come non confermata.
--
-- Una sola colonna NULLABLE senza default, nessun backfill, nessuna riga toccata. Il CHECK nasce NOT VALID: vale per le
-- scritture nuove e non scandisce la tabella (le righe esistenti hanno NULL, che lo rispetta).
--
-- ROLLBACK (a mano, dopo aver ritirato il codice che la legge; si perde solo la provenienza):
--   ALTER TABLE fir_copie_cartacee_rentri DROP COLUMN provenienza;
--   DELETE FROM _prisma_migrations WHERE migration_name = '20261228130000_copie_cartacee_provenienza';

SET LOCAL lock_timeout = '5s';

ALTER TABLE "fir_copie_cartacee_rentri" ADD COLUMN "provenienza" VARCHAR(20);
ALTER TABLE "fir_copie_cartacee_rentri" ADD CONSTRAINT "fir_copie_cartacee_rentri_provenienza_valida"
  CHECK ("provenienza" IS NULL OR "provenienza" IN ('ESITO_INVIO', 'ELENCO_ENTE')) NOT VALID;
