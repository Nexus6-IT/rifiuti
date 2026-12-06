# Runbook dell'import dal gestionale precedente: dal pacchetto al database

Percorso completo (pezzo I2). Prima: consegna dei dati e staging (`consegna-dati-cliente.md`,
`formato-staging-legacy.md`). Qui: staging -> pacchetto -> caricamento. Formati in
`formato-pacchetto.md`.

Regola generale: i file con dati del cliente stanno solo su disco cifrato (LUKS), con permessi 0600,
mai nel repository; si cancellano a fine lotto e la cancellazione si registra.

## 1. Preparare la mappa

Sulla workstation, scrivere `mappa-import.json` (formato in `formato-pacchetto.md`, con il `tenantId` dell'azienda). Serve l'elenco di
registri, sedi e unita' locali creati in WasteFlow per l'azienda (`admin/tenants` per l'azienda del
gruppo: nessun tenant si crea in automatico). **Niente dati personali nella mappa.** Confermare una per
una le corrispondenze `OPER` -> causale `dedotta` (`confermata: true`).

## 2. Prova generale in locale (i dati restano sulla workstation)

1. PostgreSQL usa e getta con le migration e i ruoli:
   `bash scripts/ci/postgres-job.sh avvia` (o un container `postgres:16-alpine`), poi
   `npx prisma migrate deploy` e `bash ops/db-ruoli.sh` (ruoli `wasteflow_app` e `wasteflow_sistema`).
2. Creare un'azienda di prova (con registri/sedi della mappa). **Le aziende dell'import non si creano
   mai da qui: il tenant va creato col flusso di amministrazione esistente (`admin/tenants`) e il suo id
   va in `mappa.tenantId`; `--verifica` esce 2 con `TENANT_INESISTENTE` se l'azienda non c'e'.**
   Le ditte con P.IVA gia' in azienda si dichiarano in `agganci` (altrimenti `--verifica` segnala la collisione).
3. Preparare il pacchetto:
   `npm run migrazione:prepara -- ~/staging-legacy/WW00012026 --mappa mappa-import.json --destinazione ~/pacchetti-legacy`
4. Verifica: `DATABASE_URL=<url del ruolo wasteflow_app> npm run migrazione:carica -- --tenant <uuid> --pacchetto ~/pacchetti-legacy/WW00012026 --ambito ANAGRAFICHE --verifica`
   (uscita 2 = ci sono bloccanti: leggere i codici, correggere mappa o dati, ripetere).
   Il rapporto di preparazione elenca anche scarti (`scarto <tabella> <codice>: n`), duplicati (chiavi
   gestionale precedente) e avvisi (`avviso ...`: scelte dedotte da controllare, vedi `formato-pacchetto.md` §I4):
   vanno letti con l'operatore prima di caricare. Il pacchetto di I4 contiene ditte, sedi, ruoli
   (produttori, trasportatori, destinatari) e automezzi.
   FIR (I5): dopo ANAGRAFICHE, stesso comando con `--ambito FIR --operatore <uuid utente dell'azienda>`.
   I FIR in viaggio senza peso a destino BLOCCANO il caricamento (`FIR_IN_VIAGGIO_SENZA_PESO`, uscita 2, con
   elenco numero + chiave CLIFOR): completarli nel gestionale precedente prima dell'estrazione e rifare staging e pacchetto.
   I FIR digitali non si caricano: il rapporto di `prepara` li elenca (`fir-digitale <numero> <idRentri>`) e si
   riacquisiscono da RENTRI con `migrazione:riacquisisci-fir` (prima in simulazione, poi `--esegui`;
   sola lettura sull'ente, con limite di frequenza: vedi `formato-pacchetto.md`).
   Giacenze al taglio (I6): `--ambito GIACENZE --operatore <uuid>`, anche dopo o prima di ANAGRAFICHE (non ne
   dipende). Il rapporto di `prepara` elenca `differenza-giascar <COD> <GIASCAR> <ricalcolato>` (carichi il cui
   `GIASCAR` non coincide col ricalcolo da `RELAZ`: vanno al cliente, mai corretti in silenzio) e gli scarti
   `GIACENZE MAGAZZINO_NON_IN_MAPPA` (aggiungere il magazzino a `registri` nella mappa e rifare il pacchetto).
   Una giacenza iniziale gia' inserita a mano sulla stessa famiglia e' un bloccante: va tolta a mano
   dall'applicazione (se non e' ancora usata da scarichi) prima del caricamento; l'import non la sovrascrive.
5. Caricare (stesso comando senza `--verifica`), poi **ricaricare**: la seconda volta deve dire
   `inserite: 0` e `saltate` = `lette`.
6. Il rapporto di destinazione della prova va al cliente insieme al rapporto sorgente.

## 3. Copia cifrata sul server

```
age -r <chiave-pubblica-del-server> -o WW00012026.tar.age <(tar -C ~/pacchetti-legacy -c WW00012026)
scp WW00012026.tar.age <server>:...
```

Sul server: decifrare in una cartella 0700 su disco cifrato, `tar -x`. Controllare le impronte: il
caricamento le verifica da solo (impronte, righe, mappa) e rifiuta un pacchetto alterato.

## 4. Caricare

Dentro l'immagine del backend (compilato, niente ts-node), col ruolo applicativo:

```
node dist/cli/migrazione-carica.js --tenant <uuid> --pacchetto <cartella>/WW00012026 --ambito ANAGRAFICHE --verifica
node dist/cli/migrazione-carica.js --tenant <uuid> --pacchetto <cartella>/WW00012026 --ambito ANAGRAFICHE
```

Il pacchetto va montato in sola lettura e leggibile dall'utente del container (`USER nodejs`, uid 1001):
`docker compose run --rm -v <cartella>:/pacchetto:ro backend node dist/cli/migrazione-carica.js ... --pacchetto /pacchetto/WW00012026`
(i file sono 0600: assegnarli all'uid 1001 o usare `--user`). **Non ancora provato nell'immagine reale.**

`DATABASE_URL` deve essere quello del ruolo `wasteflow_app` (non quello del proprietario: il comando
si rifiuta). Un'azienda alla volta. Se il lotto fallisce (uscita 1) il lotto e' `FALLITO` con il
numero del blocco e la classe dell'errore; correggere la causa e rilanciare: i blocchi gia' scritti
restano e vengono saltati.

## 4b. Riconciliare (prima dello sblocco dell'invio)

I movimenti e i FIR importati restano bloccati all'invio a RENTRI finche' la riconciliazione non e'
chiusa e lo sblocco non e' eseguito (vedi §4c). Il rapporto si genera sul server, nell'immagine del backend, col ruolo
applicativo, un'azienda alla volta:

```
node dist/cli/migrazione-riconcilia.js --tenant <uuid> --rapporto-sorgente <rapporto.json> \
  [--giacenze-attese <attese.json>] [--lotti <uuid,...>] [--campione 10] [--seme <testo>] [--operatore <uuid>]
node dist/cli/migrazione-riconcilia.js --tenant <uuid> --rapporto-sorgente <rapporto.json> --rapporto <uuid radice>   # ricalcolo
```

- `--rapporto-sorgente` e' il JSON del rapporto sorgente (`migrazione:analizza`), senza dati personali.
  Senza `--lotti` si usano i lotti `COMPLETATO` dell'archivio del rapporto.
- `--giacenze-attese` e' un JSON `[{ "cer": "15 01 01", "kg": 720 }]` con la giacenza attesa al taglio per
  CER (la somma dei registri), presa dalle giacenze del pacchetto. Senza, il confronto 3 e'
  `NON_VERIFICATO` e resta una differenza da accettare con un motivo.
- I sei confronti: (1) conteggi per ambito/verso, (2) totali per CER, anno e verso con kg e m3 separati,
  (3) giacenza al taglio, soglia 0,001 kg, (4) numerazione (conteggio, buchi, collisioni), (5) blocco
  dell'invio e identificativi RENTRI, (6) campione a mano scelto con un seme registrato (la scelta si
  rifa dallo stesso seme). Un confronto che non si applica ai lotti caricati e' `NON_APPLICABILE`.
- Il rapporto e' **versionato**: ogni differenza accettata (con motivo, una per una) o ricalcolo con esito
  diverso crea una versione nuova; un ricalcolo identico non crea nulla. Le accettazioni valgono solo
  finche' i valori della voce non cambiano.
- Si chiude (pagina «Riconciliazione import» del SUPER_ADMIN, o API `admin/import/rapporti`) solo con
  tutti i confronti `OK` o accettati e tutto il campione confrontato con esito positivo (una riga non
  corrispondente non si accetta: si correggono i dati). Il verbale firmato (PDF, impronta SHA-256) si
  carica dalla pagina.
- La verifica su RENTRI e' **in sola lettura** (`dettaglioMovimentoPerIdentificativo`, mai una POST). La CLI non
  ha le credenziali RENTRI del cliente: senza un client, il confronto 5 con identificativi importati e'
  `NON_VERIFICATO`.

Codici di uscita: 0 rapporto generato (anche se non chiudibile: lo dice l'ultima riga), 1 errore
imprevisto, 2 input non valido o lotti inesistenti, 64 uso errato.

## 4c. Sbloccare l'invio (un lotto alla volta, SUPER_ADMIN)

Prima di sbloccare, nella stessa pagina, il SUPER_ADMIN imposta per l'azienda la **data d'inizio dell'obbligo**
di trasmissione del registro a RENTRI (campo `tenants.obbligo_registro_rentri_dal`, API
`PUT admin/import/aziende/:tenantId/obbligo-rentri`). Non c'e' un default: senza data lo sblocco rifiuta.
La pagina propone i tre scaglioni del D.M. 59/2023 (13/02/2025, 14/08/2025, 13/02/2026) come suggerimento, da
confermare col consulente: conta la data d'iscrizione effettiva dell'azienda.

Poi, a rapporto **chiuso** e con il **verbale firmato** della stessa versione caricato, ogni lotto di registro o FIR
ha il pulsante «Sblocca l'invio» (API `POST admin/import/lotti/:id/sblocca/anteprima` e `.../sblocca`). Due
passaggi: il primo mostra i conteggi e la data dell'obbligo usata (anteprima: la stessa funzione del database,
poi annullata), il secondo, con la conferma esplicita, sblocca. Il pulsante resta visibile e disabilitato, con la
ragione scritta, se manca il verbale o la data. Si sblocca una volta sola per lotto e non si annulla; la traccia (chi,
quando, rapporto, verbale, conteggi, data dell'obbligo) e' nella tabella `sblocchi_import`, insert-only.

Lo sblocco **rifiuta** il lotto se contiene movimenti senza identificativo RENTRI in un registro non collegato a
RENTRI, chiuso o in chiusura: va sistemato il registro prima. Poi ogni riga passa in uno stato solo (funzione
`sblocca_importati`, nel database):

- movimento con identificativo RENTRI noto: `GIA_SU_RENTRI`, resta bloccato e non parte mai (l'identificativo e'
  quello importato: la verifica in sola lettura su RENTRI, confronto 5, va cablata in `migrazione:riconcilia`
  prima del primo cliente reale);
- movimento senza identificativo con data (giorno di Roma) dall'inizio dell'obbligo dell'azienda: `DA_TRASMETTERE`,
  **nata esclusa dall'invio automatico**: il giro periodico non la prende;
- movimento con data precedente: `NON_TRASMISSIBILE` (si puo' riaccodare);
- FIR importati del lotto: `bloccato_invio = false` (tutti quelli del lotto: il rapporto chiuso garantisce la
  riconciliazione; una differenza accettata non riguarda singoli FIR).

Lo sblocco **non invia nulla**. Le righe `DA_TRASMETTERE` partono solo quando si scelgono con «Trasmetti ora»
e solo con l'interruttore `RENTRI_REGISTRO_INVII_ATTIVI` acceso e un certificato RENTRI dell'azienda. Nel registro
(pagina «Registro», sede filtrata) la riga importata ferma ha l'etichetta «Importata, ferma» e si puo':

- sceglierla con la casella e premere «Trasmetti selezionati», oppure usare «Trasmetti ora» sulla riga (chi trasmette);
- rilasciarle tutte con «Trasmetti gli importati fermi (N)…» nel pannello RENTRI (amministratore dell'azienda, con
  conferma; API `POST rentri/registro/trasmetti-importati`, al piu' 1000 per volta).

`accoda` le rilascia in ordine di protocollo, con un audit dedicato `RENTRI_REGISTRO_IMPORTATI_RILASCIATI`. Con
l'interruttore spento le righe restano rilasciate in coda e partono col primo giro dopo la riaccensione. Le non
scelte restano ferme (e le loro correzioni aspettano); se si rilascia un movimento successivo senza il precedente,
parte prima il successivo. «Includi di nuovo» non vale per gli importati (risponde che partono con «Trasmetti ora»). Un importato rilasciato ma non ancora partito si ferma di nuovo con «Togli dalla coda» (audit
`RENTRI_REGISTRO_IMPORTATO_FERMATO`); «Escludi dall'invio automatico» non vale per gli importati.
Le correzioni rimaste ferme sugli importati diventano accodabili. «Dichiara gia trasmessi» funziona anche sugli
importati (l'origine resta `IMPORTAZIONE`).

Gli importati fermi sono **arretrato da trasmettere**: contano nel termine di trasmissione mensile (E0), impediscono
la chiusura del registro su RENTRI (E3) e trattengono l'esportazione XML mensile (E7) come ogni annotazione non
confermata. Il pannello RENTRI li conta a parte («Importati fermi»), non fra le escluse dall'invio automatico.

L'inizio dell'obbligo dell'azienda (`PUT admin/import/aziende/:tenantId/obbligo-rentri`, SUPER_ADMIN) lascia a ogni
modifica un audit `RENTRI_OBBLIGO_REGISTRO_IMPOSTATO` (valore prima e dopo, chi) nell'azienda interessata.

## 4d. Annullare un lotto sbagliato (prima dello sblocco, SUPER_ADMIN)

Un lotto caricato per errore (archivio sbagliato, mappa sbagliata) si **annulla** invece di correggerlo riga per
riga, ma solo **prima dello sblocco dell'invio** e solo se **nulla dipende dal lotto**. Nella pagina «Riconciliazione
import», sezione «Annullamento di un lotto», ogni lotto `COMPLETATO` non sbloccato ha il pulsante «Annulla il lotto»
(API `POST admin/import/lotti/:id/annulla/anteprima` e `.../annulla`). Due passaggi: si scrive il **motivo** (da 10
a 500 caratteri, finisce nella traccia) e si preme «Controlla cosa cancella»: il database esegue la stessa funzione e
poi annulla la transazione, quindi mostra le righe che cancellerebbe per tabella oppure le **dipendenze** che lo
impediscono. Solo dopo, con «Conferma l'annullamento» (conferma esplicita), si annulla davvero.

La funzione `annulla_lotto_import` (nel database, col proprietario; il ruolo applicativo non ha altra via per cancellare
righe importate) rifiuta il lotto se:

- non e' `COMPLETATO` o `FALLITO`, oppure e' gia' `ANNULLATO`;
- una riga e' **sbloccata** (esiste `sblocchi_import`, una riga di blocco non e' piu' `DA_RICONCILIARE`, un FIR e' sbloccato):
  lo sblocco non si disfa;
- qualcosa **dipende** dal lotto: correzioni F2-3 dei suoi movimenti, legami commerciali, abbinamenti carico-scarico,
  ricopie di suoi FIR nel registro, FIR del lotto collegati da movimenti di altri lotti, righe di altri lotti o record non
  importati che puntano a sue ditte, sedi, ruoli, automezzi o giacenze (ogni chiave esterna e' cercata nel catalogo,
  quindi anche quelle future), numeri FIR vidimati, tratte e righe di fattura che citano righe del lotto. L'errore
  elenca le categorie con il numero di righe: va tolta prima la dipendenza.

Se passa tutti i controlli, cancella in ordine di dipendenza (riga di blocco dei movimenti, movimenti, FIR, giacenze,
automezzi, ruoli, sedi, ditte), porta il lotto a `ANNULLATO` e scrive la traccia `annullamenti_lotto_import` (chi,
quando, motivo, stato precedente, righe cancellate per tabella; insert-only, scritta solo dalla funzione) e l'audit
`IMPORT_LOTTO_ANNULLATO` nell'azienda, nella stessa transazione. Tutto o niente. I **rapporti di riconciliazione, i
campioni e i verbali non si toccano**: restano come prova di cio' che era stato caricato.

**Ricaricare dopo l'annullamento**: le chiavi legacy tornano libere. Si lancia di nuovo `migrazione:carica` con lo
stesso pacchetto (o uno corretto): nasce un lotto nuovo e le righe si inseriscono di nuovo. Poi si rifa' la
riconciliazione sul lotto nuovo (un rapporto che comprende un lotto annullato non e' piu' utilizzabile per lo sblocco).
I dati legali importati (movimenti, FIR, giacenze iniziali) non si cancellano con un `DELETE` diretto da nessuno (trigger
`<tabella>_importato_no_delete`; l'app risponde 409 con un messaggio chiaro): le pulizie di prova passano dal flag
`app.consenti_cancellazione_azienda` di un superuser. Le **anagrafiche importate** (ditte, sedi, produttori, trasportatori,
destinatari, automezzi) si eliminano dall'app come le altre, con i controlli di sempre.

Un lotto **FALLITO** non sta in nessun rapporto: si annulla dalla sezione «Lotti falliti» della stessa pagina (dopo «Cerca
rapporti»), con gli stessi due passaggi (API `GET admin/import/lotti/falliti?tenantId=`). Un lotto di **giacenze** non si
annulla se uno scarico dello stesso registro e CER e' stato registrato dopo l'apertura (anche senza abbinamento): categoria
`giacenze_usate`.

**Ordine inverso**: se il registro e le giacenze sono stati caricati con lotti diversi, si annulla prima il lotto REGISTRO e poi
il lotto GIACENZE: gli scarichi del lotto REGISTRO contano come consumo e, finche' esistono, bloccano l'annullamento delle
giacenze (`giacenze_usate`). Lo stesso ordine vale per ogni lotto da cui un altro dipende.

**Cosa e' garantito dai lock**: la funzione prende, nell'ordine dello scarico, (1) gli advisory lock delle giacenze del lotto
(stessa chiave `giacenza|<registro>|<CER>` che prende lo scarico quando controlla la giacenza), poi (2) il lock `FOR UPDATE` sui
registri delle giacenze, poi le righe del lotto. Quindi: uno scarico di massa che ha gia' letto la giacenza fa aspettare
l'annullamento, che poi esce con `giacenze_usate`; uno scarico che parte dopo aspetta l'annullamento e rilegge la giacenza
cancellata. Gli scarichi che non prendono l'advisory (unita' non di massa) e ogni altro INSERT nel registro sono coperti solo
dal lock sul registro: se l'INSERT e' gia' fatto l'annullamento aspetta e poi rifiuta, ma non e' coperto il caso di un
controllo gia' superato senza advisory. Il registro resta bloccato per la durata dell'annullamento (breve). Se una
transazione scrive in piu' registri in ordine diverso puo' finire in stallo (`40P01`) con l'annullamento: si ripete.
Restano **a lotto fermo** i riferimenti senza chiave esterna (ricopie, FIR collegati, numeri vidimati, tratte, righe di
fattura) nati nel frattempo.

## 5. Cancellazione

A fine lotto **conservare** `manifest.json` e `mappa-import.json` (non contengono dati personali, per
costruzione) insieme al rapporto di destinazione e alle tre impronte stampate dalla CLI
(`hashStaging`, `hashMappa`, `hashManifest`): sono l'unico legame fra il lotto e lo staging/la mappa
che l'hanno prodotto. Cancellare invece i `.jsonl` del pacchetto, il `.tar.age`, lo staging, i
`.bak.age` e `SHA256SUMS` ricevuti, e registrare la cancellazione (data, chi, cosa) come da piano.
