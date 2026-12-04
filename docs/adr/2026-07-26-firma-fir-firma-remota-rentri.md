# ADR — La firma del FIR usa la firma remota RENTRI

**Data:** 2026-07-26
**Stato:** Accettata (decisione del committente)
**Contesto normativo:** eIDAS (Reg. UE 910/2014), D.M. 59/2023 art. 7 c. 3, DPCM 22/2/2013

## La domanda

Si può dare all'amministratore dell'azienda cliente la facoltà di caricare un
proprio certificato (contratto QTSP) da usare per firmare i formulari?

## Il vincolo che decide

**Una firma è qualificata solo se la chiave privata resta sotto controllo
esclusivo del firmatario** (eIDAS art. 3 p. 12 e Allegato II).

Se il cliente carica un `.p12` sul nostro server e noi firmiamo per suo conto,
quel controllo non esiste più: la chiave è accessibile a chi amministra il
server e a chiunque lo comprometta. La firma resta valida come operazione
crittografica ma **decade da qualificata**, e su un documento che vale in caso
di contestazione una firma non qualificata è peggio di nessuna firma, perché
dà una falsa sicurezza a chi la vede.

Aggravante specifica di questo progetto: oggi le credenziali RENTRI sono
cifrate a riposo con **un unico segreto applicativo condiviso**
(`RENTRI_CREDENTIAL_ENC_KEY`, variabile d'ambiente, nessun KMS, nessuna chiave
per tenant). Custodire anche le chiavi di firma di tutti i clienti dietro quel
singolo segreto sarebbe un bersaglio sproporzionato.

## Cosa dice il contratto RENTRI (verificato)

- RENTRI **non firma nulla**: `POST /{numero_fir}/hash` restituisce il
  `digest_to_sign`, la firma la calcola il chiamante con la chiave privata,
  e la si rimanda con `POST /{numero_fir}/acquisizione-firma`.
- Il contratto **non usa mai** le parole «qualificata», «avanzata» o
  «sigillo» (grep negativo su tutti e tre gli YAML). L'unico vincolo esplicito
  è il rinvio all'**art. 7 c. 3 del D.M. 59/2023**: se il certificato è
  intestato a una persona giuridica «deve riferirsi al soggetto firmatario».
  Coerentemente l'ente estrae dal certificato il **codice fiscale della persona
  fisica** (`identificativo_firmatario`), non quello aziendale.
- Esiste una terza via: `POST /{numero_fir}/invia-a-dispositivo`, che prende un
  `credentials_id` creato tramite le «API Firma remota RENTRI». In questa via
  **la chiave non passa mai da noi**.

## Decisione

1. **Si usa la firma remota RENTRI** (`invia-a-dispositivo` + `credentials_id`).
   È nativa dell'ente, non richiede all'azienda di procurarsi un contratto QTSP,
   e soprattutto non ci rende custodi di chiavi altrui.
2. **L'integrazione con un QTSP terzo via API CSC** (Cloud Signature
   Consortium — Aruba, InfoCert, Namirial) resta **opzionale, per sviluppi
   futuri**: serve all'azienda che ha già un proprio contratto e vuole usarlo.
3. **L'upload di una chiave privata per la firma non si fa.** Né ora né come
   scorciatoia temporanea.

Ciò che l'amministratore del tenant configura è quindi **una credenziale di
firma remota**, non un certificato con chiave: molto vicino a quanto chiesto,
senza spostare la custodia.

## Perché non il token USB come via principale

Il browser non dialoga con un token USB: servirebbe un software installato su
ogni postazione, con driver PKCS#11 e permessi IT del cliente. La via storica
(applet Java) è rimossa dai browser da anni. Per un SaaS multi-tenant con
utenti eterogenei non è percorribile come modalità primaria. Resta possibile
come ripiego manuale (scarica, firma in locale, ricarica) per il cliente che ha
già quel flusso.

## AGGIORNAMENTO 2026-07-26 (stessa giornata) — fonti autentiche recuperate

Due ricerche successive hanno chiuso gran parte delle lacune. Quanto segue è
**letto da fonti primarie**, non dedotto.

### Il testo dell'art. 7 c. 3 NON prescrive la firma qualificata

Testo letterale (D.M. 4 aprile 2023 n. 59, pubblicato in G.U. 126 del
31/05/2023, recuperato da un PDF a testo estraibile e riletto direttamente):

> «Il formulario viene aggiornato da parte degli operatori tramite i sistemi
> gestionali da essi adottati, in modo da assicurare la progressiva
> compilazione e la sottoscrizione dello stesso, nelle diverse fasi del
> trasporto. La sottoscrizione del formulario digitale da parte degli operatori
> coinvolti nelle diverse fasi del trasporto è effettuata mediante l'utilizzo di
> **strumenti di sottoscrizione elettronica, conformi alla normativa vigente e
> secondo le specifiche tecniche di cui all'articolo 8**.»

Il comma **non nomina** firma qualificata, avanzata o sigillo: è una formula
aperta che rinvia alle specifiche tecniche pubblicate sul portale RENTRI
(art. 8) e ai decreti direttoriali (art. 21). **Il requisito vincolante non sta
nel decreto.**

**Attenzione alla citazione del contratto RENTRI** (`formulari.yaml:567-571`):
«L'art. 7 c.3 ... prevede che il FIR sia sottoscritto da parte degli operatori
coinvolti nelle diverse fasi del trasporto, **per cui** se il certificato di
firma è intestato ad una persona giuridica deve riferirsi al soggetto
firmatario». La prima parte è citazione fedele; la regola sul certificato è
introdotta da «per cui» ed è una **deduzione operativa di RENTRI**, non testo
del decreto. Resta vincolante in pratica (l'API la applica), ma non è una
prescrizione di legge.

### Il flusso di firma remota RENTRI esiste ed è documentato

Fonte: PDF ufficiali degli incontri di formazione RENTRI per Software House
(11° incontro 25/09/2025, 12° incontro 22/10/2025), scaricabili da
`demoapi.rentri.gov.it/docs/eventi/`. Gruppo API **`ca-rentri`**, disponibile
da luglio 2024.

**Boarding** (una volta per unità locale, o alla scadenza del certificato):
1. Il rappresentante dell'operatore chiede sul **portale** l'abilitazione al
   boarding → ottiene **QR Code + PIN**. *Passo umano, non automatizzabile.*
2. `GET /ca-rentri/v1.0/credentials/boarding/{qrcode_token}` — verifica token
3. `POST /ca-rentri/v1.0/credentials` — crea le credenziali, le associa
   all'unità locale, registra dispositivo e app per le notifiche

**Firma**:
1. `POST /formulari/v1.0/{numero_fir}/hash` → hash da firmare
2. `POST /ca-rentri/v1.0/credentials/authorize`
3. **Il servizio notifiche RENTRI manda una richiesta di conferma al
   dispositivo** dell'utilizzatore
4. `PUT /ca-rentri/v1.0/credentials/authorize-confirmation`
5. `POST /ca-rentri/v1.0/credentials/sign-hash`
6. `POST /formulari/v1.0/{numero_fir}/acquisizione-firma`

**La chiave non passa mai da noi**: la firma è apposta da `sign-hash` lato CA
RENTRI, previa conferma dell'utente sul proprio dispositivo. È esattamente il
modello scelto.

> **Correzione 2026-10-23**: il percorso del contratto è
> `POST /ca-rentri/v1.0/signatures/sign-hash` (`docs/contracts/rentri/ca-rentri.yaml`
> riga 2019); `/credentials/sign-hash` non esiste. Allineati al contratto anche
> `credentials/info` (`cert.certificates[]`) e `credentials/authorize`/`authorize-check`:
> `authorize` restituisce `handle` (`sad`/`expires_in` solo se concessa), `authorize-check`
> risponde 202 in attesa, 200 con `sad`, 400 scaduta, 403 non concessa, 422 notifica
> non inviata. Resta non verificato solo il formato della firma (la fake firma con
> RSA, l'ente con ECDSA).

### Il certificato: correzione a quanto scritto sopra

- È un certificato di **tipo sigillo, «M.O. 16»** (Modalità Operative allegate
  al D.D. 143/2023), emesso dalla **CA RENTRI**.
- È **riferito all'Operatore**, non alla singola persona fisica né al
  dispositivo. Questo **attenua** l'inferenza «serve un certificato di persona
  fisica» riportata nella versione originale di questo ADR: per la via nativa
  RENTRI non è così.
- **Utilizzabile solo in connettività e solo dentro RENTRI**, non per altri usi.
- Protetto da **2FA**.
- Da non confondere con il **certificato di interoperabilità**, quello che
  firma i JWT di autenticazione verso le API — sono due oggetti distinti.

### Lacune ancora aperte

- **Nessun OpenAPI pubblico** per `ca-rentri`: la documentazione vive in una
  pagina che richiede rendering JavaScript. Va consultata a mano nel browser o
  richiesta al supporto RENTRI.
- **Nessun endpoint per elencare o revocare** un `credentials_id`: solo
  creazione.
- **Relazione fra `ca-rentri` e `invia-a-dispositivo`**: i documenti letti non
  menzionano quest'ultimo. Ipotesi plausibile — che sia un involucro che esegue
  internamente l'intera sequenza — **non confermata da alcuna fonte**.
- **Tempo concesso all'utente per autorizzare**: non documentato.
- **Costo e durata del certificato**: non trovati.

Esiste inoltre un **rollback dell'ultima firma**, utilizzabile solo per errore
materiale, entro pochi minuti e solo se l'xFIR non è stato scaricato: segnale
che l'ente si aspetta che il chiamante conosca l'esito rapidamente.

## Cosa NON era stato verificato al momento della decisione

Questi due punti sono lacune reali, non dettagli: determinano cosa si
implementa.

1. **Il testo autentico del D.M. 59/2023 art. 7 c. 3.** I PDF ufficiali
   (Gazzetta Ufficiale, MASE, RENTRI) sono scansioni non estraibili. È la norma
   che stabilisce se serva un certificato di persona fisica e se un sigillo
   aziendale sia ammesso. Da leggere da fonte autentica.
2. **Le «API Firma remota RENTRI».** Il contratto le cita per nome ma **senza
   URL, versione o documento**, e non c'è alcun endpoint qui per creare o
   interrogare un `credentials_id`. Inoltre `invia-a-dispositivo` risponde 200
   senza corpo: **nessun id di transazione, nessun webhook**, quindi il
   contratto non dice come sapere se l'utente ha poi autorizzato sul
   dispositivo. Da chiedere all'ente.

Una fonte di settore (wastezero.it) elenca tre tipologie ammesse — firma
qualificata, firma avanzata CIE/CNS, certificato di firma remota RENTRI con OTP
su app — coerenti con questa decisione, **ma è una fonte secondaria**: vale come
indizio convergente, non come accertamento.

## Conseguenze sul lavoro già pianificato

- **R3 Task 3** («orchestrazione scrittura + firma») va riscritto: presuppone
  di riusare il meccanismo di firma interno di P3. Con questa decisione il
  compito diventa orchestrare `invia-a-dispositivo` e attendere l'esito, non
  calcolare una firma.
- Il provider `qes` (`qes-signature.provider.ts`) resta uno **stub che lancia
  sempre eccezione**. Con questa decisione non è più la strada principale: va
  o rimosso o marcato esplicitamente come ramo futuro (opzione 2), mai lasciato
  a suggerire una capacità che non c'è.
- La firma del ciclo di vita interno (provider sandbox, chiave effimera,
  `FIRMA-NON-QUALIFICATA`) **non acquista valore legale** per effetto di questa
  decisione: resta una firma applicativa interna. La decisione riguarda la
  firma del formulario verso l'ente.

## Addendum 04/12/2026 — credenziale di firma per persona (app campo, C1)

**Decisione.** Ogni persona (autista con utente, operatore d'ufficio) può avere la **propria**
credenziale CA-RENTRI. Chi firma usa la credenziale personale ATTIVA; se non ne ha, quella
dell'azienda; **mai** quella dell'azienda dopo un rifiuto dell'ente sulla personale. Resta valido
tutto il resto di questa decisione: la chiave privata e il PIN non passano mai da noi, e il nostro
backend non chiama mai `authorize-confirmation`.

**Perché.** La firma remota è un atto della persona che conferma sul proprio telefono: con una sola
credenziale per azienda, ogni firma risulta di chi ha fatto il boarding, non di chi guida o emette.
Con la credenziale per persona l'app RENTRI FIR Digitale chiede la conferma alla persona giusta.

**Che cosa si salva.** Solo il `credentials_id` (9 caratteri, non è un segreto: la chiave sta
nell'HSM di RENTRI), lo stato letto dall'ente, il numero di unità locali abilitate e chi l'ha
collegata. Non si salvano codice fiscale, nome restituito dall'ente, elenco delle unità locali né
alcun PIN. In elenco il codice è mascherato (`******123`), completo solo nel dettaglio per gli
amministratori. La credenziale non si cancella mai: la revoca è un UPDATE, così le firme già
apposte restano tracciabili.

**Regole.**
- **Verifica obbligatoria** a ogni collegamento e sostituzione (`GET /ca-rentri/v1.0/credentials/{credentials_id}/status`,
  ca-rentri.yaml:754): stato `Attivo`, `user_name` uguale al codice fiscale della persona,
  `is_abbinato_solo_soggetto` falso. Ente irraggiungibile: non si salva nulla.
- **Una sola attiva** per persona e per codice nell'azienda (indici unici parziali).
- **Sessione di firma**: salva `credentials_id` e `credenziale_persona_id`; una ripresa usa SEMPRE la
  credenziale della sessione, qualunque sia chi riprende, perché la richiesta sul telefono è stata
  fatta per quella.
- **Revoca automatica**, nella stessa transazione, quando l'autista è disattivato; a mano o dalla
  «Verifica ora» quando l'ente non la considera più attiva. La revoca non chiama l'ente.
- **Gestione** solo ADMIN e SUPER_ADMIN (ruolo effettivo nell'azienda selezionata). L'app campo ha
  una scheda in sola lettura.
- Audit: `CREDENZIALE_FIRMA_PERSONA_REGISTRATA`, `_SOSTITUITA`, `_REVOCATA`, `_VERIFICATA`,
  `_REVOCATA_AUTOMATICA`, scritti nella stessa transazione e senza codice fiscale né codice completo.

**Stato della prova.** Costruito e provato **solo sulla fake RENTRI**; nessuna chiamata all'ente
reale e nessun interruttore in produzione (vale il gate della checklist demo). Non provato sull'ente:
che il JWT dell'azienda sia ammesso su `/status` di una credenziale di persona, il comportamento di
`authorize` e `sign-hash` con una credenziale di persona, il contenuto reale di `user_name` (per le
credenziali abbinate al solo soggetto può essere nullo: in quel caso si rifiuta come personale).

**Fuori da C1.** Boarding con QR e PIN e app come dispositivo CA-RENTRI (C2); firma dall'app (C3);
`invia-a-dispositivo`; verifica periodica automatica; il certificato di interoperabilità (JWT), che
resta dell'azienda.
