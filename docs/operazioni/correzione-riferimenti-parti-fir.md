# Correzione dei riferimenti sporchi delle parti dei FIR (G9)

**NON si esegue mai senza l'approvazione esplicita di Graziano.** Né la verifica né, tanto meno, l'applica: la verifica legge tutte le aziende. Chi lancia questo runbook ha prima un «sì» scritto di Graziano, con la data.

## A cosa serve

Fino alla pila 6 un FIR senza riferimento al registro (importato, o creato con la parte propria) salvava in `producer_id`, `carrier_id` o `receiver_id` l'id dell'azienda o di un utente. Quei FIR hanno un riferimento non vuoto che non punta a nessuna anagrafica: in dettaglio il pulsante «Collega all'anagrafica» non compare (la parte risulta già collegata) finché il riferimento non viene azzerato. Lo script li azzera e, dove la corrispondenza è piena e unica, li ricollega. Lo snapshot firmato del FIR non cambia mai.

Per questo conviene eseguirlo subito dopo il deploy della funzione.

## Cosa fa, riga per riga

Ogni riga sporca (un FIR e un ruolo) si corregge in UNA transazione:

1. azzera il riferimento sotto lock (`FOR NO KEY UPDATE`), `versione + 1`, audit `FIR_RIFERIMENTO_PARTE_AZZERATO` con il valore precedente;
2. se UNA SOLA anagrafica del ruolo coincide in pieno (ogni identificativo presente nello snapshot, e la sede se indicata), la ricollega con la regola dell'azione, audit `FIR_PARTE_COLLEGATA_ANAGRAFICA`. Con zero candidate, o con una corrispondenza parziale (per esempio una partita IVA di Gruppo IVA con codici fiscali diversi), resta NULL: lo decide l'utente dal dettaglio del FIR.

Un errore su una riga annulla quella riga per intero (azzeramento compreso), la registra con il solo codice e il giro prosegue. La riga riappare alla esecuzione successiva. Il rapporto si scrive sempre.

**I FIR annullati (in locale o all'ente) non si toccano** (esito `SALTATO_ANNULLATO`): sono documenti chiusi e nessun lettore usa il loro riferimento. Restano quindi nel censimento C.2 anche dopo l'applica: è atteso.

## Ruolo del database

`wasteflow_sistema`, sia in verifica sia in applica. Vede tutte le aziende (`BYPASSRLS`) e ha `SELECT/INSERT/UPDATE`. Mai il superuser, mai `wasteflow_app` (con la RLS e senza azienda vede 0 righe: il censimento sembrerebbe pulito; lo script lo rileva e si ferma). La CLI si rifiuta di partire con un ruolo diverso. Con questo ruolo la RLS non protegge le scritture: restano i filtri espliciti su `tenant_id` di ogni query.

## Dove si lancia

L'immagine di produzione contiene solo `dist` e non ha `ts-node`: si lancia la CLI compilata, come quella della migrazione.

**La password non va MAI sulla riga di comando** (resterebbe in `ps`, nella history e nei log). La connessione sta in un file env dedicato, creato una volta con permessi 600:

```bash
# /opt/<stack>/correzione.env  (chmod 600, proprietario root; contiene SOLO questa riga)
DATABASE_URL=postgresql://wasteflow_sistema:<password da DB_SISTEMA_PASSWORD del .env dello stack>@<host-db>:5432/<db>?schema=public
```

Si carica nell'ambiente della shell e si passa al container per NOME (senza valore), cosi' non compare negli argomenti:

```bash
set -a; . /opt/<stack>/correzione.env; set +a
docker compose -p <stack> run --rm -e DATABASE_URL \
  -v /opt/<stack>/correzione:/rapporti \
  backend node dist/cli/correggi-riferimenti-parti-fir.js --verifica --rapporto=/rapporti/verifica.json
unset DATABASE_URL
```

Alternativa: un `.pgpass` (chmod 600) nel container o sul host per `wasteflow_sistema`, e una `DATABASE_URL` senza password. A fine intervento si cancella `correzione.env`.

## Censimento in sola lettura

Per sapere SOLO quanti sono i riferimenti sporchi (nessun id, nessuna scrittura) si lancia la verifica col riepilogo:

```bash
set -a; . /opt/<stack>/correzione.env; set +a
docker compose -p <stack> run --rm -e DATABASE_URL \
  -v /opt/<stack>/correzione:/rapporti \
  backend node dist/cli/correggi-riferimenti-parti-fir.js --verifica --riepilogo --rapporto=/rapporti/riepilogo.json
unset DATABASE_URL
```

- **Sola lettura garantita dal database.** In verifica la CLI apre la connessione con `default_transaction_read_only=on` (opzione di avvio di ogni connessione del pool) e, prima di partire, controlla `SHOW transaction_read_only` = `on`: se non lo e', si ferma con codice 64. Un UPDATE, INSERT o DELETE sul percorso di verifica fallisce con l'errore 25006 anche se il ruolo (`wasteflow_sistema`) potrebbe scrivere. Lo provano `censimento-sola-lettura.postgres.spec.ts` e la sua variante col percorso che tenta di scrivere. Limite: e' un default di sessione, un `SET TRANSACTION READ WRITE` esplicito lo scavalcherebbe; nessun codice del percorso lo contiene.
- **`--riepilogo`** (solo con la verifica; con `--applica` e' rifiutato) stampa un JSON di soli conteggi: FIR totali, aziende totali e aziende con righe sporche, righe sporche, errori, e le suddivisioni per ruolo, per esito e per ruolo+esito. Nessun id di azienda, FIR, anagrafica o riferimento, ne' a video ne' nel file indicato da `--rapporto`: e' adatto a essere incollato in un messaggio a Graziano.
- **Chi lo lancia:** il coordinatore, solo dopo il deploy della funzione e con il «sì» scritto di Graziano (data inclusa). Il file env (con la password, mai sulla riga di comando) e' quello descritto in «Dove si lancia».
- **Dove finisce il rapporto:** `/opt/<stack>/correzione/riepilogo.json`, sul host. Il container scrive come uid 1001: prima del giro crea la cartella con `install -d -m 700 -o 1001 /opt/<stack>/correzione`. Il file è sempre a permessi 600 (la CLI li imposta prima di scrivere, anche se il file esisteva già con altri permessi, e rifiuta un symlink): dopo il giro controlla comunque con `ls -l /opt/<stack>/correzione/` e, per eventuali `.csv` prodotti a parte, `chmod 600`. Si conserva con gli altri rapporti dell'intervento. L'applica resta una decisione separata.

  **Il nome del file del rapporto:** la CLI si ferma se il file esiste già e non è un file regolare, ha più hard link o appartiene a un altro uid (non al 1001). Con `--applica` l'errore arriva DOPO la modifica del DB: usa sempre un nome di file nuovo, in una cartella nuova con permessi 700.

## Procedura

1. **Approvazione** scritta di Graziano.
2. **Verifica** (`--verifica`, il default): nessuna scrittura. Legge il rapporto: `sporche`, il riepilogo degli esiti (`DA_AZZERARE_E_RICOLLEGARE`, `DA_AZZERARE_SOLO`, `SALTATO_ANNULLATO`). Se `sporche` è 0 e il controllo di plausibilità non ha fermato nulla, non c'è altro da fare.
3. **Backup obbligatorio** delle righe che si toccheranno, PRIMA di `--applica`:
   ```sql
   \copy (SELECT id, tenant_id, versione, status, producer_id, carrier_id, receiver_id, updated_at
            FROM firs
           WHERE id IN (<id FIR del rapporto di verifica, esclusi i SALTATO_ANNULLATO>))
     TO '/rapporti/firs-prima.csv' CSV HEADER
   ```
   In alternativa un `pg_dump -Fc -t firs` dell'intero database prima dell'applica.
4. **Applica**: stesso comando con `--applica --backup=/rapporti/firs-prima.csv --rapporto=/rapporti/applica.json`. La CLI **rifiuta `--applica` senza `--backup=<file>`** e se il file non esiste, non è un file o è vuoto (codice 64): è un freno contro la dimenticanza. Non può sapere se il file contiene le righe giuste: quel controllo è tuo (apri il CSV e confronta il numero di righe con il rapporto di verifica). Codice di uscita 0 se tutto bene, 1 se almeno una riga è in errore (esito `ERRORE`, col solo codice).
5. **Controlli dopo**: rilanciare `--verifica` (le righe in `ERRORE` riappaiono; gli annullati restano) e il censimento C.2 (`docs`/report della pila 6, parte C): 0 righe tranne i soli annullati. Controllare a campione due FIR in dettaglio: la parte ricollegata mostra l'anagrafica, le altre mostrano «Collega all'anagrafica».
6. Conservare i rapporti e il CSV del punto 3.

## Come si annulla

Ogni correzione ha un audit (`activity_logs`, `FIR_RIFERIMENTO_PARTE_AZZERATO` col `riferimentoPrecedente`, e `FIR_PARTE_COLLEGATA_ANAGRAFICA`). Il valore precedente di ogni riga sta anche nel rapporto e nel CSV del backup. Per annullare, per i soli FIR coinvolti:

```sql
BEGIN;
UPDATE firs f SET producer_id = b.producer_id, carrier_id = b.carrier_id, receiver_id = b.receiver_id,
                  versione = f.versione + 1, updated_at = now()
  FROM firs_prima b WHERE b.id = f.id;   -- firs_prima = il CSV del backup caricato in una tabella temporanea
COMMIT;
```

Si ripristina solo il riferimento: nient'altro è stato modificato. Un ripristino ripristina anche i riferimenti sporchi: va fatto solo se la correzione ha prodotto un danno, non per «tornare com'era».

## Limiti noti

- Il link «Censisci» del dettaglio apre il dialog dell'anagrafica già compilato con ragione sociale, partita IVA e codice fiscale della parte. L'indirizzo del FIR è testo libero e il form ha campi separati (via, civico, CAP, comune, provincia): per non inserire dati spezzati male, il dialog lo mostra solo come testo di riferimento sopra i campi della sede ("Indirizzo indicato nel FIR") e i campi restano vuoti, da compilare a mano.
- Il censimento conta anche i riferimenti sporchi di FIR annullati, che lo script non tocca.
