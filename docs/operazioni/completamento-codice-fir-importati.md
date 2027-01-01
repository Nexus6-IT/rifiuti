# Completamento del codice R/D dei FIR importati

**Non si esegue su dati veri senza l'approvazione scritta di Graziano.**

## A cosa serve

Gli import eseguiti prima della correzione `85143bef` non salvavano il codice R/D (`MODA`) nei FIR:
restano «Non classificato» in cruscotto ed ESG. La CLI riempie il codice vuoto prendendolo dal
pacchetto di import. Non lo deduce da nient'altro.

## Fonte: il pacchetto rigenerato

I pacchetti prodotti prima della correzione non contengono `codiceOperazione`. Sulla workstation, con il
codice di oggi, dallo STESSO staging (e con la mappa della stessa azienda):

```bash
npm run migrazione:prepara -- <cartella staging> --mappa mappa-import.json --destinazione <cartella pacchetti>
```

Poi si trasferisce cifrato al server come in `docs/migrazione/README.md`, e si cancella a fine intervento.
Senza lo staging (o il `.bak` da cui rifarlo) il codice non e' ricavabile: non si inventa.

## Cosa tocca

Solo FIR con `import_source = 'LEGACY'` dell'azienda indicata e codice vuoto. Per ognuno, in una
transazione: `waste_operation_code`, `versione + 1`, `updated_at`, audit
`FIR_CODICE_OPERAZIONE_COMPLETATO`. Nient'altro. Lo stato `COMPLETED` non e' un impedimento.
Rieseguirla non cambia cio' che ha gia' fatto.

| Esito | Significato | Si tocca |
|---|---|---|
| `DA_COMPILARE` / `COMPILATO` | codice presente nel pacchetto | si (con `--applica`) |
| `CODICE_NON_RICAVABILE` | `MODA` assente o non riconosciuta nell'origine | no |
| `NON_NEL_PACCHETTO` | chiave legacy assente (pacchetto di un altro anno o ditta) | no |
| `DISCORDANTE` | numero o recupero/smaltimento diversi dal pacchetto | no |
| `FIRMATO` | ha firme: il loro hash descrive il documento com'era | no |
| `TRASMESSO_RENTRI` | ha un legame con RENTRI: numero (anche solo proposto), stato, transazione, sincronizzazione, trasbordo, o righe in vidimazione, log, eventi, firme remote, allegati, xFIR, copie, trasmissioni, destinatari successivi | no |
| `ANNULLATO` | annullato in locale o all'ente | no |
| `GIA_COMPILATO` | compilato da altri durante il giro | no |
| `NON_ELABORATO` | giro interrotto prima di questo FIR: rilanciare | no |
| `ERRORE` | la transazione di quel FIR e' fallita; `causa` = codice Prisma/SQLSTATE. Se la connessione cade durante il COMMIT il FIR puo' essere stato scritto lo stesso: controllare l'audit. Se il database non risponde il giro si ferma (`INTERROTTO`) | no |

I FIR non compilati vanno classificati o lasciati tali con una decisione dell'azienda.

## Procedura

Ruolo del database: quello applicativo (`wasteflow_app`, la `DATABASE_URL` del backend), con RLS. La CLI
rifiuta un ruolo che la aggira. Un'azienda alla volta; un pacchetto (anno) alla volta.

1. Approvazione scritta di Graziano.
2. Backup del database (`pg_dump -Fc`) prima di applicare.
   Eseguire `--applica` e l'annullamento ad attività ferma per l'azienda: nessun invio a RENTRI, nessun
   caricamento di copie cartacee e nessun `ricollega-copie-cartacee` in corso. Meglio prima dello sblocco del lotto.
3. Verifica, senza scritture (e' il default):
   ```bash
   install -d -m 700 -o 1001 /opt/<stack>/correzione
   docker compose -p <stack> run --rm \
     -v <cartella>:/pacchetto:ro -v /opt/<stack>/correzione:/rapporti \
     backend node dist/cli/migrazione-completa-codici-fir.js \
     --tenant <uuid> --pacchetto /pacchetto/WW<ditta><anno> --rapporto /rapporti/codici-verifica.json
   ```
4. Controllare il rapporto (numero dei FIR, id, esito, codice).
5. Applica: stesso comando con `--applica` e un nome di rapporto NUOVO (`--rapporto` e' obbligatorio;
   se il file o `<rapporto>.piano` esistono gia' la CLI esce con 64, anche rilanciando un giro interrotto).
   Prima di scrivere, la CLI salva l'elenco di cio' che cambia (FIR, `valorePrecedente`, `valoreNuovo`) nel
   rapporto e in `<rapporto>.piano`; se non ci riesce esce con 64 senza modificare nulla. A fine giro, o su
   SIGINT/SIGTERM/SIGHUP, il rapporto dice cosa e' stato applicato (`stato`: `COMPLETATO` o `INTERROTTO`).
   Se resta `IN_CORSO` (processo ucciso) o la scrittura finale fallisce, fa fede l'audit:
   ```sql
   BEGIN;
   SELECT set_config('app.tenant_id', '<uuid azienda>', true);
   SELECT fir_id, created_at, metadata FROM activity_logs
    WHERE tenant_id = '<uuid azienda>' AND action = 'FIR_CODICE_OPERAZIONE_COMPLETATO';
   ROLLBACK;
   ```
6. Rilanciare la verifica: restano solo i FIR che non si possono compilare.

Codici di uscita: 0 ok; 1 almeno un `ERRORE`, giro interrotto o rapporto finale non scritto; 2 pacchetto
rifiutato; 64 uso o ruolo errato, o rapporto non scrivibile (nulla di modificato).

## Come si annulla

Solo con l'approvazione scritta di Graziano. Gli id sono quelli `COMPILATO` del rapporto (o dell'audit). Si
azzera il codice soltanto se il FIR e' di quell'azienda, ha ancora il valore scritto dalla CLI e nel
frattempo non e' stato firmato ne' legato a RENTRI. Col ruolo applicativo, in `psql`:

```sql
BEGIN;
-- senza l'azienda attiva la RLS fa aggiornare 0 righe
SELECT set_config('app.tenant_id', '<uuid azienda>', true);
-- prima il lock, in un'istruzione a se': cosi' l'UPDATE vede le firme chiuse durante l'attesa
SELECT id FROM firs WHERE tenant_id = '<uuid azienda>' AND id IN (<id COMPILATO>) FOR NO KEY UPDATE;
WITH annullati AS (
UPDATE firs f SET waste_operation_code = NULL, versione = f.versione + 1, updated_at = now()
  FROM activity_logs a
 WHERE a.tenant_id = f.tenant_id AND a.fir_id = f.id
   AND a.action = 'FIR_CODICE_OPERAZIONE_COMPLETATO'
   AND f.tenant_id = '<uuid azienda>' AND f.id IN (<id COMPILATO>)
   AND f.waste_operation_code = a.metadata->>'codice'
   AND NOT EXISTS (SELECT 1 FROM fir_signatures s WHERE s.fir_id = f.id)
   AND f.rentri_numero_fir IS NULL AND f.rentri_numero_fir_proposto IS NULL
   AND f.rentri_stato_formulario IS NULL AND f.rentri_sync_status = 'PENDING'
   AND f.rentri_transazione_id IS NULL AND f.rentri_transazione_in_attesa IS NULL
   AND f.rentri_trasbordo_origine_fir_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM firs x WHERE x.rentri_trasbordo_origine_fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM rentri_numeri_vidimati x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM rentri_sync_logs x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_allegati_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_sessioni_firma_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_eventi_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_destinatari_successivi x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_xfir_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_copie_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_trasmissioni_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM fir_copie_cartacee_rentri x WHERE x.fir_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM rentri_copie_cartacee_differite x WHERE x.fir_id = f.id)
 RETURNING f.id, f.tenant_id, a.metadata->>'codice' AS codice
)
INSERT INTO activity_logs (tenant_id, fir_id, action, description, metadata)
SELECT tenant_id, id, 'FIR_CODICE_OPERAZIONE_ANNULLATO', 'Annullato il completamento del codice R/D del FIR importato',
       jsonb_build_object('codiceRimosso', codice)
  FROM annullati;
```

Controllare il numero di righe; solo se è quello atteso confermare, altrimenti `ROLLBACK;`:

```sql
COMMIT;
```

Ogni FIR annullato ha la sua riga di audit `FIR_CODICE_OPERAZIONE_ANNULLATO`. Prima di `COMMIT` controllare
il numero di righe di `INSERT 0 N`: `N` deve essere quello atteso. Quelle in meno sono
FIR cambiati nel frattempo, che si lasciano come sono. Se il numero non torna, `ROLLBACK`.

## Dopo

Cruscotto ed ESG leggono il codice al momento. Estratti o dichiarazioni gia' generati con «Non
classificato» non cambiano: vanno rigenerati se servono.
