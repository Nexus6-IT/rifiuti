# Runbook conservazione: pilota e operatività

Versamento dei documenti al conservatore scelto dall'azienda (piano conservazione, pezzo C11). Questo
documento serve a chi accende, tiene d'occhio e spegne il versamento per le aziende pilota. WasteFlow
**prepara e invia i pacchetti** al conservatore con cui il cliente ha il contratto, con le credenziali del
cliente: la conservazione a norma la fa il conservatore, non WasteFlow. Per questo nelle schermate non si
scrive mai che WasteFlow «conserva a norma».

Oggi l'unico conservatore selezionabile è `fake` (solo collaudo: è rifiutato con `NODE_ENV=production`).
L'adattatore reale (Aruba DocFly) non esiste ancora: finché non c'è, in produzione nessuna azienda è
configurabile e nessun pacchetto parte. Il COME che segue vale per quando l'adattatore ci sarà.

**Regola:** l'accensione di `CONSERVAZIONE_VERSAMENTI_ATTIVI` e di `versamento_attivo` in produzione si fa
solo su decisione di Graziano. Qui sotto c'è il COME, non il QUANDO.

## 1. Le leve, dalla più larga alla più stretta

| Leva                                   | Dove                                                                                                                                     | Default                                   | Cosa blocca                                                                                                                                                                                                                               |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONSERVAZIONE_VERSAMENTI_ATTIVI`      | variabile d'ambiente del backend                                                                                                         | spento (vale solo il testo esatto `true`) | Tutti i versamenti di tutte le aziende: il job non prenota e non chiama il conservatore. Preparazione, «Prepara ora», riconciliazione (lettura presso il conservatore) e avvisi proseguono. Nessuna rotta risponde 409 per questo motivo. |
| Modulo `conservazione`                 | modulo AGGIUNTIVO A PAGAMENTO: in nessun piano, nemmeno ENTERPRISE; si accende per azienda dall'amministrazione aziende (`featureFlags`) | assente                                   | Rotte, job di preparazione e di versamento, avvisi e sonda ignorano l'azienda. La riconciliazione continua per i pacchetti già `VERSATO` o `INCERTO`: chiude ciò che è già partito.                                                       |
| `versamento_attivo`                    | `PATCH /conservazione/configurazione/versamento-attivo` (ADMIN)                                                                          | spento                                    | Preparazione e versamento di quella sola azienda. Si accende solo con verifica riuscita, checklist completa, classe documentale per ogni tipo attivo e data di inizio.                                                                    |
| `tipi_attivi` (REGISTRO, FIR, FATTURA) | `PUT /conservazione/configurazione` (ADMIN)                                                                                              | nessuno                                   | I documenti di un tipo. Togliere un tipo annulla i suoi pacchetti `DA_VERSARE` (motivo `TIPO_DISATTIVATO`).                                                                                                                               |

Una trappola: `CONSERVAZIONE_VERSAMENTI_ATTIVI=1`, `TRUE` o ` true` (con lo spazio) **non** accendono. È
voluto: un errore di battitura non deve far partire documenti legali. Il valore si legge a ogni giro del
job, ma una variabile d'ambiente cambia solo con un riavvio del backend.

## 2. Onboarding di una nuova azienda

Precondizioni fuori dal software, che l'amministratore spunta a mano dalla pagina «Conservazione:
configurazione» (ognuna con data e utente) e che il versamento esige tutte:

| Passo                            | Che cosa significa                                                    |
| -------------------------------- | --------------------------------------------------------------------- |
| `CONTRATTO_CONSERVATORE`         | il cliente ha firmato il contratto con il conservatore                |
| `ATTO_NOMINA_RESPONSABILE`       | atto di nomina o delega del responsabile della conservazione, firmato |
| `CLASSI_DOCUMENTALI_CONFIGURATE` | le classi documentali esistono presso il conservatore                 |
| `DPA_ACCETTATO`                  | l'accordo sul trattamento dei dati di WasteFlow è stato accettato     |

Procedura:

1. Abilitare il modulo `conservazione` per l'azienda: è un modulo aggiuntivo a pagamento, **non** incluso in nessun piano (nemmeno ENTERPRISE). Da amministrazione aziende, modifica moduli dell'azienda, spuntare «Versamento al conservatore» (si salva in `featureFlags`). Senza, rotte, job, avvisi e sonda ignorano l'azienda e la voce di menu non compare.
2. Con la chiave di cifratura già impostata sul server (sezione 3): `PUT /conservazione/configurazione` con
   conservatore, ambiente `TEST`, archivio presso il conservatore, credenziali (obbligatorie alla creazione,
   non tornano più in nessuna risposta), tipi attivi, **classe documentale per ogni tipo attivo**,
   responsabile (nome e ruolo), `dataInizio` e `versione: 0`.
   - `dataInizio` va dall'inizio dell'anno in corso a oggi (fuso `Europe/Rome`): decide da quando si versa.
     Senza, l'interruttore non si accende (422 `DATA_INIZIO_OBBLIGATORIA`).
   - La pagina web può creare la prima configurazione, ma con il frontend di produzione offre solo
     l'adattatore reale: finché non esiste, la prima creazione si fa via API.
3. `POST /conservazione/configurazione/verifica`: prova credenziali e archivio senza versare nulla.
4. Spuntare i quattro passi della checklist (dalla pagina web o con `PUT` e `onboarding`).
5. Un giro in `TEST` con documenti di prova: `PATCH .../versamento-attivo` con `attivo: true`, poi
   «Prepara ora» dalla pagina «Pacchetti di conservazione» e controllo che i pacchetti arrivino a
   `Conservato` con il rapporto scaricabile.
6. Passare l'ambiente a `PRODUZIONE` (`PUT /conservazione/configurazione`). Questo:
   - azzera la verifica e spegne `versamento_attivo`;
   - **annulla** i pacchetti `DA_VERSARE` dell'ambiente `TEST` (motivo `CAMBIO_AMBIENTE`), che non
     partiranno mai in produzione;
   - lascia dov'erano i pacchetti già versati, incerti o rifiutati in `TEST`: restano visibili con
     l'ambiente «Test» e non bloccano la produzione (un documento già conservato in `TEST` si versa di
     nuovo in `PRODUZIONE`, ripartendo dalla versione 1).
7. Rifare la verifica e `PATCH .../versamento-attivo` con `attivo: true`.
8. Con `CONSERVAZIONE_VERSAMENTI_ATTIVI=true` sul backend l'azienda parte; con la variabile assente non
   parte nessuno.

Cambiare conservatore, archivio, ambiente o credenziali spegne sempre il versamento e azzera la verifica.
Cambiare la classe documentale di un tipo annulla i soli `DA_VERSARE` di quel tipo (motivo `CAMBIO_CLASSE`):
l'indice di un pacchetto è immutabile e porta la classe di quando è stato preparato.

## 3. `CONSERVAZIONE_CREDENTIAL_ENC_KEY`: generazione e rotazione

La chiave cifra a riposo le credenziali del conservatore di **tutte** le aziende (AES-256-GCM, chiave
derivata con SHA-256 dal valore). È separata da quelle di RENTRI e SDI. Senza la chiave il backend rifiuta
di salvare o usare credenziali (409 `CONSERVAZIONE_CHIAVE_CIFRATURA_ASSENTE`): è un blocco voluto.

**Generazione** (valore casuale lungo, mai nel repository, mai in chat):

```bash
openssl rand -base64 48
```

Metterla nel `.env` dello stack sul VPS (modo `600`) come `CONSERVAZIONE_CREDENTIAL_ENC_KEY`. Nel compose di
produzione va passata con la forma obbligatoria (`:?`), così un'assenza fa fallire l'avvio invece di partire
senza cifratura. La variabile compare in `NON_PASSATE` di `infrastruttura-prod.guard.spec.ts` con il motivo
«nessun conservatore reale in produzione»: **va tolta da lì quando si accende** e la spec va aggiornata
nello stesso commit.

**Rotazione.** Il testo cifrato non porta un numero di versione della chiave e oggi non esiste uno
strumento che ri-cifra i dati esistenti: **cambiare la chiave rende illeggibili tutte le credenziali già
salvate.** Procedura (lunga, da fare solo se la chiave è compromessa o scade per policy):

1. Spegnere i versamenti: togliere `CONSERVAZIONE_VERSAMENTI_ATTIVI` e riavviare il backend.
2. Annotare, per ogni azienda con configurazione, conservatore, ambiente e archivio; recuperare le
   credenziali dalla fonte originale (il cliente o la sua cassaforte), **non** dal database.
3. Impostare la nuova chiave e riavviare.
4. Per ogni azienda: `PUT /conservazione/configurazione` con le credenziali (la sostituzione scrive
   nell'audit «credenziali del conservatore sostituite», senza il valore, e spegne il versamento), poi
   `verifica`, poi `versamento-attivo`.
5. Rimettere `CONSERVAZIONE_VERSAMENTI_ATTIVI=true`.

Con una chiave sbagliata o ruotata senza il passo 4, il versamento di quell'azienda non decifra le
credenziali e non parte: i pacchetti restano `DA_VERSARE` e il job lo segnala nei log (solo id e conteggi).
Finché le aziende sono poche la procedura è praticabile; con più aziende conviene costruire prima la
ri-cifratura con chiave versionata (decisione aperta, non ancora presa).

## 4. Interruttore d'emergenza

Dalla più rapida alla più mirata:

- **Tutto fermo:** togliere `CONSERVAZIONE_VERSAMENTI_ATTIVI` (o impostarla a qualunque valore diverso da
  `true`) e riavviare il backend. Effetto: nessun versamento nuovo. I pacchetti già `VERSATO` continuano
  a ricevere il rapporto (la riconciliazione legge soltanto) e quelli `INCERTO` continuano a essere
  cercati. I pacchetti `DA_VERSARE` restano in coda e ripartono alla riaccensione.
- **Una sola azienda:** `PATCH /conservazione/configurazione/versamento-attivo` con `attivo: false`.
- **Un solo tipo di documento:** togliere il tipo da `tipi_attivi` (annulla i suoi `DA_VERSARE`).

Non c'è un comando per ritirare un pacchetto già consegnato al conservatore: dipende dal conservatore e va
chiesto a lui.

## 5. Cosa guardare ogni giorno durante il pilota

- **Pagina «Pacchetti di conservazione»** (ADMIN e lettori): riepilogo per stato dell'ambiente corrente e
  prossima scadenza del registro.
- **Stato del sistema** (SUPER_ADMIN): la sonda `conservazione-pacchetti` conta i pacchetti `INCERTO`,
  `ERRORE_VERSAMENTO`, `RIFIUTATO` e `IN_VERSAMENTO` fermi da oltre 15 minuti, su tutte le aziende, solo
  come conteggi (nessun dato dei documenti).
- **Avvisi in-app agli ADMIN dell'azienda** (job orario, uno per pacchetto e per motivo):
  - «versamento non riuscito» (`ERRORE_VERSAMENTO`) e «pacchetto rifiutato dal conservatore» (`RIFIUTATO`),
    gravità errore;
  - «esito del versamento incerto» (`INCERTO` da oltre un'ora);
  - «rapporto non corrispondente» (`CONSERVATO` con impronte diverse da quelle inviate);
  - «rapporto in ritardo» (`VERSATO` da oltre 48 ore senza rapporto);
  - «Registro: versamento in scadenza»: a 30 giorni dalla scadenza, con pacchetti dell'anno non ancora
    `Conservato`; una volta per registro e anno;
  - avvisi di esclusione: metadati mancanti, formulari senza xFIR (dopo 48 ore), classe documentale non
    configurata, sorgenti non corrispondenti alle impronte.
- I pacchetti `ANNULLATO` non sono un guasto: restano fuori da avvisi, conteggi d'allarme e sonda.
- **Bugsink** (`error.ignicraft.com`): i job `conservazione-*` segnalano lì gli errori dei giri.

Gli avvisi sono in-app (nessuna email per notifica, per evitare k² email con k ADMIN); in più, ogni mattina alle 07:00 di Roma (`CONSERVAZIONE_RIEPILOGO_CRON`, sei campi, solo se `CONSERVAZIONE_VERSAMENTI_ATTIVI=true`) parte UNA email di soli conteggi per azienda agli ADMIN attivi dell'azienda stessa (non ai disabilitati, ai SUPER_ADMIN, al proprietario se non è ADMIN, ai consulenti né agli ADMIN della madre; un'azienda senza ADMIN attivi non riceve nulla e l'esito viene segnalato a Bugsink), con errori, rifiutati o registri in scadenza ancora aperti e il link all'elenco dei pacchetti; nessuna se è tutto a zero.

### Una nota sugli avvisi del registro (revisione di C9)

Un'esportazione del registro **esclusa dalla preparazione** (per esempio per un metadato mancante) non
diventa un pacchetto: riceve **solo** l'avviso di esclusione, **non** quello di scadenza. L'avviso di
scadenza guarda i pacchetti già esistenti, e un'esportazione esclusa non ne ha uno. Quindi un registro
può avvicinarsi alla scadenza di 12 mesi senza nessun avviso «in scadenza» se il problema è un'esclusione:
chi legge l'avviso di esclusione deve trattarlo come urgente quando riguarda il registro, e il controllo
giornaliero della pagina dei pacchetti (riepilogo con la prossima scadenza) non lo sostituisce, perché
anche quel riepilogo conta solo i pacchetti esistenti.

## 6. Che fare con ciascuno stato

### `INCERTO` (esito del versamento ignoto)

Il conservatore non ha risposto dopo aver ricevuto i byte, oppure il processo è caduto a metà (un
pacchetto `IN_VERSAMENTO` fermo da oltre 15 minuti passa a `INCERTO` da solo). Il job di riconciliazione
(ogni 15 minuti, sempre acceso) non cerca prima di 10 minuti dall'ultimo tentativo, poi chiede al
conservatore con la chiave del pacchetto e con l'impronta dell'indice:

- trovato → `VERSATO`, poi il rapporto lo porta a `CONSERVATO`;
- non trovato → torna `DA_VERSARE` con attesa crescente (1, 5, 15, 60, 240 minuti), fino a 5 ritentativi,
  poi `ERRORE_VERSAMENTO`.

Resta `INCERTO` oltre un'ora (e scatta l'avviso) solo se il conservatore non risponde nemmeno alla
ricerca. Quindi:

1. Controllare che il conservatore sia raggiungibile (stato pubblico, «Verifica connessione»).
2. **Non rifare il pacchetto a mano e non annullarlo** finché è `INCERTO`: il versamento potrebbe essere
   arrivato, e un secondo invio produrrebbe un duplicato presso il conservatore.
3. Se non si sblocca, cercare nel pannello del conservatore un versamento con l'identificativo del
   pacchetto (visibile nella cronologia). Trovato: aspettare il rapporto. Non trovato, dopo conferma scritta
   del conservatore: il pacchetto tornerà `DA_VERSARE` da solo al giro dopo.

### `RIFIUTATO`

Il conservatore ha rifiutato il pacchetto con un errore permanente (metadati non validi, classe
inesistente, archivio non abilitato). Il documento **non** è conservato. Aprire il pacchetto, leggere il
codice e la cronologia, correggere la causa (configurazione presso il conservatore, classe documentale,
archivio) e usare **«Riprova»**: crea la versione successiva della stessa chiave, ricostruita dai documenti
di origine (non copiata), con `sostituisce_id` e un evento `RIPROVATO` sul predecessore, che resta com'è.
Se la causa non è corretta la nuova versione verrà rifiutata di nuovo: si vede subito, senza danni.

Un pacchetto `RIFIUTATO` non si rifà con «Prepara ora»: la preparazione lo salta (`DA_RIPROVARE`). «Riprova»
è ammesso solo da `RIFIUTATO` e `ERRORE_VERSAMENTO`, solo agli ADMIN.

### `ERRORE_VERSAMENTO`

I tentativi transitori sono finiti (6 fallimenti in tutto: 5 ritentativi con attese di 1, 5, 15, 60 e 240
minuti) oppure l'errore è locale (`CLASSE_NON_CONFIGURATA`, `SORGENTE_ALTERATA`). Non è mai partito nulla
verso il conservatore in quei casi. Leggere il codice nella cronologia, correggere la causa e usare
«Riprova» (tranne per `SORGENTE_ALTERATA`, sotto).

### `CONSERVATO` con rapporto non corrispondente

Il conservatore ha preso in carico il pacchetto, ma le impronte nel suo rapporto **non** coincidono con
quelle che abbiamo inviato. Il pacchetto è `CONSERVATO` (non si riprova: le sorgenti sono immutabili) e la
pagina mostra «rapporto non corrispondente» con l'elenco delle differenze nella cronologia (evento
`RAPPORTO_NON_CORRISPONDENTE`, solo nomi file e impronte, mai contenuti). Che fare:

1. Scaricare il rapporto e l'indice dal pacchetto e confrontare le impronte a mano.
2. **Decide il responsabile della conservazione**, non l'operatore: può essere un difetto del conservatore
   (formato del rapporto, ricalcolo dell'impronta dopo una conversione) o un'alterazione in transito.
3. Aprire un ticket con il conservatore, allegando indice e rapporto. Non annullare e non rifare il
   pacchetto: l'originale resta la prova.

### `SORGENTE_ALTERATA` (annullamento da ADMIN)

Il documento di origine non coincide più con l'impronta salvata alla preparazione. Le sorgenti sono
immutabili, quindi il caso indica una manomissione o un errore grave dei dati: **si tratta come un
incidente di sicurezza**, non come un normale errore di versamento.

«Riprova» è bloccato (409 `SORGENTE_ALTERATA`) e la pagina mostra «bloccato: sorgente alterata». L'unica
uscita è l'annullamento da parte di un ADMIN, che chiude il pacchetto e libera la chiave:

1. Informare subito il responsabile della conservazione e verificare la sorgente (audit, accessi al
   database, backup).
2. `POST /conservazione/pacchetti/{id}/annulla` con `{ "motivo": "SORGENTE_ALTERATA", "nota": "..." }`,
   ammesso solo da `RIFIUTATO` e `ERRORE_VERSAMENTO`. L'API controlla da sola le impronte: se la sorgente
   è in realtà integra risponde 409 `SORGENTE_INTEGRA` e non annulla (in quel caso «Riprova» funziona). Un
   pacchetto `DA_VERSARE` si annulla con `motivo: "MANUALE"`; gli altri motivi sono solo automatici.
3. **La nota non deve contenere dati personali** (massimo 400 caratteri; resta nella cronologia
   dell'azienda).
4. La preparazione successiva ricostruisce la versione seguente (`sostituisce_id` = il pacchetto
   annullato) dai dati correnti **solo se la sorgente supera i controlli**.
5. Per un pacchetto **FIR** la sorgente si ripristina con «Riscarica xFIR da RENTRI» (pulsante nel
   dettaglio del pacchetto, solo ADMIN, serve anche il modulo RENTRI): vale per un pacchetto
   `ANNULLATO` con motivo `SORGENTE_ALTERATA` o `ERRORE_VERSAMENTO` con lo stesso codice
   (`POST /conservazione/pacchetti/{id}/riscarica-xfir`). L'xFIR viene scaricato di nuovo dall'ente e
   archiviato come **riga nuova**: quella alterata resta in archivio come prova. La riga nuova ha
   origine `MANUALE` e `riscarico` maggiore di 0 (è questo il segno del riscarico, non un'origine
   dedicata). Nella cronologia del pacchetto compare l'evento «xFIR riscaricato da RENTRI» con l'utente.
   Se l'xFIR archiviato è in realtà integro risponde 409 `XFIR_INTEGRO` (nessuna riga nuova), se i
   byte non risultano alterati 409 `SORGENTE_INTEGRA`; se l'ente non risponde 502
   `ENTE_NON_DISPONIBILE` (anche con credenziali RENTRI mancanti). Se il pacchetto era in `ERRORE_VERSAMENTO`,
   lo stesso riscarico lo porta ad `ANNULLATO` (motivo `SORGENTE_ALTERATA`, con evento e utente dell'ADMIN
   che ha agito): non serve «Annulla» a parte e non resta nessun errore rosso. Poi la preparazione crea il
   pacchetto con la chiave del nuovo xFIR. Dopo un riscarico riuscito il pulsante non si offre più.

### `SHA_NON_CORRISPONDE` (sorgente saltata dalla preparazione)

Un xFIR il cui contenuto non coincide più con la sua impronta salvata viene **saltato** dalla preparazione
con questo motivo, ed è il segnale che avvia l'avviso «sorgenti non corrispondenti alle impronte». Finché
la sorgente non torna coerente non nasce nessuna versione nuova: è giusto così, non si versa un documento
alterato. Che fare:

1. Trattarlo come `SORGENTE_ALTERATA`: informare il responsabile e capire che cosa è cambiato.
2. Se il documento è stato alterato per errore, serve l'originale dall'ente. L'azione «Riscarica xFIR da
   RENTRI» **non esiste ancora** (sezione 8): oggi si scarica di nuovo l'xFIR con la funzione dell'archivio
   dei formulari, che inserisce una riga **nuova** (le sorgenti non si modificano: chiave nuova, il vecchio
   xFIR esce dai candidati) e la prossima preparazione la prende.
3. Il conteggio dell'avviso scende quando la sorgente è coerente e l'avviso si chiude da solo.

### Altri casi frequenti

- **`CLASSE_NON_CONFIGURATA`:** un tipo attivo non ha la classe documentale. La preparazione lo segnala con
  l'avviso di esclusione; completare la configurazione e usare «Prepara ora».
- **`METADATO_MANCANTE`:** manca un dato obbligatorio nel documento (per esempio il numero del formulario):
  correggere il dato di origine. Vedi la nota sul registro nella sezione 5.
- **Formulari senza xFIR:** un formulario cartaceo non ha xFIR e **resta fuori** dalla conservazione
  (l'obbligo resta sull'originale cartaceo). Un formulario RENTRI in stato finale da oltre 48 ore senza
  xFIR dà l'avviso: verificare lo scarico da RENTRI.
- **Cambio di ambiente con pacchetti in coda:** vedi la sezione 2, punto 6. Nell'ambiente vecchio non
  esistono mai pacchetti `DA_VERSARE`: li annulla il cambio, e il job non versa un pacchetto il cui
  ambiente differisce da quello corrente.

## 7. Collaudo senza conservatore reale

L'e2e `e2e/tests/conservazione/percorsi-conservazione.spec.ts` usa il conservatore `fake` in-process. L'esito
dipende dall'**ultimo carattere** dell'identificativo dell'archivio:

| Ultimo carattere | Esito                                                              |
| ---------------- | ------------------------------------------------------------------ |
| `1`              | rifiutato (`ARCHIVIO_NON_ABILITATO`)                               |
| `2`              | transitorio alle prime due chiamate, poi accettato                 |
| `3`              | incerto alla prima, poi trovato dalla ricerca                      |
| `4`              | incerto e non trovato                                              |
| `5`              | accettato, ma il rapporto riporta un'impronta diversa              |
| altro            | accettato; il rapporto arriva alla **seconda** lettura dello stato |

Nella CI il backend dell'e2e gira con `CONSERVAZIONE_VERSAMENTI_ATTIVI=true`, una
`CONSERVAZIONE_CREDENTIAL_ENC_KEY` finta e `CONSERVAZIONE_RICONCILIAZIONE_CRON="*/10 * * * * *"` (solo
collaudo, mai in produzione).

`CONSERVAZIONE_RICONCILIAZIONE_CRON` è l'espressione cron del giro di riconciliazione, **sei campi con i secondi**.
Default (variabile assente): `0 */15 * * * *`, ogni 15 minuti. Il rapporto richiede due giri (il fake risponde
«in elaborazione» alla prima lettura), quindi senza la variabile «Conservato» arriva dopo 15-30 minuti.
Un valore non valido non spegne nulla: all'avvio il backend scrive un avviso e usa il default. In produzione non va
impostata (è elencata in `NON_PASSATE` di `infrastruttura-prod.guard.spec.ts`). Per provare l'e2e contro un
backend col cron normale: `E2E_CONSERVAZIONE_CRON_LENTO=1` allunga l'attesa del test a 38 minuti.

## 8. Cosa manca prima dell'accensione

Nessuna di queste voci è fatta; senza, non si accende nulla in produzione.

1. **Adattatore reale Aruba DocFly Premium** (canale web service), dopo il contratto di prova, con test di
   contratto su un fake HTTP `tools/conservazione-fake` e un workflow manuale verso l'ambiente di test di
   Aruba. Servono prima le risposte del provider su: chiave di idempotenza, formato dell'indice, metadati
   per le classi RENTRI, formato e firma del rapporto, limiti di dimensione.
2. **Accensione:** `CONSERVAZIONE_CREDENTIAL_ENC_KEY` e `CONSERVAZIONE_VERSAMENTI_ATTIVI=true` sul VPS,
   `versamento_attivo` per le aziende pilota. Solo su decisione di Graziano.
3. **Verifica legale:** ruoli, atto di nomina o delega, termini di conservazione (3 anni per registro e
   FIR da fonte secondaria, 10 anni per le fatture: valori marcati «da verificare» nel codice), scadenza
   del versamento delle fatture, set minimo di metadati (Allegato 5 AgID), coerenza del DPA e del
   contratto con il cliente.
4. **Esibizione, restituzione e procedura di uscita** dal conservatore.
5. **Storage a oggetti** per xFIR, rapporti e indici se il volume cresce (ADR 2026-12-04).
6. ~~Email riepilogativa giornaliera per azienda~~ **fatta (G1)**: vedi la sezione 5. Prima dell'accensione
   resta da provare in CI con l'interruttore acceso e da verificare in produzione il trasportatore SMTP.
7. **«Riscarica xFIR da RENTRI»:** dopo l'annullamento di un FIR con xFIR alterato la preparazione salta la
   sorgente (`SHA_NON_CORRISPONDE`); l'azione deve riscaricare l'xFIR con il caso d'uso di archiviazione
   esistente e inserire una riga nuova.
8. Perimetro successivo: contratti, MUD, pesate, fatture passive.
