# Continuità RENTRI: runbook

Pila 8 (piano `docs/superpowers/plans/2026-12-08-continuita-rentri.md`). Cosa fare quando l'ente RENTRI non risponde, chi lo fa e cosa resta da verificare prima di accendere qualcosa verso l'ente vero.

> **Stato in produzione.** Niente di questo gira verso l'ente reale: la sonda è **spenta** (`RENTRI_SONDA_ENTE_ATTIVA` passata vuota dal compose di produzione, lo verifica `infrastruttura-prod.guard.spec.ts`) e le soglie sono indicative. Il rilevamento e il riallineamento sono provati solo contro la fake (`tools/rentri-fake`). Vedi «Cosa NON è acceso» in fondo.

Tutti i testi dell'interfaccia dicono «secondo le verifiche di WasteFlow»: il rilevamento è un aiuto, non una dichiarazione dell'ente (L8).

## 1. Come si riconosce un disservizio

WasteFlow tiene uno stato per ciascuno dei sei servizi dell'ente: `FORMULARI`, `CA_RENTRI` (firma remota), `VIDIMAZIONE_FORMULARI`, `DATI_REGISTRI`, `ANAGRAFICHE`, `CODIFICHE`. Stati: `OPERATIVO`, `LENTO`, `NON_DISPONIBILE`, `IN_RIPRESA`, `SCONOSCIUTO`.

Due fonti, con isteresi (non si cambia stato al primo errore):

- **sonda**: un `GET /status` per servizio ogni 2 minuti, con la credenziale dell'azienda pilota (`RENTRI_ENV_TENANT_ID`, con certificato proprio caricato). Due sonde fallite di fila = `NON_DISPONIBILE`; due sonde riuscite = `IN_RIPRESA`; dopo 10 minuti senza nuovi fallimenti = `OPERATIVO`. Una risposta più lenta della soglia (default 5 s) o un `Warning` dell'ente = `LENTO`. Con la sonda spenta questa fonte non esiste.
- **passivo**: gli esiti reali delle chiamate delle aziende (finestra di 5 minuti). Conta solo con almeno 6 esiti e almeno 2 aziende diverse con errori, per non scambiare il problema di una sola azienda per un guasto dell'ente.

Dove si vede:

| Dove                                                       | Cosa                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Banner sotto la barra in alto                              | **rosso**: `FORMULARI` o `CA_RENTRI` non disponibili (si propone la continuità). **Giallo**: lento, in ripresa, o un altro servizio giù (nessuna proposta). **Blu**: manutenzione annunciata dall'ente. **Viola**: continuità attiva. **Verde**: continuità attiva ma `FORMULARI` e `CA_RENTRI` sono tornati (si propone la chiusura). |
| Menu Impostazioni, «Continuità RENTRI»                     | stato per servizio con «dal», periodi di continuità, storico delle transizioni, elenco di riallineamento                                                                                                                                                                                                                               |
| `GET /rentri/stato-ente`, `GET /rentri/stato-ente/storico` | gli stessi dati in JSON                                                                                                                                                                                                                                                                                                                |

Gli avvisi in app (`RENTRI_ENTE_NON_DISPONIBILE`) arrivano agli ADMIN delle aziende con il modulo `rentri`, uno per transizione; un promemoria ogni 24 ore se `FORMULARI` o `CA_RENTRI` restano giù. Niente email.

**Il banner si aggiorna ogni 60 secondi**, e a ogni caricamento di pagina. Per vedere subito uno stato nuovo basta ricaricare.

## 2. Chi accende la continuità

Solo l'**ADMIN dell'azienda** (non un SUPER_ADMIN, non un OPERATOR). Dal banner rosso («Attiva la continuità») o dalla pagina «Continuità RENTRI». È una scelta dell'azienda, non automatica: WasteFlow la propone.

- **Motivo**: facoltativo se `FORMULARI` o `CA_RENTRI` risultano `NON_DISPONIBILE` (se manca, si scrive «Servizio ... non disponibile secondo le verifiche di WasteFlow dalle HH:MM»); **obbligatorio** in tutti gli altri casi, anche con stato `LENTO` o `SCONOSCIUTO` (nessuna prova di indisponibilità: 400 `MOTIVO_CONTINUITA_OBBLIGATORIO`).
- Un solo periodo aperto per azienda (409 `CONTINUITA_GIA_ATTIVA`). Apertura e chiusura finiscono nell'audit (`RENTRI_CONTINUITA_ATTIVATA`, `RENTRI_CONTINUITA_DISATTIVATA`) con chi e quando.
- La gestione della continuità non è mai bloccata dalla continuità stessa.

## 3. Cosa succede con la continuità accesa

- **Emissione**: ogni FIR emesso prende un numero dalla **scorta vidimata** (anche per le aziende in modalità manuale), con il QR dell'ente. Il FIR è «cartaceo di continuità»: porta il periodo, non parte nessun invio all'ente. Si stampa a quattro copie dal dettaglio del FIR («Stampa il FIR cartaceo (4 copie)»). Il PDF mostra il numero dell'ente e l'immagine del QR; senza numero vidimato il PDF esce **senza** QR (mai un QR di ripiego).
- **Scorta vuota**: l'emissione si ferma (400 `SCORTA_RENTRI_VUOTA`, «Nessun numero vidimato disponibile e l'ente non può vidimarne»). Non si inventa un numero: vedi L2. La vidimazione di nuovi numeri richiede l'ente. Controllare la scorta **prima** di un'emergenza prevedibile è l'unica difesa.
- **Operazioni digitali bloccate**: tutte quelle che chiamano l'ente rispondono 409 `RENTRI_IN_CONTINUITA` con il messaggio «Il RENTRI è in continuità operativa: questa operazione richiede l'ente e al momento non è disponibile. Emetti il FIR cartaceo vidimato ... l'amministratore chiude la continuità dalla pagina «Continuità RENTRI»». Nel dettaglio del FIR i pulsanti corrispondenti sono disabilitati con il motivo. L'elenco completo e la tabella delle eccezioni (stampa, annullo locale, allegati locali, ecc.) sono nello spec `apps/backend/src/api/rentri/bloccati-in-continuita.spec.ts`.
- **Job verso l'ente in pausa** per i servizi giù, con ripartenza graduale quando tornano (15 minuti a un quarto della capacità).
- **FIR cartaceo di continuità: resta cartaceo.** Anche a continuità chiusa le operazioni digitali su di lui sono bloccate (409 `RENTRI_FIR_CARTACEO_CONTINUITA`): non esiste un formulario digitale presso l'ente a cui agganciarle. L'annullo locale resta permesso.

## 3-bis. Scansioni salvate in continuità

In continuità il trasportatore non può caricare la copia cartacea all'ente (la rotta di caricamento risponde 409 `RENTRI_IN_CONTINUITA`). Dalla pagina delle copie cartacee il modulo diventa «Salva la scansione»: la scansione del FIR cartaceo si salva in locale e si carica all'ente al ritorno del servizio, con un clic. Equivale al gesto di oggi: nessuna chiamata all'ente in continuità, nessun testo sui termini (L4 e L6 restano aperti).

- **Chi e quando**: `SUPER_ADMIN`, `ADMIN`, `OPERATOR` (ruolo effettivo nell'azienda selezionata), solo con un periodo di continuità aperto e per un FIR cartaceo di quel periodo, non annullato, di cui l'azienda è trasportatore. Senza continuità la rotta risponde 409 `CONTINUITA_NON_ATTIVA` e si usa il caricamento normale. Una sola scansione in attesa per FIR (409 `COPIA_DIFFERITA_GIA_SALVATA`: prima si elimina quella salvata).
- **Cosa si controlla subito**: le condizioni del contratto di sempre (PDF/JPG/PNG riconosciuti dai primi byte, al massimo 5 MB, dati minimi), così una scansione che l'ente rifiuterebbe non resta in attesa per settimane.
- **Dove stanno**: tabella `rentri_copie_cartacee_differite` (RLS per azienda), con il file in una colonna `bytea` e i dati validati (soggetti, data di emissione, note) in `jsonb`. Stati: `DA_CARICARE`, `IN_ERRORE` (tentativo fallito: tiene il file e il solo codice dell'errore), `CARICATA`, `ANNULLATA`. Il file c'è solo in `DA_CARICARE` e `IN_ERRORE` (CHECK nel database); mai nei log, mai negli errori.
- **Quando si cancella il file**: solo al caricamento della scansione, riuscito e confermato dall'esito del nostro invio, o all'eliminazione manuale («Elimina»). **Nessuna scadenza automatica**: una scansione mai caricata e mai eliminata resta nel database.
- **Scansione che non serve più**: se il FIR è stato annullato, se per il FIR c'è già una copia registrata o se la voce è «non dovuta», la scansione resta in elenco con l'avviso «Non serve più» (campo calcolato `avviso`: `FIR_ANNULLATO`, `COPIA_GIA_CARICATA`, `NON_DOVUTA`) e la elimina l'utente. Nessun job la scarta o la chiude, nemmeno se il file è identico a quello caricato a mano. Con il FIR annullato il caricamento risponde 409 `COPIA_DIFFERITA_FIR_ANNULLATO`.
- **Al ritorno**: la voce `COPIA_CARTACEA` del riallineamento mostra la scansione salvata e il pulsante «Carica la scansione salvata» (rotta `POST rentri/copie-cartacee/differite/:id/carica`, bloccata in continuità). Il caricamento usa lo stesso caso d'uso del caricamento normale: stesso controllo «già presente» per impronta, stessa gestione dell'esito incerto, quindi ripetibile senza duplicare la copia. La voce si chiude `FATTA`.
- **Mai due invii della stessa copia**: prima di ogni invio (a mano, col clic o dal job) si prenota il numero FIR scrivendo in `fir_copie_cartacee_rentri` una riga con identificativo provvisorio `incerta:...`. Finché la prenotazione è in atto, o l'esito è incerto da meno di 10 minuti, ogni altro invio per lo stesso FIR riceve 409 `COPIA_CARTACEA_ELABORAZIONE_NON_CONCLUSA`, anche con un altro file e anche dopo la caduta del processo; il messaggio dice se è lo stesso file o quale altro, e l'ora da cui riprovare. POST, attesa del limitatore e attesa dell'esito hanno un tetto complessivo di 8 minuti, così la prenotazione non scade con un invio ancora in volo. Ogni nuovo tentativo fa ripartire i 10 minuti. L'elenco dell'ente si legge prima di OGNI invio: se c'è una copia che non conosciamo si chiede all'utente (sotto); se l'ente non risponde non si invia (409 `COPIA_CARTACEA_ELENCO_NON_LEGGIBILE`); se manca il certificato o l'ente rifiuta, si vede quella causa. Un rifiuto certo dell'ente, o un errore nostro prima che il POST parta (certificato, firma, limitatore), libera la prenotazione (la riga resta con `caricata_il` nullo: la tabella non ammette DELETE).
- **Invio senza esito e copia non trovata**: passati i 10 minuti, se l'elenco dell'ente non mostra la copia, l'invio NON si ripete da solo. Il job mette la voce `IN_ERRORE` («Serve una persona») e un clic riceve 409 `COPIA_CARTACEA_POSSIBILE_DOPPIONE`. L'utente controlla sul portale RENTRI e, se vuole, conferma con «Carica lo stesso» (`conferma.nuovoInvio`). Se l'invio non era mai partito, o l'ente l'aveva rifiutato, non serve nessuna conferma.
- **Copia trovata presso l'ente**: se nessun esito di un nostro invio la conferma, non si registra da sola, qualunque sia la data. 409 `COPIA_CARTACEA_DA_VERIFICARE`, con i dati delle copie; nessun invio, né a mano né dal job. L'utente può scaricare ogni copia e risponde: «È questa» (`conferma.copiaRiconosciuta`: si registra con `provenienza = 'ELENCO_ENTE'`, senza inviare) oppure «Nessuna di queste» (`conferma.copieEscluse`: segue la conferma del possibile doppione). Una copia comparsa dopo la risposta fa rifare la domanda.
- **Copia già registrata**: per inviare comunque un'altra scansione, a mano o fra quelle salvate, serve una conferma a parte (`conferma.ancheSeRegistrata`, codici `COPIA_DIFFERITA_COPIA_GIA_REGISTRATA` e `COPIA_DIFFERITA_DA_CONFERMARE`). Se lo stesso file è già confermato dall'esito di un nostro invio, nessuna conferma lo fa ripartire. Se è registrato senza quell'esito (riconosciuto da una persona, o registrato prima di `provenienza`), chi lo ricarica a mano riceve la stessa domanda.
- **Traccia delle conferme**: in `activity_logs`, con utente, numero FIR e impronta del file: `RENTRI_COPIA_CARTACEA_NUOVO_INVIO_CONFERMATO` (scritta prima dell'invio: se non si scrive, non si invia), `RENTRI_COPIA_CARTACEA_RICONOSCIUTA` (scritta nella stessa transazione della copia: o entrambe o nessuna), `RENTRI_COPIA_CARTACEA_NON_RICONOSCIUTA`.
- **Impronta e provenienza**: una scansione passa a `CARICATA` solo se la copia registrata ha la stessa impronta e `provenienza = 'ESITO_INVIO'`. Una copia riconosciuta dall'utente (`ELENCO_ENTE`) o registrata prima di questa colonna (nullo) può essere un altro file: il file salvato resta.
- **Copia caricata a mano**: il job chiude la voce `COPIA_CARTACEA` anche se era già `IN_ERRORE`. La scansione salvata resta con il suo avviso.
- **Caricamento interrotto**: una scansione `IN_CORSO` da oltre 15 minuti (processo caduto) si vede come «Ultimo tentativo non riuscito» e si può ricaricare o eliminare. Prima dei 15 minuti l'eliminazione risponde 409 `COPIA_DIFFERITA_IN_CORSO`.
- **Copie registrate senza FIR**: le copie dei FIR di continuità caricate prima del 24/12/2026 possono essere rimaste scollegate. Procedura in `docs/operazioni/ricollegamento-copie-cartacee.md`, solo con l'approvazione di Graziano.
- **Caricamento automatico**: spento. `RENTRI_COPIA_DIFFERITA_AUTOMATICA` (assente o diverso da `true` = spento, letto a ogni chiamata). Acceso, il job di riallineamento carica da solo le scansioni `DA_CARICARE`/`IN_ERRORE`, e una voce `COPIA_CARTACEA` senza scansione salvata va `IN_ERRORE` («serve una persona»). Non accenderlo prima di aver chiuso L4 e L6: dire che la scansione caricata dopo il ritorno valga come trasmissione nei termini è una scelta legale.

## 4. Cosa dire al cliente

Testo di riferimento (da validare, L8):

> Il collegamento con il RENTRI risulta interrotto secondo le verifiche di WasteFlow. Non è una comunicazione dell'ente. Finché dura, puoi emettere FIR cartacei vidimati con i numeri che hai in scorta: il documento esce con il numero e il QR dell'ente e va stampato in quattro copie. Quando il collegamento torna, WasteFlow prepara l'elenco di ciò che va riallineato (dati dei rifiuti pericolosi, copie cartacee, registro) con scadenze indicative: i termini dopo un disservizio non sono ancora confermati.

Da non dire: che l'ente «ha dichiarato» un disservizio, che le scadenze sono quelle di legge, che il cartaceo di continuità «è valido» (L1, L4).

## 5. Dichiarazione di un SUPER_ADMIN (forzare e revocare)

Quando la sonda è spenta, o l'ente è giù ma il rilevamento non lo vede, un **SUPER_ADMIN** può dichiarare il disservizio per tutta la piattaforma. Non accende la continuità di nessuna azienda: porta i servizi a `NON_DISPONIBILE` e quindi propone la continuità agli ADMIN.

- Dalla pagina «Continuità RENTRI» (form riservato al SUPER_ADMIN, motivo di almeno 10 caratteri) oppure `POST /rentri/stato-ente/dichiarazione` con `{ "stato": "NON_DISPONIBILE", "servizi": ["FORMULARI"], "motivo": "..." }`. Senza `servizi`: tutti.
- La dichiarazione è **fissa**: la valutazione automatica non la scioglie, nemmeno con la sonda che risponde bene. Si toglie solo con `{ "stato": "REVOCA", "motivo": "..." }`, che riporta il servizio a `SCONOSCIUTO` (non afferma che sia operativo: ci pensa la valutazione automatica).
- Ogni dichiarazione è scritta nello storico (`fonte: DICHIARAZIONE`, con il motivo), nell'audit generale e come avviso agli ADMIN. Nell'interfaccia compare come «Segnalazione dell'amministrazione di WasteFlow», mai come verifica.
- Se il servizio è già nello stato richiesto non si scrive nessun evento (`GIA_IN_STATO`). 409 se una valutazione è in corso: riprovare dopo qualche secondo.

## 6. Come leggere lo storico

`GET /rentri/stato-ente/storico?servizio=FORMULARI&limite=50` (anche nella pagina, sezione «Storico delle transizioni»). Una riga per transizione, dalla più recente: servizio, da → a, quando, **fonte**, motivo.

| Fonte           | Significato                                                                                                                                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SONDA`         | la decide la sonda (`SONDE_FALLITE`, `SONDA_WARNING`, `RIPRESA`, `RIENTRO_COMPLETO`, ...)                                                                         |
| `PASSIVO`       | la decidono gli esiti reali delle aziende (`QUOTA_INDISPONIBILE`, `QUOTA_LENTO`, ...); è anche la fonte di una transizione «ricostruita» dopo un riavvio di Redis |
| `DICHIARAZIONE` | un SUPER_ADMIN (§5), con il suo motivo                                                                                                                            |
| `SCADENZA`      | tornato a `SCONOSCIUTO` perché senza sonda attiva non c'è più nessuna evidenza di guasto da 15 minuti (`NESSUNA_EVIDENZA_RECENTE`)                                |

Lo storico è globale (nessun dato di aziende o utenti) ed è la prova che WasteFlow può esibire (L5): dice quando WasteFlow ha rilevato il guasto e con quale fonte, **non** che l'ente lo abbia dichiarato. Il messaggio dell'ente, se c'è, è riportato come tale («Messaggio pubblicato dall'ente sul servizio: ...»).

## 7. Alla chiusura: il riallineamento

L'ADMIN chiude la continuità quando l'ente è tornato (banner verde, o dalla pagina). Alla chiusura WasteFlow costruisce l'**elenco di riallineamento** del periodo (idempotente: rigenerarlo non crea doppioni) e manda un avviso agli ADMIN. Ogni voce ha un tipo, uno stato, una scadenza **indicativa** e un'esecuzione, **automatica** o **a gesto**.

| Tipo                         | Esecuzione                                                                 | Cosa fare                                                                                                                                                                                                                                                                            |
| ---------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TRASMISSIONE_PERICOLOSO`    | **a gesto** (L9)                                                           | FIR cartaceo con rifiuto pericoloso emesso nel periodo. Scadenza: chiusura + 5 giorni (indicativa). Finché L9 non è chiuso WasteFlow non trasmette niente: l'ADMIN decide, e se la trasmissione non è dovuta (o è assorbita dal registro) usa «Segna come non dovuta» con il motivo. |
| `COPIA_CARTACEA`             | **a gesto** (automatica solo con `RENTRI_COPIA_DIFFERITA_AUTOMATICA=true`) | L'azienda è fra i trasportatori: caricare la scansione della copia dalla pagina delle copie cartacee, oppure «Carica la scansione salvata» se è stata salvata in continuità (§3-bis). Scadenza: chiusura + 30 giorni (indicativa, L4).                                               |
| `NUMERO_DA_ANNULLARE`        | **a gesto**                                                                | FIR cartaceo annullato in continuità: il numero vidimato va annullato presso l'ente (L7).                                                                                                                                                                                            |
| `OPERAZIONE_SOSPESA`         | **a gesto**                                                                | Non viene generata (nessun dato da cui ricavarla: i 409 non si registrano). L'elenco lo dice in una nota: le operazioni rifiutate in continuità vanno ripetute dal dettaglio del FIR.                                                                                                |
| `FIR_DIGITALE_DA_VERIFICARE` | automatica                                                                 | FIR digitale rimasto a metà durante il guasto (sincronizzazione in corso o fallita, transazione in attesa, nessun numero): il job cerca il formulario per numero presso l'ente e, se c'è, lo adotta. Un rifiuto definitivo lo chiude come non dovuto.                                |
| `TRASMISSIONE_REGISTRO`      | automatica                                                                 | Annotazioni del registro rimaste «da trasmettere»: il job le fa trasmettere con il caso d'uso del registro (solo se gli invii sono accesi) e verifica che non ne restino.                                                                                                            |

Le voci automatiche (`FIR_DIGITALE_DA_VERIFICARE`, `TRASMISSIONE_REGISTRO`) sono coperte dall'oracolo di K8b, non dall'E2E.

Il job di riallineamento gira **ogni 5 minuti**, a rotazione sulle aziende (al massimo 5 per giro), solo con il servizio operativo e a continuità chiusa; con `LENTO` o `IN_RIPRESA` aspetta. Ogni voce è presa in carico con un lock a scadenza (10 minuti): un worker caduto lascia la voce riprendibile.

Stati: `DA_FARE`, `IN_CORSO`, `FATTA`, `FATTA_ALTROVE` (già fatta da altri percorsi), `NON_DOVUTA`, `IN_ERRORE`. Un errore ritentabile si ripete fino a 5 volte; poi `IN_ERRORE` con codice e messaggio nella voce: «Riprova» (ADMIN e OPERATOR) la riporta a `DA_FARE`. Codici da conoscere: `RENTRI_FORMULARIO_NON_TROVATO` (l'ente non ha il formulario: serve una decisione umana, non una nuova creazione), `RENTRI_NUMERO_FIR_DIVERSO` (il FIR è già legato a un numero diverso dal vidimato), `RIALLINEAMENTO_ERRORE_ESECUZIONE`. Un motivo di chiusura (`motivoChiusura`) è sempre scritto, anche per le chiusure di sistema.

**Gestire le voci a gesto.** Dalla pagina «Continuità RENTRI», sezione «Riallineamento dopo la continuità»: ogni voce a gesto porta l'etichetta «Serve un tuo gesto», la scadenza indicativa e il link al FIR. Si lavora in ordine di scadenza; le voci aperte stanno prima di quelle chiuse. Una voce a gesto non viene mai eseguita dal job: resta `DA_FARE` finché non la si chiude a mano (o la si segna non dovuta). Le voci aperte di un periodo precedente compaiono ancora, con l'etichetta «Periodo precedente». Un avviso arriva a due giorni dalla scadenza e a scadenza passata (una volta per voce).

## 8. Cosa resta da verificare (§7 del piano)

Nessuno di questi punti blocca la fake; tutti vanno chiusi **prima** di accendere qualcosa verso l'ente reale.

|     | Domanda                                                                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L1  | Esiste una procedura ufficiale di malfunzionamento (comunicazione, attestazione, avviso sul portale) da cui dipende la legittimità del cartaceo? Chi la dichiara?                                                                                                                                            |
| L2  | Scorta esaurita con la vidimazione giù: quale alternativa ammette la norma? Oggi l'emissione si ferma.                                                                                                                                                                                                       |
| L3  | Un FIR digitale già in viaggio può proseguire su carta? Con quale documento e come si chiude all'ente? Oggi non viene convertito.                                                                                                                                                                            |
| L4  | I termini (registro, dati dei pericolosi, copia cartacea, quarta copia) decorrono dal disservizio o dal ritorno? Oggi sono dalla chiusura, configurabili e marcati «indicativi».                                                                                                                             |
| L5  | Basta lo storico di WasteFlow come evidenza, o serve una prova dell'ente? Per quanto va conservato?                                                                                                                                                                                                          |
| L6  | Quattro copie: chi le tiene e per quanto; la scansione vale come trasmissione della copia? Conservazione dell'originale.                                                                                                                                                                                     |
| L7  | Un numero vidimato annullato in continuità va annullato presso l'ente al ritorno o basta l'annullo locale?                                                                                                                                                                                                   |
| L8  | Il rilevamento è un aiuto, non una dichiarazione: testi di banner, PDF («emesso durante l'indisponibilità...») e contratto da validare.                                                                                                                                                                      |
| L9  | Come si trasmettono i dati di un FIR pericoloso cartaceo: stesso endpoint con dati compilati in locale, o assorbiti dal registro? Fino ad allora è una voce a gesto (decisione del 10/12: resta a gesto finché il legale non risponde; nessun codice da scrivere, la voce non viene trasmessa da WasteFlow). |

## 9. Cosa NON è acceso in produzione

- **La sonda** (`RENTRI_SONDA_ENTE_ATTIVA`): passata vuota dal compose. Qualsiasi valore diverso da `true` la spegne. Senza sonda resta solo il segnale passivo e lo stato scade a `SCONOSCIUTO` dopo 15 minuti senza nuovi fallimenti.
- **I cron accorciati** (`RENTRI_SONDA_CRON`, `RENTRI_VALUTAZIONE_CRON`, `RENTRI_RIALLINEAMENTO_CRON`) e le soglie ridotte dell'e2e: non passati; valgono i default.
- **Le soglie** (`RENTRI_CONTINUITA_*`, `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`) sono stime prudenti, non norma.
- **Il caricamento automatico delle scansioni salvate** (`RENTRI_COPIA_DIFFERITA_AUTOMATICA`): passato vuoto dal compose, spento (L4 e L6 aperti). Resta il caricamento con il clic.
- **Nessuna chiamata verso l'ente reale** da parte di continuità e riallineamento: provati solo contro la fake.
- **Nessun avviso email o push**: solo in app. Le email del disservizio esistono ma sono spente: `RENTRI_AVVISI_EMAIL_ATTIVI` (vedi «Avvisi email»).

Per accendere la sonda in un ambiente reale, dopo il demo e dopo i punti di §8: `RENTRI_SONDA_ENTE_ATTIVA=true` e `RENTRI_ENV_TENANT_ID` di un'azienda con credenziale propria (oggi il compose di produzione non la passa: va aggiunta prima); poi tarare le soglie sui tempi veri.

## 9-ter. Avvisi email

Dietro `RENTRI_AVVISI_EMAIL_ATTIVI` (solo il valore esatto `true` accende; assente o spento = comportamento di prima: avvisi in app e escalation email com'erano). Il testo nasce dal rilevamento di WasteFlow e non è validato dal legale (L5, L8): non accenderlo prima.

- **Quando**: alla transizione a NON_DISPONIBILE di un servizio (una email per azienda e per evento) e col promemoria di continuità accesa da oltre 24 ore con l'ente di nuovo operativo (una ogni 24 ore per periodo, chiave con scadenza 24 h).
- **A chi**: una email a testa agli ADMIN attivi dell'azienda (`DestinatariAdminAziendaService.emailAdmin`, stessa regola della conservazione), per le aziende col modulo `rentri`. Azienda senza ADMIN: nessuna email, warn e segnalazione a Bugsink con il solo id azienda (una volta per evento o giorno).
- **Dedup**: chiavi Redis `rentri:ente-email:{azienda}:{evento}` e `rentri:continuita-email:{azienda}:{periodo}`, `SET NX EX 36h`, quindi una sola email anche con più istanze o con l'evento riletto a ogni giro. Redis giù = nessuna email, si riprova al giro dopo. SMTP fallito per tutti i destinatari = chiave rilasciata e nuovo tentativo; fallito solo per alcuni = gli altri hanno ricevuto, nessun nuovo invio.
- **Escalation**: con il flag acceso il tipo `RENTRI_ENTE_NON_DISPONIBILE` è escluso dall'escalation email (niente doppioni né k² email).
- **Testo**: servizio coinvolto, ora e conseguenze operative, «secondo le verifiche di WasteFlow»; mai numeri di FIR, dati di altre aziende, nome dell'azienda nell'oggetto, il testo libero della dichiarazione o il messaggio dell'ente, né frasi su termini, proroghe o legittimità del cartaceo (L1, L4, L8). Template `apps/backend/src/infrastructure/email/templates/avviso-ente-rentri.hbs`.
- `EMAIL_INVII_SOSPESI=true` blocca comunque l'invio (lo applica `EmailService`).

## 9-bis. Rilascio della migration

La migration `20261212100000_continuita_rentri` imposta `lock_timeout = '5s'` e aggiunge una colonna e due indici su tabelle esistenti (`firs`, `rentri_numeri_vidimati`). Se durante il deploy un'altra transazione tiene il lock oltre 5 secondi, la migration fallisce e Prisma la segna come «failed»: il backend non riparte con le migration pendenti.

Cosa fare:

1. Leggere l'errore nel log del job di deploy (`lock timeout` atteso).
2. Verificare che nessuna parte della migration sia rimasta applicata (è in una sola transazione: non dovrebbe).
3. Segnarla come annullata con `npx prisma migrate resolve --rolled-back 20261212100000_continuita_rentri` (con lo stesso utente del deploy) e rilanciare il deploy in un momento di traffico basso.

Non usare mai `migrate reset`.

## 10. Per chi mantiene l'e2e

Lo spec è `e2e/tests/rentri/rentri-continuita.spec.ts`, nella passata 3 della CI (`tests/rentri`, un solo worker, fake RENTRI). Il rilevamento provato è quello vero: il backend del collaudo gira con la sonda accesa e gli intervalli accorciati, **solo** nel passo «Avvia il backend — passata 2» di `.gitea/workflows/ci.yml`.

| Variabile (solo collaudo)            | Collaudo                                                   | Default          |
| ------------------------------------ | ---------------------------------------------------------- | ---------------- |
| `RENTRI_SONDA_ENTE_ATTIVA`           | `true`                                                     | assente (spenta) |
| `RENTRI_ENV_TENANT_ID`               | id dell'azienda di prova (letto dal database dopo il seed) | assente          |
| `RENTRI_SONDA_CRON`                  | `*/5 * * * * *`                                            | ogni 2 minuti    |
| `RENTRI_VALUTAZIONE_CRON`            | `*/5 * * * * *`                                            | ogni minuto      |
| `RENTRI_RIALLINEAMENTO_CRON`         | `*/10 * * * * *`                                           | ogni 5 minuti    |
| `RENTRI_CONTINUITA_LATENZA_LENTA_MS` | `1500`                                                     | 5000             |
| `RENTRI_CONTINUITA_RIENTRO_S`        | `4`                                                        | 600              |
| `RENTRI_CONTINUITA_FINESTRA_S`       | `20`                                                       | 300              |
| `RENTRI_RIPARTENZA_MINUTI`           | `1`                                                        | 15               |

I tre cron sono variabili nuove, validate (sei campi cron; un valore non valido ripiega sul default con un avviso) e dichiarate «solo collaudo» in `infrastruttura-prod.guard.spec.ts`: il compose di produzione non le passa.

Regole da rispettare scrivendo altri spec che toccano lo stato dell'ente:

- **La fake gestisce un solo guasto alla volta** (`POST /__controllo/guasto`, K1): un secondo guasto sostituisce il primo. Gli spec che lo usano girano in serie e **tolgono sempre il guasto** in `afterEach` (`togliGuastoFake`), anche se falliscono. `servizio` è il prefisso della fake (`formulari`, `ca-rentri`, ...), `stato` lo status da rispondere, `ritardo_ms` il ritardo.
- **Ogni test chiude la continuità e attende che tutti i servizi siano `OPERATIVO`** prima di finire: altrimenti i file successivi della passata (alfabeticamente dopo `rentri-continuita`) trovano rotte bloccate (409) o un banner acceso.
- **Da `LENTO` si torna `OPERATIVO` in due modi**: con esiti reali nella finestra sotto la quota di rientro (`RIENTRO_LENTO`, fonte passiva), oppure con la sola sonda (`RIENTRO_LENTO_SONDA`, fonte `SONDA`): sonda accesa, ultima risposta non `Warning`, almeno `RENTRI_CONTINUITA_SONDE_OK` esiti ok consecutivi, un'intera finestra trascorsa dall'ingresso in `LENTO` e, se c'è traffico, la sua quota di lenti sotto la soglia di rientro. Senza traffico e con la sonda spenta il servizio resta `LENTO` (non c'è nessun segnale per uscirne). L'e2e genera comunque traffico con `GET /rentri/formulari` mentre attende (`attendiTuttiOperativi({ traffico: true })`).
- **La scorta**: ogni esecuzione dello spec consuma un numero vidimato. `NUMERI_IN_SCORTA` in `e2e/utils/rentri-dati.ts` (10) deve coprire lo spec, il trasbordo parziale e le ripetizioni in locale.
- Il FIR emesso dallo spec è registrato per il teardown globale (prefisso della run sul produttore e sul destinatario).

Eseguire in locale (porte 55941-55949 e 56941-56949 per non collidere con altri stack): Postgres, Redis, fake (`tools/rentri-fake`, `RENTRI_FAKE_COMPLETAMENTO_AUTOMATICO=1 RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA=1`), migrazioni, `seed:rbac`, `seed-test-user.ts`, backend con le variabili sopra, frontend servito dal `nginx.conf` di produzione, `e2e/scripts/prepara-rentri.ts`, poi `npx playwright test -c e2e/playwright.config.ts --project=chromium --workers=1 tests/rentri/rentri-continuita.spec.ts`. Il passo «Avvia il backend» della CI è la ricetta di riferimento.
