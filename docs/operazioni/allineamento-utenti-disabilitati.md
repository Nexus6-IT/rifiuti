# Allineamento degli utenti disabilitati (H5)

**NON si esegue mai senza l'approvazione esplicita di Graziano.** Né la verifica né l'applica: la verifica legge tutte le aziende e interroga Keycloak per ogni utente. Chi lancia questo runbook ha prima un «sì» scritto di Graziano, con la data.

## A cosa serve

Fino a questo rilascio la disabilitazione di un utente viveva solo su Keycloak. Con H5 la colonna `users.disabilitato_il` (NULL = abilitato) è la fonte per i destinatari di email e avvisi e per il rifiuto dei token. La migration la crea NULL per tutti: chi era **già disabilitato su Keycloak** prima del rilascio resta «abilitato» nel DB (e riceve ancora avvisi, e la lista utenti lo mostra «Abilitato») finché non si esegue questo allineamento. Non è urgente per la sicurezza (su Keycloak non può comunque accedere), ma conviene farlo subito dopo il deploy.

Da qui in poi non serve ripeterlo: `setEnabled` tiene allineate colonna e Keycloak.

## Cosa fa

- `--verifica` (default): per ogni utente con `disabilitato_il` NULL legge su Keycloak `enabled`. **Non scrive nulla.** Stampa solo conteggi e (nel rapporto) gli id.
- `--applica` (esplicito): per gli utenti disabilitati su Keycloak valorizza `disabilitato_il` con l'ora corrente, **solo se ancora NULL** (idempotente). Tocca soltanto quella colonna: non modifica Keycloak e **non revoca** la credenziale di firma CA-RENTRI personale (quella la revoca `setEnabled`; per gli utenti già disabilitati va verificata a parte: se serve, riabilitare e disabilitare di nuovo dall'amministrazione).
- Gli utenti presenti nel DB ma assenti su Keycloak (404) non si toccano: sono elencati nel rapporto (`idAssenti`) per un controllo a mano.

Un errore di rete su un utente lo conta in `errori` e il giro prosegue; il codice di uscita è 1. Rilanciare è sicuro.

## Ruolo del database e connessione

`wasteflow_sistema` (la CLI si rifiuta di partire con un altro ruolo). Servono anche `KEYCLOAK_URL`, `KEYCLOAK_REALM`, `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET` (già nell'ambiente del backend; il service account legge gli utenti). **Password mai sulla riga di comando**: stesso schema di `correzione-riferimenti-parti-fir.md` (file env 600 con `DATABASE_URL`, passato al container per NOME).

```bash
set -a; . /opt/<stack>/correzione.env; set +a
docker compose -p <stack> run --rm -e DATABASE_URL \
  -v /opt/<stack>/correzione:/rapporti \
  backend node dist/cli/allinea-utenti-disabilitati.js --verifica --rapporto=/rapporti/allineamento-verifica.json
```

## Procedura

1. `--verifica` e lettura del rapporto: `daAllineare` è il numero atteso di utenti disabilitati su Keycloak; `assentiSuKeycloak` va guardato a mano; `errori` deve essere 0 (altrimenti rilanciare).
2. Mostrare i conteggi a Graziano.
3. Con il suo sì: `--applica --rapporto=/rapporti/allineamento-applica.json`.
4. Rilanciare `--verifica`: `daAllineare` deve essere 0.
5. Cancellare `correzione.env` e il rapporto a fine intervento.

Il rapporto contiene solo conteggi e id: nessuna email, nome o codice fiscale.
