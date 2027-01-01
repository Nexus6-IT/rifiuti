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
| `TRASMESSO_RENTRI` | ha un legame con RENTRI | no |
| `ANNULLATO` | annullato in locale o all'ente | no |
| `GIA_COMPILATO` | compilato da altri durante il giro | no |
| `NON_ELABORATO` | giro interrotto prima di questo FIR: rilanciare | no |
| `ERRORE` | la transazione di quel FIR e' annullata: rilanciare e controllare | no |

I FIR non compilati vanno classificati o lasciati tali con una decisione dell'azienda.

## Procedura

Ruolo del database: quello applicativo (`wasteflow_app`, la `DATABASE_URL` del backend), con RLS. La CLI
rifiuta un ruolo che la aggira. Un'azienda alla volta; un pacchetto (anno) alla volta.

1. Approvazione scritta di Graziano.
2. Backup del database (`pg_dump -Fc`) prima di applicare.
3. Verifica, senza scritture (e' il default):
   ```bash
   install -d -m 700 -o 1001 /opt/<stack>/correzione
   docker compose -p <stack> run --rm \
     -v <cartella>:/pacchetto:ro -v /opt/<stack>/correzione:/rapporti \
     backend node dist/cli/migrazione-completa-codici-fir.js \
     --tenant <uuid> --pacchetto /pacchetto/WW<ditta><anno> --rapporto /rapporti/codici-verifica.json
   ```
4. Controllare il rapporto (numero dei FIR, id, esito, codice).
5. Applica: stesso comando con `--applica` e un nome di rapporto NUOVO (`--rapporto` e' obbligatorio).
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

I FIR toccati sono quelli `COMPILATO` del rapporto (e dell'audit): prima avevano il codice vuoto.

```sql
UPDATE firs SET waste_operation_code = NULL, versione = versione + 1, updated_at = now()
 WHERE tenant_id = '<uuid azienda>' AND id IN (<id COMPILATO>);
```

## Dopo

Cruscotto ed ESG leggono il codice al momento. Estratti o dichiarazioni gia' generati con «Non
classificato» non cambiano: vanno rigenerati se servono.
