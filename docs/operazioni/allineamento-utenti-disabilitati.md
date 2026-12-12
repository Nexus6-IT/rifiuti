# Allineamento degli utenti disabilitati (H5)

**NON si esegue mai senza l'approvazione esplicita di Graziano.** Né la verifica né l'applica: la verifica legge tutte le aziende e interroga Keycloak per ogni utente. Chi lancia questo runbook ha prima un «sì» scritto di Graziano, con la data.

## A cosa serve

Fino a questo rilascio la disabilitazione di un utente viveva solo su Keycloak. Con H5 la colonna `users.disabilitato_il` (NULL = abilitato) è la fonte per i destinatari di email e avvisi e per il rifiuto dei token. La migration la crea NULL per tutti: chi era **già disabilitato su Keycloak** prima del rilascio resta «abilitato» nel DB (e riceve ancora avvisi, e la lista utenti lo mostra «Abilitato») finché non si esegue questo allineamento. Su Keycloak non può più fare login, ma **fino all'allineamento il backend non lo sa**: un refresh token già emesso (7 giorni, 30 per il canale campo) continua a rinnovare l'access token e, finché la colonna è NULL, l'API lo accetta. Dopo l'allineamento `/auth/refresh` lo rifiuta e butta il refresh token, e il controllo sui token lo ferma a ogni richiesta: l'allineamento è quindi anche la chiusura delle sessioni residue. Conviene farlo subito dopo il deploy.

Da qui in poi non serve ripeterlo: `setEnabled` tiene allineate colonna e Keycloak.

## Cosa fa

- `--verifica` (default; una sola connessione con `default_transaction_read_only=on` impostato dall'URL a ogni connessione, come il censimento dei FIR: il database stesso rifiuta qualunque scrittura, anche dopo una riconnessione): per ogni utente con `disabilitato_il` NULL legge su Keycloak `enabled`. **Non scrive nulla.** Stampa solo conteggi e (nel rapporto) gli id.
- `--applica` (esplicito; insieme a `--verifica` la CLI si rifiuta con codice 64): per gli utenti disabilitati su Keycloak valorizza `disabilitato_il` con l'ora corrente, **solo se ancora NULL** (idempotente). Tocca soltanto quella colonna: non modifica Keycloak, non cancella i refresh token in Redis (muoiono al primo uso, vedi sopra) e **non revoca** la credenziale di firma CA-RENTRI personale (quella la revoca `setEnabled`; per gli utenti già disabilitati va verificata a parte: se serve, riabilitare e disabilitare di nuovo dall'amministrazione).
- Gli utenti presenti nel DB ma assenti su Keycloak (404) non si toccano: sono elencati nel rapporto (`idAssenti`) per un controllo a mano.

Un errore di rete su un utente lo conta in `errori` e il giro prosegue; il codice di uscita è 1. Rilanciare è sicuro.

## Limiti

L'allineamento non revoca le credenziali CA-RENTRI personali: le revoca solo la disabilitazione dall'app (`setEnabled`). Per un utente allineato che ha ancora una credenziale attiva si ripete la disabilitazione dall'app (riabilita e disabilita di nuovo). In produzione gli utenti da allineare sono 0: nessun codice nuovo.

## Ruolo del database e connessione

`wasteflow_sistema` (la CLI si rifiuta di partire con un altro ruolo). Servono anche `KEYCLOAK_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET` (già nell'ambiente del backend; il service account legge gli utenti). **Password mai sulla riga di comando**: stesso schema di `correzione-riferimenti-parti-fir.md` (file env 600 con `DATABASE_URL`, passato al container per NOME).

```bash
set -a; . /opt/<stack>/correzione.env; set +a
docker compose -p <stack> run --rm -e DATABASE_URL \
  -v /opt/<stack>/correzione:/rapporti \
  backend node dist/cli/allinea-utenti-disabilitati.js --verifica --rapporto=/rapporti/allineamento-verifica.json
```

## Procedura

0. Prima del giro: `install -d -m 700 -o 1001 /opt/<stack>/correzione` (il container scrive come uid 1001). Il rapporto nasce o diventa 600 (la CLI imposta i permessi prima di scrivere, anche su un file preesistente); resta da controllare con `ls -l` dopo il giro.
1. `--verifica` e lettura del rapporto: `daAllineare` è il numero atteso di utenti disabilitati su Keycloak; `assentiSuKeycloak` va guardato a mano; `errori` deve essere 0 (altrimenti rilanciare).
2. Mostrare i conteggi a Graziano.
3. Con il suo sì: `--applica --rapporto=/rapporti/allineamento-applica.json`.
4. Rilanciare `--verifica`: `daAllineare` deve essere 0.
5. Cancellare `correzione.env` a fine intervento. I rapporti si conservano con gli altri dell'intervento, come per `correzione-riferimenti-parti-fir.md`.

Il rapporto contiene solo conteggi e id: nessuna email, nome o codice fiscale.

La CLI si ferma se il file del rapporto esiste già e non è un file regolare, ha più hard link o appartiene a un altro uid (non al 1001). Con `--applica` l'errore arriva DOPO la modifica nel DB (colonna `users.disabilitato_il`; Keycloak è solo letto): usa sempre un nome di file nuovo, in una cartella nuova con permessi 700.

## Nota di rilascio: interruttore delle email (`EMAIL_INVII_SOSPESI`)

Con `EMAIL_INVII_SOSPESI=true` (da `/opt/rifiuti/.env` + `docker compose up -d`, nessuna release) nessuna email esce dal backend. Le email sospese sono **scartate, non rimandate**: i chiamanti le considerano spedite (il riepilogo giornaliero della conservazione segna la chiave del giorno, l'escalation segna l'escalation fatta), quindi allo spegnimento dell'interruttore non ripartono. Restano fuori dall'interruttore le email spedite da Keycloak (reset password, verifica email). Le notifiche in app non cambiano. Default `false`: comportamento invariato.
