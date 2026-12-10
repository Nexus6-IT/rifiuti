# Piano K (pila 8): modalità di continuità quando l'ente RENTRI non è disponibile

Data: 08/12/2026. Base: `origin/master` `31225076` (conservazione fusa, PR #153). Solo piano: questo file è l'unica modifica del branch `docs/piano-continuita`. Si implementa nella pila 8, **solo su fake**.

Fonti:
- programma di prodotto dell'11/09, §4.3 («rilevare l'indisponibilità e guidare il passaggio assistito al cartaceo previsto dalla norma») e §5 (automazione visibile e reversibile);
- piano della pila 7, sezione P e Q2 = A (decisione di Graziano dell'08/12: piano ora, su fake, implementazione nella pila 8);
- decisioni già prese, che qui non si ridomandano:
  - 31/10: esclusione dall'invio automatico e interruttore di emergenza del registro;
  - 18/11: FIR in viaggio, copie cartacee per ultime;
  - 21/11: interruttore invii registro spento = fermi solo i nuovi invii, non la ripresa degli esiti;
  - 28/11: scorta → emissione; in MANUALE il consumo della scorta arriva col pezzo PDF/QR; un FIR annullato lascia il numero consumato; numero restituito diverso = FIR fermo;
  - 04/12: termine dei pericolosi indicativo e configurabile (`RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`);
  - 07/12: esito incerto (ricerca e adozione solo se il candidato è unico), copie RENTRI «Da gestire»;
  - 07/12, conservazione D4: i FIR cartacei restano fuori dalla conservazione;
- ADR `2026-11-28-numero-vidimato-e-progressivo-locale.md`, `2026-12-04-copie-cartacee.md`, `2026-12-04-quarta-copia-digitale.md`, `2026-12-04-trasmissione-dati-fir-pericolosi.md`;
- contratti `docs/contracts/rentri/*.yaml` (`GET /status` di ogni servizio, `StatusResponse` con `Ok`/`Warning`/`Planned`, `warnings`, `planned_notices`).

---

## 1. Obiettivo e perimetro

**Obiettivo.** Quando l'ente RENTRI non risponde, l'azienda continua a lavorare: WasteFlow se ne accorge, lo dice a tutti con un banner, propone all'ADMIN di passare alla **modalità di continuità** e da lì guida l'emissione di **FIR cartacei vidimati** (numero dalla scorta già vidimata, QR dell'ente sul PDF, quattro copie). Quando l'ente torna, WasteFlow costruisce l'elenco di ciò che va **riallineato** (trasmissioni, copie, operazioni sospese), con un ordine, delle scadenze e azioni idempotenti, e lo porta a termine in automatico dove sa farlo e con l'utente dove serve un gesto.

**Cosa sì**
- Rilevamento dell'indisponibilità per servizio (`formulari`, `vidimazione-formulari`, `dati-registri`, `anagrafiche`, `ca-rentri`, `codifiche`): segnale passivo dagli esiti reali dei client, più una sonda su `GET /status`, con isteresi. Tre gradi: operativo, **lento** (degradato), **non disponibile**; più «manutenzione programmata» letta da `planned_notices`.
- Storico delle transizioni dell'ente, conservato come evidenza (§7, L5).
- Modalità di continuità **per azienda**, con periodo aperto e chiuso, chi e perché.
- FIR cartaceo vidimato: consumo della scorta, numero dell'ente e QR sul PDF. È il pezzo «PDF/QR» promesso dalla decisione del 28/11, che oggi **non c'è** (§2).
- Blocco motivato delle operazioni digitali che richiedono l'ente.
- Pausa dei job verso l'ente quando non è disponibile, e ripartenza graduale.
- Riallineamento: elenco per periodo, ordine, idempotenza, conflitti, scadenze, avvisi.
- Fake: guasti per servizio, lentezza, connessione chiusa, stato `/status` pilotabile.
- Frontend: banner globale, pagina «Continuità RENTRI», indicazioni nel FIR.

**Cosa no** (vedi §8)
- RENTRI reale: niente si accende verso l'ente vero. La sonda è spenta di default (`RENTRI_SONDA_ENTE_ATTIVA` assente).
- Decisioni legali: il piano le elenca (§7) e lascia i termini **configurabili e marcati «indicativi»**, come per i pericolosi.
- Cambiare la modalità di legame (AUTOMATICA/IBRIDA/MANUALE) dell'azienda: la continuità è uno stato temporaneo sopra la modalità, non una quarta modalità.
- Conservazione dei FIR cartacei (decisione D4 del 07/12).

---

## 2. Stato attuale verificato su master

| Cosa | Dove | Stato |
|---|---|---|
| Scorta di numeri vidimati | `rentri_numeri_vidimati` (`RentriNumeroVidimato`, stati `DISPONIBILE`/`USATO`/`ANNULLATO`, `qr_code_bytes`), `application/rentri/scorta/*`, `RentriRifornimentoScortaJob` (ogni 30 min) | Fatto. Consumo all'emissione in `FIRPrismaRepository` (stessa transaction, `FOR UPDATE SKIP LOCKED`), errore `SCORTA_RENTRI_VUOTA`. |
| Consumo in MANUALE | `RisolviNumeroVidimatoPerEmissione.perTenant` | **Non c'è**: in MANUALE o senza certificato restituisce `null`, nessun consumo. L'ADR del 28/11 lo rimanda al «pezzo PDF/QR». |
| QR dell'ente sul PDF | `infrastructure/rentri/qr/qr-vidimazione.ts`, `api/pdf/pdf.controller.ts` (`qrDelFir`), `application/ritiri/stampa-ritiri.service.ts` | **Collegato a un campo mai valorizzato**: si legge `FIR.rentriQrCodeBytes`, che nessun flusso scrive. Il numero consumato e i suoi byte stanno in scorta (`trovaConsumatoDaFir`) e il PDF non li legge. Il piano della pila 7 diceva «ci sono già»: vale per la scorta e per il disegno del QR, non per il collegamento. |
| Numero sul PDF | `infrastructure/pdf/definizione-fir.ts` (`rentriNumeroFir \|\| firNumber`, copie 1-4 «Copia n di N») | Fatto per il digitale legato; per il cartaceo vidimato manca il numero della scorta. |
| Modalità di legame | `Tenant.rentriModalitaLegame` (AUTOMATICA/IBRIDA/MANUALE), `TrasmettiFIRSecondoModalitaUseCase` | Fatto. In MANUALE nulla parte da solo. |
| Resilienza HTTP | `rentri-http-resilienza.ts` (403 mai, 429 `Retry-After`, 423/5xx backoff), `TrasmissioneRentriIncertaError`, limitatore per azienda `RentriRateLimiterService` con `conRateLimiterPerTenant` | Fatto, ma **reattivo per singola richiesta**: nessuno aggrega gli esiti fra aziende e nessuno sa che l'ente è giù. |
| Interruttori | `RENTRI_REGISTRO_INVII_ATTIVI`, `RENTRI_ESPORTAZIONI_AUTOMATICHE_ATTIVE` (letterale `false` = spento) | Fatti. Fermano per scelta, non per indisponibilità. |
| Job verso l'ente | `rentri-trasmissioni-sospese` (30 min), `rentri-riconciliazione` (6 h), `rentri-rifornimento-scorta` (30 min), `rentri-registro-trasmissione` (10 min), `rentri-registro-esportazione`, processor BullMQ `infrastructure/queue/jobs/rentri-sync.job.ts` | Girano anche con l'ente giù: ogni giro prova, fallisce, ritenta. |
| `GET /status` | contratti di ogni servizio; fake: `vidimazione-formulari`, `anagrafiche`, `dati-registri`, `codifiche` (sempre `Ok`) | Nessun client del backend lo chiama. Nella fake manca su `formulari` e `ca-rentri`; non c'è modo di simulare `Warning`/`Planned`. |
| Guasti della fake | `POST /__controllo/guasto {stato, volte}` in `tools/rentri-fake/src/routes/controllo.ts`, aggancio `onRequest` in `app.ts` | Solo uno stato HTTP su **tutte** le rotte per N richieste. Niente lentezza, niente connessione chiusa, niente guasto per servizio o a tempo. |
| Copie cartacee e quarta copia | P11 `carica-copia-cartacea`, `conferma-copia-cartacea`, `aggiorna-copie-cartacee-rentri`; P10 `carica-quarta-copia` (solo xFIR) | Fatte, sincrone verso l'ente: con l'ente giù falliscono. |
| Sonde e avvisi | `SondaSdiService` + `SdiSondaJob` (modello), `admin/system-health/probes/*`, enum `NotificationType` | Modello da riusare. Nessun valore per l'ente RENTRI. |
| Banner globale FE | `shared/components/layout.component.ts` (banner di impersonificazione), `core/layout/offline-indicator` | Posto e stile da riusare. |

---

## 3. Rilevamento: «ente giù», «ente lento», guasti parziali

### 3.1 Due segnali

```mermaid
flowchart LR
  subgraph Passivo["Segnale passivo (sempre acceso, zero traffico in più)"]
    C1[client RENTRI<br/>un tentativo HTTP] -->|esito + durata + servizio| O[osservaEsitoRentri]
    O --> R[(Redis<br/>finestra scorrevole<br/>per servizio)]
  end
  subgraph Attivo["Sonda (spenta di default)"]
    J[RentriSondaEnteJob<br/>ogni 2 min] -->|GET /status per servizio| E[ente / fake]
    J --> R
  end
  R --> V[ValutaStatoEnte<br/>dominio puro, isteresi]
  V -->|transizione| DB[(rentri_stato_ente_eventi)]
  V -->|transizione| N[avvisi ADMIN]
  V --> API[GET /rentri/stato-ente]
  API --> FE[banner + pagina continuità]
```

**Passivo.** Ogni singolo tentativo HTTP verso l'ente (già avvolto da `conRateLimiterPerTenant` o da `RENTRIApiClient.conRateLimiter`) registra in Redis un esito classificato, la durata e il servizio (dal client: ogni client dichiara il suo servizio, nessun parsing di URL). Nessun dato del tenant oltre all'id (serve solo a contare le aziende distinte), nessun corpo.

**Sonda.** `GET /<servizio>/v1.0/status` ogni 2 minuti, solo con `RENTRI_SONDA_ENTE_ATTIVA=true`. Se il contratto richiede autenticazione anche su `/status` (da verificare sul demo: la fake di `vidimazione-formulari` la chiede), si usa la credenziale d'ambiente dell'azienda pilota (`RENTRI_ENV_TENANT_ID`), mai quella di un'azienda qualunque. Una risposta `Warning` vale «lento», `Planned` produce l'avviso di manutenzione con il testo di `planned_notices` (sanificato, al massimo 500 caratteri).

### 3.2 Classificazione degli esiti (dominio puro, K0)

| Esito | Classe | Conta per l'ente? |
|---|---|---|
| 2xx, 3xx attesi (303 del polling), 4xx di dominio (400, 404, 409, 422) | `OK` | sì, come successo: l'ente ha risposto |
| 502, 503, 504, altri 5xx, timeout, `ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND`, socket chiuso | `INDISPONIBILE` | sì |
| 429 | `CONGESTIONE` | sì, solo come «lento» |
| durata oltre `RENTRI_CONTINUITA_LATENZA_LENTA_MS` con esito OK | `LENTO` | sì, solo come «lento» |
| 401, 403, 423 | `PROBLEMA_AZIENDA` | **no**: si conta per azienda e va nella diagnostica dell'azienda (credenziale, certificato, ban), mai nel banner globale (Q4) |

### 3.3 Stati e soglie (isteresi)

Per servizio, su una finestra di `RENTRI_CONTINUITA_FINESTRA_S` (default 300 s). Tutte le soglie sono variabili d'ambiente con default nel codice e si leggono a ogni valutazione.

```mermaid
stateDiagram-v2
  [*] --> SCONOSCIUTO
  SCONOSCIUTO --> OPERATIVO: primo esito OK
  OPERATIVO --> LENTO: quota lenti+congestione >= 30%<br/>oppure /status = Warning
  LENTO --> OPERATIVO: sotto 10% per un'intera finestra
  OPERATIVO --> NON_DISPONIBILE: >= 6 esiti, >= 50% INDISPONIBILE,<br/>da >= 2 aziende o dalla sonda
  LENTO --> NON_DISPONIBILE: stessa regola
  OPERATIVO --> NON_DISPONIBILE: 2 sonde consecutive fallite
  NON_DISPONIBILE --> IN_RIPRESA: 2 sonde OK consecutive<br/>oppure 3 esiti OK reali
  IN_RIPRESA --> OPERATIVO: nessun INDISPONIBILE per<br/>RENTRI_CONTINUITA_RIENTRO_S (600 s)
  IN_RIPRESA --> NON_DISPONIBILE: un nuovo INDISPONIBILE
```

- «Da almeno due aziende»: un solo tenant con la rete rotta o un payload che manda in 500 l'ente non deve accendere il banner per tutti. Con una sola azienda attiva sulla piattaforma (pilota) vale la sonda.
- `IN_RIPRESA` esiste per non far ripartire tutto alla prima risposta buona: i job ripartono graduali (§5.4) e il banner dice «l'ente sta tornando».
- Senza traffico e senza sonda lo stato resta l'ultimo noto con la sua data: la UI mostra «ultimo esito alle HH:MM», mai «operativo» inventato.

### 3.4 Guasti parziali: cosa conta per cosa

| Servizio non disponibile | Effetto | Continuità proposta? |
|---|---|---|
| `formulari` | niente creazione FIR digitale, operazioni in viaggio, copie, xFIR | **sì** |
| `ca-rentri` | niente firma remota: il FIR digitale non si firma | **sì** |
| `vidimazione-formulari` | scorta non rifornibile; il FIR cartaceo resta possibile finché c'è scorta | no; banner «scorta non rifornibile, N numeri disponibili» |
| `dati-registri` | trasmissioni del registro in attesa | no; banner con la scadenza più vicina (E0) |
| `anagrafiche`, `codifiche` | controlli e cataloghi non aggiornati | no; solo stato nella pagina |

«Ente lento» non propone mai la continuità: il banner giallo dice di non ripetere le operazioni (l'esito incerto e il 409 dedicato già proteggono dai doppioni).

### 3.5 Chi accende e chi spegne

Il criterio è il §5 del programma: si automatizza ciò che il sistema sa meglio dell'utente (che l'ente non risponde), non ciò che cambia il significato di un dato verso l'ente (passare al cartaceo). Default del piano (Q1 = A):

- **Rilevamento: automatico.** Banner a tutti, avviso in-app agli ADMIN alla transizione a `NON_DISPONIBILE` dei servizi della tabella sopra.
- **Accensione: ADMIN dell'azienda**, con un clic dal banner o dalla pagina, motivo precompilato («Ente non disponibile dalle HH:MM, rilevato da WasteFlow») e modificabile. L'accensione è ammessa anche con l'ente operativo (es. comunicazione ufficiale di un disservizio), con motivo obbligatorio.
- **SUPER_ADMIN**: può dichiarare il disservizio per tutta la piattaforma (es. avviso ufficiale dell'ente): non accende la continuità delle aziende, accende il banner e la proposta come se l'avesse rilevato il sistema. Tracciato.
- **Spegnimento: ADMIN**, proposto dal banner quando lo stato torna `OPERATIVO`. Se la continuità resta accesa con l'ente operativo da 24 ore, promemoria agli ADMIN (una volta al giorno).
- Ogni accensione e spegnimento: evento in `rentri_continuita_periodi` più audit generale. Visibile e reversibile: si può spegnere subito dopo averla accesa; i FIR già emessi in continuità restano cartacei.

---

## 4. Cosa si può fare in continuità e cosa no

```mermaid
sequenceDiagram
  autonumber
  participant S as Sistema
  participant A as ADMIN
  participant U as Operatore
  participant E as Ente
  S->>E: esiti falliti + sonda KO
  S-->>A: banner rosso + avviso «Attiva la continuità»
  A->>S: Attiva (motivo)
  S-->>U: banner «Continuità attiva: FIR cartacei»
  U->>S: Emetti FIR
  S->>S: consuma numero vidimato (scorta), segna il FIR «nato in continuità»
  S-->>U: PDF: numero dell'ente + QR, 4 copie
  Note over S,E: i job verso l'ente sono in pausa
  S->>E: sonda OK, esiti OK
  S-->>A: «L'ente è tornato: chiudi la continuità»
  A->>S: Disattiva
  S->>S: costruisce l'elenco di riallineamento del periodo
  S->>E: voci automatiche, in ordine, idempotenti
  S-->>U: voci che chiedono un gesto (scansioni, conferme), con scadenza
```

### 4.1 Ammesso

- **Emettere FIR cartacei vidimati.** L'emissione consuma un numero dalla scorta (sede principale, blocco predefinito se c'è), come in AUTOMATICA, e segna il FIR con il periodo (`firs.continuita_periodo_id`). Il PDF porta il numero dell'ente, il QR (`qr_code_bytes` della scorta, Base64 → Base45, livello H) e il modello a quattro copie, con la dicitura «Formulario cartaceo emesso durante l'indisponibilità del RENTRI del GG/MM/AAAA». Il numero non si scrive in `FIR.rentriNumeroFir` (ADR del 28/11).
- **Avviso preventivo della scorta** (R6, `GET /rentri/emissione-possibile`) anche in continuità, con i numeri rimasti e, se la vidimazione è giù, «non rifornibile finché l'ente non torna».
- **Annullare un FIR cartaceo** localmente: il numero resta consumato (decisione del 28/11) e nasce una voce di riallineamento (§5.3).
- **Registro di carico e scarico**: si registra come sempre (è locale). Le trasmissioni restano in coda F2-9 e partono al ritorno.
- **Ritiri, distinte, pese, fatturazione, app campo** nelle parti che non chiamano l'ente. Nell'app campo la firma sul telefono del FIR digitale è bloccata come sotto; il FIR si stampa.
- **Consultare** stato dell'ente, storico e scorta.

### 4.2 Bloccato, con 409 `RENTRI_IN_CONTINUITA` e messaggio che dice cosa fare

- Creazione e trasmissione del FIR digitale: `TrasmettiFIRSecondoModalitaUseCase` non accoda (motivo `CONTINUITA`), «Trasmetti» e «Riprova» rispondono 409.
- Sessioni di firma remota e operazioni in viaggio digitali: firma di partenza, accettazione, annotazione, sosta tecnica, trasbordi, nuovo destinatario, trasmissione dei pericolosi, copie e quarta copia, download xFIR, aggancio di formulari di terzi.
- Vidimazione manuale di un lotto se `vidimazione-formulari` è `NON_DISPONIBILE` (fuori dalla continuità vale lo stato del servizio, non il periodo).
- Cambio della modalità di legame.
- Emissione con **scorta vuota**: 400 `SCORTA_RENTRI_VUOTA` con il messaggio di continuità («nessun numero vidimato disponibile e l'ente non può vidimarne: vedi la procedura dell'ente per l'indisponibilità»). Niente numero inventato, niente PDF «vidimato» senza QR. Cosa preveda la norma in questo caso è L2 (§7).

### 4.3 FIR digitali già in viaggio quando l'ente cade

Restano digitali. Le operazioni che richiedono l'ente sono bloccate come sopra; il dettaglio mostra «in attesa dell'ente» e il PDF dell'xFIR già archiviato si può stampare come oggi, con la sua dicitura. Se e come un FIR digitale possa proseguire su carta è L3 (§7): il piano non lo decide e non costruisce una «conversione».

---

## 5. Riallineamento

### 5.1 Quando nasce l'elenco

Alla chiusura del periodo (ADMIN «Disattiva») e, in sicurezza, a ogni giro del job di riallineamento per i periodi chiusi senza elenco completo. L'elenco è una tabella (`rentri_riallineamenti`, §6), non una vista: serve a ordinare, a dare una scadenza, a contare i tentativi e a lasciare traccia di chi ha fatto cosa.

### 5.2 Le voci

| Tipo | Nasce per | Esecuzione | Scadenza (indicativa, configurabile) |
|---|---|---|---|
| `TRASMISSIONE_PERICOLOSO` | FIR cartaceo nato in continuità con rifiuto pericoloso, se l'azienda è soggetta (P12) | automatica (`TrasmettiFirPericolosoUseCase`, con la ricerca dopo esito incerto del 07/12) | `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI` dall'accettazione (decisione del 04/12) |
| `COPIA_CARTACEA` | FIR cartaceo dove l'azienda è trasportatore | **gesto**: la scansione la carica l'utente (P11); la voce la ricorda e si chiude quando la copia risulta registrata | `RENTRI_CONTINUITA_COPIA_GIORNI` (L4) |
| `TRASMISSIONE_REGISTRO` | lotti F2-9 rimasti in coda o sospesi nel periodo | automatica (job F2-9 esistente, rispetta l'interruttore); la voce è solo visibilità e scadenza | termine E0 già calcolato (`TRASMISSIONE_REGISTRO_IN_SCADENZA`) |
| `OPERAZIONE_SOSPESA` | FIR digitali con operazioni rifiutate col 409 durante il periodo, o in esito incerto | gesto («Riprova» nel dettaglio), la voce porta al FIR | nessuna inventata: solo età della voce |
| `NUMERO_DA_ANNULLARE` | FIR cartaceo annullato in continuità | da L7: di default **gesto** ADMIN con conferma (`RentriVidimazioneClient.annullaFir`), mai automatico | nessuna |
| `FIR_DIGITALE_DA_VERIFICARE` | FIR in `SYNCING`/incerto all'apertura del periodo | automatica: ricerca presso l'ente con la regola del 07/12 (adozione solo se candidato unico e più recente) | nessuna |

**Note di K8a sull'elenco.** (1) `OPERAZIONE_SOSPESA` NON è generata: i 409 del periodo non si registrano (nessun dato persistente); l'API lo dichiara con `tipiNonGenerati: ['OPERAZIONE_SOSPESA']` e la UI deve dire «le operazioni rifiutate durante la continuità vanno ripetute dal dettaglio del FIR». `elenco_completo_il` significa «elenco costruito dai dati disponibili». (2) `FIR_DIGITALE_DA_VERIFICARE` nasce dai FIR digitali ancora incerti alla chiusura (SYNCING/FAILED, transazione in attesa, o nessun numero con almeno un tentativo), non dalla fotografia all'apertura. (3) I termini decorrono dalla chiusura del periodo (L4) e il registro usa il termine E0 ordinario, senza proroga. (4) Nessuna voce per i FIR cartacei RICEVUTI da altri durante il disservizio (azienda destinataria): perimetro «nato in continuità». (5) L'elenco si può ricostruire anche a elenco completo (idempotente); la voce `NUMERO_DA_ANNULLARE` di un FIR annullato dopo la chiusura nasce ricostruendo (`ricostruisciPerAnnulliMancanti`).

Le copie RENTRI ricevute (P10/P11 «Da gestire») non sono voci: si rileggono con l'«Aggiorna» esistente, e il banner di ritorno lo suggerisce.

### 5.3 Ordine, idempotenza, conflitti

**Ordine.** Per azienda: prima `FIR_DIGITALE_DA_VERIFICARE` (chiudere l'incerto evita doppioni), poi `TRASMISSIONE_PERICOLOSO` per data di accettazione, poi `TRASMISSIONE_REGISTRO` nell'ordine dei progressivi (lo garantisce già F2-9), infine le voci a gesto, presentate per scadenza crescente. Fra aziende: in giro, al massimo `RENTRI_RIALLINEAMENTO_AZIENDE_PER_GIRO` (default 5) per giro, ciascuna sotto il suo limitatore; nessuna esecuzione finché il servizio interessato non è `OPERATIVO` (non `IN_RIPRESA`).

**Idempotenza.**
- Unico `(tenant_id, tipo, oggetto_id)`: rigenerare l'elenco non duplica nulla (`ON CONFLICT DO NOTHING`).
- Ogni esecuzione automatica passa da un caso d'uso già idempotente (numero vidimato nella creazione, ricerca prima del nuovo POST per pericolosi e copie, transazione già aperta per F2-9). La voce non chiama mai l'ente direttamente.
- Stati della voce: `DA_FARE → IN_CORSO → FATTA | IN_ERRORE | NON_DOVUTA | FATTA_ALTROVE`. `IN_CORSO` con un lock (`FOR UPDATE SKIP LOCKED`) e una scadenza del lock: un worker caduto non blocca la voce.
- Dopo 5 errori la voce resta `IN_ERRORE` e passa all'utente («Riprova»), come i `failed` del sync.

**Conflitti.**
- L'ente ha già il dato (fatto dal portale): `FATTA_ALTROVE`, con la prova della ricerca nell'evento.
- Numero restituito diverso: regola del 28/11 (FIR fermo, `RENTRI_NUMERO_FIR_DIVERSO`), la voce va in `IN_ERRORE` con quel codice.
- FIR annullato dopo la nascita della voce: `NON_DOVUTA` (salvo `NUMERO_DA_ANNULLARE`).
- Azienda che esce dal modulo `rentri` o abbonamento sospeso: le voci automatiche si fermano, quelle a gesto restano visibili.
- Continuità riaccesa prima della fine del riallineamento: le voci automatiche si sospendono, l'elenco del periodo precedente resta e si completa dopo.

### 5.4 Ripartenza graduale dei job

Quando un servizio passa a `IN_RIPRESA`: i job di quel servizio restano in pausa; il processor del sync (`rentri-sync.job.ts`) rimanda i job (`moveToDelayed` con jitter) invece di consumarli. A `OPERATIVO`: ripartono, ma per `RENTRI_RIPARTENZA_MINUTI` (default 15) ogni giro elabora al massimo un quarto del suo limite abituale. Gli interruttori esistenti restano sopra a tutto: con `RENTRI_REGISTRO_INVII_ATTIVI=false` il registro non riparte, e la ripresa degli esiti continua come deciso il 21/11.

---

## 6. Modello dati (una migration additiva, pezzo K3)

Numero della migration: il primo libero dopo l'ultima su master al momento del pezzo (oggi `20261209100000`).

- **`rentri_stato_ente_eventi`** (globale, senza `tenant_id`, quindi fuori dal catalogo RLS per costruzione): `id`, `servizio` (enum `rentri_servizio`), `stato_da`, `stato_a` (enum `rentri_stato_ente`: `SCONOSCIUTO`, `OPERATIVO`, `LENTO`, `NON_DISPONIBILE`, `IN_RIPRESA`), `fonte` (`PASSIVO`, `SONDA`, `DICHIARAZIONE`), `riepilogo` jsonb (conteggi della finestra, quota, latenza p90, aziende distinte: **nessun id di azienda**), `messaggio_ente` (da `warnings`/`planned_notices`, sanificato), `dichiarato_da` (utente SUPER_ADMIN, solo per `DICHIARAZIONE`), `created_at`. Solo inserimento: trigger che nega UPDATE e DELETE anche al proprietario. Scritta solo dal client di sistema; `GRANT SELECT` a `wasteflow_app` e `wasteflow_lettura` in `prisma/sql/ruoli-db.sql`.
- **`rentri_continuita_periodi`** (per azienda, RLS ENABLE+FORCE): `id`, `tenant_id`, `aperto_il`, `aperto_da`, `motivo_apertura`, `stato_ente_all_apertura` jsonb (copia dello stato per servizio: è l'evidenza per quell'azienda), `chiuso_il`, `chiuso_da`, `motivo_chiusura`, `elenco_completo_il`. Unico parziale: un solo periodo aperto per azienda (`WHERE chiuso_il IS NULL`). CHECK: `chiuso_il >= aperto_il`; chiusura una volta sola (trigger).
- **`firs.continuita_periodo_id`** (nullable, FK composta `(continuita_periodo_id, tenant_id)`), fuori dall'hash di vidimazione e dai campi firmati; trigger: si scrive solo all'emissione (da BOZZA a EMESSO), poi immutabile.
- **`rentri_riallineamenti`** (per azienda, RLS ENABLE+FORCE): `id`, `tenant_id`, `periodo_id` (FK composta), `tipo` (enum `rentri_riallineamento_tipo`, §5.2), `oggetto_tipo`, `oggetto_id`, `stato` (enum `rentri_riallineamento_stato`), `scadenza` (date, nullable), `tentativi`, `bloccata_fino` (lock), `ultimo_errore_codice`, `ultimo_errore` (sanificato), `chiusa_da`, `created_at`, `updated_at`. Unico `(tenant_id, tipo, oggetto_id)`. Trigger delle transizioni ammesse (§5.3); le terminali non si riaprono.
- **`NotificationType`**: `RENTRI_ENTE_NON_DISPONIBILE`, `RENTRI_CONTINUITA_RIALLINEAMENTO` (blocco separato, come la conservazione).

Catalogo RLS: +2 rispetto a master al momento del pezzo (oggi 120 → 122), con il commento dei conteggi aggiornato come le righe precedenti.

---

## 7. Vincoli legali da verificare (da elencare, non da decidere)

Nessuno di questi punti blocca la pila 8, che resta su fake. Tutti vanno chiusi **prima di accendere qualcosa verso il RENTRI reale**, insieme alla checklist del demo.

- **L1. Procedura ufficiale per l'indisponibilità.** D.M. 59/2023, decreti direttoriali e manuale (Allegato 3 al DD 254 del 12/12/2024): esiste una procedura di «malfunzionamento» (comunicazione, attestazione dell'ente, avviso sul portale) da cui dipende la legittimità del cartaceo? Chi la dichiara: l'ente, l'azienda, nessuno?
- **L2. Scorta esaurita con la vidimazione giù.** Quale alternativa ammette la norma (modello cartaceo senza numero, numerazione successiva, vidimazione presso altro soggetto)? Il piano blocca l'emissione finché non si sa.
- **L3. FIR digitale già in viaggio.** Può proseguire su carta? Con quale documento e come si chiude all'ente al ritorno?
- **L4. Termini dopo il disservizio.** Registro cronologico (annotazione e trasmissione), dati dei FIR pericolosi, caricamento della copia cartacea (P11), quarta copia: decorrono dal disservizio o dal ritorno? Esistono proroghe automatiche? Fino ad allora i termini sono configurabili e marcati «indicativi».
- **L5. Evidenza del disservizio.** Basta lo storico di WasteFlow (`rentri_stato_ente_eventi`, conservato quanto?) o serve una prova dell'ente (screenshot del portale, comunicazione)? La UI dice «secondo le verifiche di WasteFlow», mai «l'ente ha dichiarato».
- **L6. Copie del FIR cartaceo.** Quattro copie, chi le tiene e per quanto, se la scansione caricata vale come trasmissione della copia, conservazione dell'originale (collegato alla D4 della conservazione).
- **L7. Numero vidimato di un FIR annullato in continuità.** Va annullato presso l'ente al ritorno (`annullaFir`) o basta l'annullamento locale?
- **L9. Dati di un FIR pericoloso cartaceo.** Come si trasmettono all'ente i dati di un FIR con rifiuti pericolosi emesso su carta: stesso endpoint con dati compilati in locale (il caso d'uso esistente richiede formulario Accettato e xFIR digitali, che un cartaceo non ha) oppure sono assorbiti dal registro? Finché non è chiuso, `TRASMISSIONE_PERICOLOSO` di un FIR cartaceo è una voce a gesto (`esecuzione: 'GESTO'`).
- **L8. Responsabilità.** Il rilevamento di WasteFlow è un aiuto, non una dichiarazione: testo da validare per banner, PDF («emesso durante l'indisponibilità…») e contratto con il cliente.

---

## 8. Pezzi

Ogni pezzo è una PR verso `master` con CI verde, dimensionata per **un implementer sonnet**. Gli insiemi di file sono **disgiunti dentro la stessa onda**; un file passa a un altro pezzo solo nell'onda successiva, dopo il merge. Un file necessario fuori elenco va chiesto al coordinatore.

```mermaid
flowchart LR
  K0[K0 dominio puro] --> K4[K4 rilevatore passivo]
  K0 --> K5[K5 sonda + stato ente]
  K1[K1 fake guasti] --> K5
  K1 --> K11
  K2[K2 FIR cartaceo vidimato] --> K6[K6 continuità per azienda]
  K3[K3 modello dati] --> K5
  K3 --> K6
  K4 --> K5
  K4 --> K7[K7 pausa job + ripartenza]
  K6 --> K8a[K8a elenco riallineamento]
  K5 --> K8b[K8b esecuzione riallineamento]
  K7 --> K8b
  K8a --> K8b
  K5 --> K9[K9 FE banner + pagina]
  K6 --> K9
  K8a --> K9
  K2 --> K10[K10 FE FIR]
  K6 --> K10
  K8b --> K11[K11 e2e + runbook]
  K9 --> K11
  K10 --> K11
```

| Onda | Pezzi in parallelo | Migration | Postgres | Review finale opus |
|---|---|---|---|---|
| 0 | K0, K1, K2, K3 | K3 sì | K2, K3 | K2 sì, K3 sì |
| 1 | K4, K6 | no | K6 (K4 solo Redis) | K4 sì, K6 sì |
| 2 | K5, K7, K8a | no | K5, K8a | K5 sì, K8a sì |
| 3 | K8b, K9, K10 | no | K8b | K8b sì |
| 4 | K11 | no | stack e2e | no |

RAM della workstation (16 GB): al massimo 3 pezzi con Postgres insieme, e2e uno alla volta. K0, K1, K9 e K10 non usano Postgres.

**Regole comuni** (come le pile 6 e 7)
- TDD: il test che fallisce viene prima del codice.
- Mai il nome del gestionale precedente nelle righe nuove.
- tsc con `--incremental false`; eslint e prettier puliti, anche sugli spec; `npm run test:cov` completo prima della PR; un test di modulo Nest per ogni modulo toccato (DI).
- Spec Postgres col ruolo `wasteflow_app`; migration additive; nessun dato reale.
- Nel FE, Karma sui file toccati.
- Commit senza attribuzioni AI.
- Nessun pezzo accende nulla: `RENTRI_SONDA_ENTE_ATTIVA` mai nel compose di produzione; nessuna chiamata all'ente vero.
- Le soglie, i termini e i default stanno in un solo file (`domain/rentri/continuita/soglie.ts`, K0) con il commento «indicativo, da verificare (§7)» dove serve.

### K0 — Dominio puro (onda 0, S-M, senza Postgres)
- **File (nuovi):** `apps/backend/src/domain/rentri/continuita/{codici,classifica-esito,valuta-stato-ente,soglie,ordine-riallineamento}.ts` e i rispettivi `.spec.ts`.
- **Contenuto:** enum e costanti di §3.2, §3.3, §5.2, §6 (stessi letterali della migration); `classificaEsito(status | codiceErrore, durataMs)`; `valutaStatoEnte(statoPrecedente, finestra, sonde, ora)` con isteresi; `serviziCheProponganoContinuita`; `ordinaVoci(voci)`; lettura delle soglie da env con default e validazione (valore non numerico → default e log, mai NaN).
- **Migration:** no.
- **Test (TDD):** tabella completa di §3.2 (502, 503, 504, 500, timeout, ECONNRESET, 400, 404, 409, 422, 429, 401, 403, 423, OK lento); ogni freccia del diagramma di §3.3 e almeno sei non-transizioni (un solo tenant al 100% di errori senza sonda → resta OPERATIVO; 5 esiti → nessuna decisione; un errore in `IN_RIPRESA` → `NON_DISPONIBILE`); ordinamento di §5.3 con scadenze nulle in coda; soglie da env sbagliate → default.
- **Fatto quando:** nessun import da `@nestjs`, `@prisma`, `ioredis` (test che legge il sorgente); CI verde.
- **Review finale opus:** no.

### K1 — Fake: guasti estesi e stato pilotabile (onda 0, S-M, senza Postgres)
- **File:** `tools/rentri-fake/src/{app.ts,routes/controllo.ts,stato/archivio.ts,routes/formulari.ts,routes/ca-rentri.ts,routes/codifiche.ts,routes/vidimazione.ts,routes/anagrafiche.ts,routes/dati-registri.ts}`, `tools/rentri-fake/test/{guasti-estesi,stato-api}.test.ts` (nuovi).
- **Contenuto:** `POST /__controllo/guasto` accetta in più, retrocompatibile: `servizio` (prefisso: `formulari`, `vidimazione-formulari`, …; assente = tutti), `ritardo_ms` (risposta corretta ma lenta), `tipo: 'connessione'` (socket chiuso senza risposta), `per_secondi` (alternativa a `volte`), `volte: -1` (finché non si toglie); `DELETE /__controllo/guasto`. `POST /__controllo/stato-api {servizio, status, warnings, planned_notices}`. `GET /status` su `formulari` e `ca-rentri`, e su tutti i servizi restituisce lo stato impostato. `/__salute` e `/__controllo` restano esclusi dal guasto.
- **Migration:** no.
- **Test (TDD):** il vecchio corpo `{stato, volte}` si comporta come oggi (test esistenti verdi); guasto su `formulari` non tocca `vidimazione-formulari`; `ritardo_ms` 300 → risposta 200 dopo almeno 300 ms; `connessione` → errore di socket lato client; `per_secondi` scade da solo; `/status` con `Warning` e `planned_notices`; `/__controllo` funziona con un guasto globale attivo.
- **Fatto quando:** test della fake verdi, nessun cambiamento ai contratti.
- **Review finale opus:** no.

### K2 — FIR cartaceo vidimato: consumo in MANUALE e numero + QR sul PDF (onda 0, M)
- **File:** `apps/backend/src/application/rentri/scorta/{risolvi-numero-vidimato-per-emissione,numero-vidimato-per-emissione,verifica-emissione-possibile.use-case}.ts` (+ spec), `apps/backend/src/application/fir/use-cases/emetti-fir.use-case.ts` (+ spec), `apps/backend/src/infrastructure/persistence/fir-prisma.repository.ts` (solo il ramo del consumo), `apps/backend/src/api/pdf/pdf.controller.ts`, `apps/backend/src/application/ritiri/stampa-ritiri.service.ts`, `apps/backend/src/infrastructure/pdf/definizione-fir.ts` (+ spec), `apps/backend/src/application/rentri/scorta/numero-cartaceo.postgres.spec.ts` (nuovo), `docs/adr/2026-11-28-numero-vidimato-e-progressivo-locale.md` (paragrafo «FIR cartaceo» aggiornato).
- **Contenuto:** la richiesta di numero porta `obbligatorio: boolean`. In MANUALE, se la sede principale ha scorta, l'emissione consuma un numero con `obbligatorio: false` (scorta vuota = nessun consumo, nessun errore: l'utente può ancora usare il portale); in AUTOMATICA/IBRIDA resta `obbligatorio: true` come oggi. Il PDF (singolo e in serie, distinta ritiri) legge il numero consumato con `trovaConsumatoDaFir` e stampa numero dell'ente e QR; un FIR senza numero consumato esce come oggi (nessun QR). K6 userà `obbligatorio: true` in continuità.
- **Migration:** no.
- **Test (TDD):** MANUALE con scorta → numero USATO col `fir_id`, PDF con numero e QR (contenuto Base45 confrontato con `contenutoQrVidimazione`); MANUALE senza scorta → emissione riuscita, nessun consumo, PDF senza QR; AUTOMATICA invariata (spec esistenti verdi); FIR annullato → numero resta USATO; due emissioni MANUALE concorrenti → numeri diversi (Postgres); serie mista con e senza numero; `emissione-possibile` in MANUALE non promette blocchi.
- **Fatto quando:** CI verde, oracolo PDF esistente verde, ADR aggiornata.
- **Review finale opus:** **sì** (numerazione legale, documento stampato).

### K3 — Modello dati (onda 0, M)
- **File:** `apps/backend/prisma/migrations/<primo libero>_continuita_rentri/migration.sql` (nuovo), `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/sql/ruoli-db.sql`, `apps/backend/src/infrastructure/persistence/rls-catalogo.postgres.spec.ts`, `apps/backend/src/infrastructure/persistence/prisma-rls.extension.ts`, `apps/backend/src/application/rentri/continuita/continuita.schema.postgres.spec.ts` (nuovo).
- **Migration:** **sì** (§6: 3 tabelle, 1 colonna, 5 enum, 2 valori di `NotificationType`, trigger, RLS, GRANT).
- **Test (TDD, Postgres):** linea di base (master verde, `migrate diff` vuoto); RLS senza tenant e con altro tenant → 0 righe su periodi e voci; secondo periodo aperto → 23505; chiusura doppia → respinta; `continuita_periodo_id` modificato dopo l'emissione → respinto; voce duplicata → 23505; transizioni ammesse e almeno quattro vietate (`FATTA → DA_FARE`, `NON_DOVUTA → IN_CORSO`, …); UPDATE/DELETE su `rentri_stato_ente_eventi` → negati anche al proprietario; `wasteflow_app` non inserisce eventi dell'ente se non come previsto dai GRANT; catalogo +2; `migrate diff` vuoto dopo.
- **Fatto quando:** CI verde, nessuna tabella esistente modificata oltre a `firs` (elenco scritto nel test).
- **Review finale opus:** **sì** (migration, RLS, trigger, dati legali).

### K4 — Rilevatore passivo (onda 1, M, Redis)
- **File:** `apps/backend/src/infrastructure/rentri/disponibilita/{osserva-esito-rentri,finestra-esiti.redis,disponibilita-rentri.service}.ts` (nuovi, + spec, + `finestra-esiti.redis.spec.ts`), `apps/backend/src/infrastructure/rentri/rentri-rate-limiter.util.ts`, `apps/backend/src/infrastructure/rentri/rentri-api.client.ts` (solo `conRateLimiter`), `apps/backend/src/infrastructure/rentri/{rentri-registri,rentri-anagrafiche,rentri-vidimazione,rentri-copie,rentri-trasmissioni}.client.ts` e `xfir/rentri-xfir.client.ts`, `codifiche/rentri-codifiche.client.ts` (solo il servizio dichiarato), `apps/backend/src/infrastructure/rentri/rentri.module.ts`.
- **Contenuto:** `conRateLimiterPerTenant` riceve il servizio e avvolge il tentativo con l'osservazione (durata, classe di K0); un errore di Redis nell'osservazione **non** fa fallire la chiamata (log e metrica). Finestra scorrevole per servizio (ZSET con TTL), aziende distinte contate con un insieme a scadenza. `DisponibilitaRentriService.finestra(servizio)` restituisce i conteggi per K5. Lo stesso servizio possiede anche lo **stato corrente** per servizio in Redis (`leggiStato(servizio)`/`scriviStato(servizio, stato, da)`, chiave e forma documentate nel file): lo scrive K5, lo leggono K7 e K8b, così i pezzi dell'onda 2 dipendono solo da K4 e non fra loro. Senza stato scritto la lettura dà `SCONOSCIUTO`, che non mette in pausa nulla.
- **Migration:** no.
- **Test (TDD):** ogni client registra il suo servizio (spy); esito 503 → `INDISPONIBILE`, 423 → `PROBLEMA_AZIENDA`; Redis giù → la chiamata all'ente riesce comunque; finestra che scade; due tenant distinti contati due volte, lo stesso tenant una volta (Redis reale come gli spec `*.redis.spec.ts`); oracolo di resilienza esistente verde.
- **Fatto quando:** CI verde, nessun cambiamento di comportamento verso l'ente (spec dei client invariati).
- **Review finale opus:** **sì** (tocca ogni chiamata all'ente).

### K6 — Continuità per azienda (onda 1, M-L)
- **File (nuovi salvo indicazione):** `apps/backend/src/application/rentri/continuita/{continuita-rentri.module,periodi-continuita.repository,attiva-continuita.use-case,disattiva-continuita.use-case,continuita-attiva.service,bloccato-in-continuita.guard}.ts` (+ spec + `continuita.postgres.spec.ts`), `apps/backend/src/api/rentri/rentri-continuita.controller.ts` (+ spec), `apps/backend/src/application/rentri/scorta/risolvi-numero-vidimato-per-emissione.ts` (ramo continuità, dopo K2), `apps/backend/src/application/rentri/trasmetti-fir-secondo-modalita.use-case.ts`, `apps/backend/src/application/fir/use-cases/emetti-fir.use-case.ts` (scrive `continuita_periodo_id`), i controller da bloccare (solo il decoratore): `api/rentri/{rentri-fir-lifecycle,rentri-trasbordo-parziale,rentri-nuovo-destinatario,rentri-sync,rentri-copie,rentri-copie-cartacee,rentri-xfir,rentri-formulari,rentri-modalita-legame,rentri-trasmissioni}.controller.ts`, `apps/backend/src/app.module.ts`.
- **Contenuto:** `POST /rentri/continuita/attiva` e `/disattiva` (ADMIN; motivo obbligatorio se l'ente è operativo), `GET /rentri/continuita` (periodo aperto e ultimi periodi). `ContinuitaAttivaService.perTenant` con cache breve (5 s) invalidata ad attiva/disattiva. Guard `@BloccatoInContinuita()` → 409 `RENTRI_IN_CONTINUITA` con messaggio italiano. In continuità l'emissione consuma con `obbligatorio: true` e il messaggio di scorta vuota di §4.2; `TrasmettiFIRSecondoModalita` restituisce `CONTINUITA` senza accodare. Audit di ogni cambio.
- **Migration:** no (usa K3).
- **Test (TDD):** VIEWER/OPERATOR → 403; ADMIN attiva → periodo aperto, doppia attivazione → 409; emissione in continuità → numero consumato, FIR con periodo, nessun job accodato; scorta vuota → 400 col messaggio di continuità; ogni controller decorato → 409 in continuità e comportamento invariato fuori (test di tabella sui metadati del guard, più due e2e di controller); disattiva → periodo chiuso, emissioni successive digitali; RLS: un'azienda non vede il periodo di un'altra (Postgres).
- **Fatto quando:** CI verde, nessun comportamento cambiato per le aziende senza periodo aperto.
- **Review finale opus:** **sì** (blocchi trasversali, documento legale).

### K5 — Sonda, stato dell'ente e avvisi (onda 2, M)
- **File (nuovi salvo indicazione):** `apps/backend/src/application/rentri/stato-ente/{stato-ente-rentri.module,stato-ente-rentri.service,eventi-stato-ente.repository,avvisi-stato-ente.service,dichiara-disservizio.use-case}.ts` (+ spec + `stato-ente.postgres.spec.ts`), `apps/backend/src/infrastructure/jobs/rentri-sonda-ente.job.ts` (+ spec), `apps/backend/src/infrastructure/rentri/rentri-status.client.ts` (+ spec + `rentri-status.oracolo.spec.ts` contro la fake), `apps/backend/src/api/rentri/rentri-stato-ente.controller.ts` (+ spec), `apps/backend/src/application/admin/system-health/probes/flag.probe.ts` (voce della sonda), `apps/backend/src/app.module.ts`.
- **Contenuto:** job ogni 2 min (solo con `RENTRI_SONDA_ENTE_ATTIVA=true`; salta se il giro precedente è in corso) che chiama `/status` per servizio e unisce la finestra di K4; valutazione ogni minuto con K0 e stato scritto con `scriviStato` di K4; transizione → riga in `rentri_stato_ente_eventi` + avviso `RENTRI_ENTE_NON_DISPONIBILE` agli ADMIN delle aziende col modulo `rentri` (una volta per transizione e per azienda, idempotente come `SondaSdiService`) + promemoria di §3.5 a 24 h. `GET /rentri/stato-ente` (tutti gli utenti col modulo: stato per servizio, da quando, ultimo esito, manutenzioni annunciate, continuità consigliata sì/no). `POST /rentri/stato-ente/dichiarazione` solo SUPER_ADMIN.
- **Migration:** no.
- **Test (TDD):** con la fake K1: `guasto {servizio: formulari, stato: 503, volte: -1}` → due giri → `NON_DISPONIBILE`, una riga di evento, un avviso per ADMIN; `ritardo_ms` oltre soglia → `LENTO`, nessun avviso di continuità; `Planned` → manutenzione con il testo; guasto tolto → `IN_RIPRESA` poi `OPERATIVO` dopo il rientro (orologio finto); sonda spenta → nessuna chiamata; `/status` 401 con la credenziale d'ambiente assente → stato `SCONOSCIUTO`, nessun errore; seconda istanza del job concorrente → un solo evento (lock Redis).
- **Fatto quando:** CI verde, sonda spenta di default verificata da test sulla lettura della variabile.
- **Review finale opus:** **sì** (traffico verso l'ente, evidenza legale).

### K7 — Pausa dei job e ripartenza graduale (onda 2, M)
- **File:** `apps/backend/src/infrastructure/jobs/{rentri-trasmissioni-sospese,rentri-riconciliazione,rentri-rifornimento-scorta,rentri-registro-trasmissione,rentri-registro-esportazione}.job.ts` (+ spec), `apps/backend/src/infrastructure/queue/jobs/rentri-sync.job.ts` (+ spec), `apps/backend/src/infrastructure/rentri/disponibilita/pausa-per-servizio.ts` (nuovo, + spec).
- **Contenuto:** `pausaPerServizio(servizio)` (stato letto con `leggiStato` di K4, scritto da K5) → `{inPausa, quota}`. I test scrivono lo stato con `scriviStato`, senza bisogno di K5. Ogni job salta il giro del suo servizio se `NON_DISPONIBILE`/`IN_RIPRESA` (log con conteggi), riduce il lotto a `quota` durante la ripartenza. Il processor del sync rimanda il job con ritardo e jitter invece di eseguirlo (non conta come tentativo fallito). Gli interruttori esistenti restano valutati prima e invariati.
- **Migration:** no.
- **Test (TDD):** per ogni job: servizio giù → nessuna chiamata al client (mock), stato OK → come oggi; ripartenza → lotto ridotto; processor: job rimandato, `attemptsMade` invariato; con `RENTRI_REGISTRO_INVII_ATTIVI=false` il registro resta fermo anche con l'ente operativo e la ripresa degli esiti continua (decisione del 21/11).
- **Fatto quando:** CI verde, spec esistenti dei job verdi.
- **Review finale opus:** no (comportamento conservativo; la review di K5 e K8b lo copre).

### K8a — Elenco di riallineamento e scadenze (onda 2, M)
- **File (nuovi):** `apps/backend/src/application/rentri/continuita/riallineamento/{costruisci-elenco.use-case,riallineamenti.repository,scadenze-riallineamento}.ts` (+ spec + `riallineamento.postgres.spec.ts`), `apps/backend/src/api/rentri/rentri-riallineamento.controller.ts` (+ spec); in più `apps/backend/src/application/rentri/continuita/continuita-rentri.module.ts` e `disattiva-continuita.use-case.ts` (aggancio alla chiusura).
- **Contenuto:** alla chiusura del periodo genera le voci di §5.2 (`ON CONFLICT DO NOTHING`), calcola le scadenze da K0, segna `elenco_completo_il`. `GET /rentri/riallineamento?periodo=` (ordine di §5.3, conteggi per stato), `POST /rentri/riallineamento/:id/non-dovuta` (ADMIN, motivo), `POST /rentri/riallineamento/:id/riprova`. Avviso `RENTRI_CONTINUITA_RIALLINEAMENTO` agli ADMIN alla nascita dell'elenco e a 2 giorni dalla scadenza di una voce aperta.
- **Migration:** no.
- **Test (TDD, Postgres):** periodo con un FIR cartaceo pericoloso dell'azienda produttore, uno dove è trasportatore, un FIR annullato, un lotto di registro in coda → le voci attese, nessun'altra; rigenerare → nessun doppione; FIR di un altro periodo o di un'altra azienda esclusi; scadenze dai default e da env; RLS; avviso una volta sola.
- **Fatto quando:** CI verde, termini marcati «indicativi» nel codice e nella risposta API (`scadenzaIndicativa: true`).
- **Review finale opus:** **sì** (scadenze legali, completezza dell'elenco).

### K8b — Esecuzione del riallineamento (onda 3, M)
- **File (nuovi salvo indicazione):** `apps/backend/src/infrastructure/jobs/rentri-riallineamento.job.ts` (+ spec), `apps/backend/src/application/rentri/continuita/riallineamento/{esegui-voce.use-case,esecutori}.ts` (+ spec + `esegui-voce.postgres.spec.ts` + `riallineamento.oracolo.spec.ts` contro la fake), `apps/backend/src/application/rentri/continuita/continuita-rentri.module.ts`.
- **Contenuto:** job ogni 5 min: aziende in giro (§5.3), voci automatiche in ordine, lock con scadenza, esecutori che chiamano solo casi d'uso esistenti (`TrasmettiFirPericolosoUseCase`, ricerca dopo incerto, stato F2-9, lettura delle copie registrate per chiudere `COPIA_CARTACEA`). Esito → stato della voce, conflitti come §5.3, 5 errori → `IN_ERRORE`. Si ferma se la continuità si riaccende o se il servizio non è `OPERATIVO`.
- **Migration:** no.
- **Contratti da K8a (obbligatori per K8b):**
  - `TRASMISSIONE_PERICOLOSO` di un FIR cartaceo è **a gesto** finché L9 non è chiuso: l'esecutore automatico non la tocca.
  - `TRASMISSIONE_REGISTRO` è `FATTA` solo quando il registro non ha annotazioni da trasmettere (`PREDICATO_DA_TRASMETTERE` più `IN_INVIO`/`ATTESA_ESITO`) con `created_at` ≤ massimo `chiuso_il` dei periodi dell'azienda: la voce aperta di un periodo precedente assorbe quelle dei periodi successivi (unico parziale) e K8a ne abbassa la scadenza a `LEAST`.
  - A ogni giro, per azienda: ricostruire i periodi chiusi con FIR `CANCELLED` senza voce `NUMERO_DA_ANNULLARE` (`CostruisciElencoUseCase.ricostruisciPerAnnulliMancanti`), e i periodi chiusi senza `elenco_completo_il`.
  - «Non dovuta» può chiudere una voce `IN_CORSO` con lock scaduto: se il worker è ancora vivo, il suo `FATTA` verrà respinto dal trigger (23514): gestirlo come «chiusa da altri». Ogni errore passa da `IN_CORSO` (`DA_FARE → IN_ERRORE` è vietata).
  - Un FIR annullato dopo la nascita di una voce `TRASMISSIONE_PERICOLOSO`/`COPIA_CARTACEA` rende quella voce `NON_DOVUTA` (§5.3).
- **Test (TDD):** oracolo con la fake: ente giù → nessuna voce toccata; ente tornato → pericoloso trasmesso una volta sola anche con due giri concorrenti; esito incerto (fake 503 dopo l'accettazione) → ricerca e adozione, nessun doppione; dato già presente all'ente → `FATTA_ALTROVE`; numero diverso → `IN_ERRORE` con `RENTRI_NUMERO_FIR_DIVERSO`; worker interrotto a metà → la voce si riprende dopo la scadenza del lock; voce `NUMERO_DA_ANNULLARE` mai eseguita in automatico.
- **Fatto quando:** CI verde, oracolo nella suite `test:oracolo`.
- **Review finale opus:** **sì** (idempotenza verso l'ente).

### K9 — FE: banner globale e pagina «Continuità RENTRI» (onda 3, M-L, senza Postgres)
- **File:** `apps/frontend/src/app/shared/components/layout.component.ts` (+ spec), `apps/frontend/src/app/features/rentri/continuita/{stato-ente-banner.component,continuita.component,continuita.service,riallineamento.component}.ts` (nuovi, + spec), `apps/frontend/src/app/app.routes.ts`, voce di menu nel file dei menu RENTRI esistente.
- **Contenuto:** banner sotto la topbar, sopra il contenuto: rosso «L'ente RENTRI non risponde dalle HH:MM (secondo le verifiche di WasteFlow)» con «Attiva la continuità» solo per ADMIN; giallo «lento»; blu «manutenzione programmata»; viola «Continuità attiva dal …: i FIR si emettono su carta»; verde «L'ente è tornato: chiudi la continuità». Polling di `GET /rentri/stato-ente` ogni 60 s, fermo con la scheda nascosta. Pagina: stato per servizio, storico delle transizioni, periodi, elenco di riallineamento con scadenze («indicativa»), azioni `riprova`/`non dovuta`, conferme con motivo. Accessibile (`role="status"`, `aria-live`).
- **Migration:** no.
- **Test (Karma):** ogni variante del banner; pulsante assente per non ADMIN; polling sospeso con la scheda nascosta; dialoghi con motivo obbligatorio; ordine e badge delle voci; 409 `RENTRI_IN_CONTINUITA` tradotto.
- **Fatto quando:** Karma verde sui file toccati, build FE.
- **Review finale opus:** no.

### K10 — FE: FIR in continuità (onda 3, M, senza Postgres)
- **File:** `apps/frontend/src/app/features/fir/{fir-detail.component,fir-list.component,avviso-scorta,fir.service}.ts` (+ spec), il componente del form di nuovo FIR in `features/fir/components/` che mostra l'avviso di scorta.
- **Contenuto:** badge «Cartaceo, continuità del GG/MM» in lista e dettaglio; stampa proposta col modello a 4 copie; azioni digitali disabilitate con il motivo (non nascoste, §4.4 del programma); avviso di scorta in continuità con i numeri rimasti e «non rifornibile»; dal dettaglio, link alla voce di riallineamento del FIR.
- **Migration:** no.
- **Test (Karma):** badge presente solo con periodo; pulsanti disabilitati con tooltip; avviso di scorta nelle tre varianti; stampa con 4 copie.
- **Fatto quando:** Karma verde, build FE.
- **Review finale opus:** no.

### K11 — e2e e runbook (onda 4, S-M)
- **File:** `e2e/tests/rentri/rentri-continuita.spec.ts` (nuovo), `e2e/utils/prepara-rentri.ts` (aiuto per i guasti K1), `docs/rentri/continuita-runbook.md` (nuovo).
- **Contenuto:** scenario completo sulla fake con `RENTRI_SONDA_ENTE_ATTIVA=true` solo nello stack e2e: guasto su `formulari` → banner rosso → ADMIN attiva → emissione → PDF con numero vidimato (verifica del testo e presenza dell'immagine QR) → operazione digitale bloccata con messaggio → guasto tolto → banner verde → disattiva → voce pericoloso fatta, voce copia cartacea a gesto. Secondo scenario: ente lento → banner giallo, nessuna proposta. Runbook: come si riconosce, chi accende, cosa dire al cliente, come forzare una dichiarazione SUPER_ADMIN, come leggere lo storico, cosa resta da verificare (§7).
- **Migration:** no.
- **Fatto quando:** e2e verde in CI nella passata RENTRI.
- **Review finale opus:** no.

---

## 9. Fuori da questo piano

1. Accensione della sonda e del rilevamento verso il **RENTRI reale**: dopo il demo (verifica di `/status`, autenticazione, soglie tarate sui tempi veri) e dopo i punti di §7.
2. Le decisioni legali di §7 e i testi che ne dipendono (banner, dicitura del PDF, contratto).
3. Caricamento differito delle scansioni (salvarle durante il disservizio e caricarle da sole al ritorno): oggi la voce `COPIA_CARTACEA` chiede il gesto. Da valutare dopo L4/L6.
4. Conversione di un FIR digitale in viaggio in cartaceo (L3).
5. Avvisi email o push per il disservizio: solo in-app, come gli altri avvisi; l'email riepilogativa si decide con quella della conservazione.
6. Pagina di stato pubblica per i clienti, o stato fornito dall'ente con un canale suo.
7. Disservizi del provider SDI o del conservatore: stesso schema applicabile, non in questo piano.

## 10. Rischi

- **R1 Falsi positivi.** Un difetto nostro (payload che fa 500, rete del VPS) sembra un ente giù. Mitigazione: almeno due aziende o la sonda; la continuità la accende una persona; i 4xx non contano.
- **R2 Falsi negativi con poco traffico.** Con la sonda spenta e un'azienda sola, il rilevamento arriva solo quando qualcuno prova. Mitigazione: la sonda, accesa dopo il demo; l'ADMIN può accendere la continuità comunque.
- **R3 Scorta insufficiente.** Un disservizio lungo esaurisce la scorta e la vidimazione è giù (il precedente del programma: due mesi). Il piano non risolve L2; Q3 propone una scorta dimensionata sul consumo.
- **R4 Tempesta al ritorno.** Tutte le aziende ripartono insieme contro un ente appena tornato. Mitigazione: `IN_RIPRESA`, quota ridotta, aziende in giro, limitatore per azienda.
- **R5 Sonda e 423.** Troppe sonde con una credenziale potrebbero sommarsi al traffico dell'azienda pilota. Mitigazione: 6 servizi ogni 2 minuti, sotto il limitatore della stessa azienda.

---

## 11. Domande per Graziano (solo decisioni di prodotto o legali)

I pezzi partono con l'opzione consigliata; tra parentesi i pezzi che cambiano se la risposta è diversa.

**Q1. Chi accende e spegne la modalità di continuità.** (K5, K6, K9)
1. **Rilevamento automatico, accensione e spegnimento dell'ADMIN con un clic dal banner; SUPER_ADMIN può dichiarare il disservizio per tutti (consigliata).** Passare al cartaceo cambia il documento legale: lo decide una persona dell'azienda, il sistema la avvisa e le prepara tutto.
2. Tutto automatico: il sistema accende la continuità al `NON_DISPONIBILE` e la spegne al ritorno, con avviso e possibilità di annullare. Più rapido, ma il cartaceo parte senza che nessuno l'abbia scelto.
3. Solo manuale: nessun rilevamento, l'ADMIN accende quando lo sa.

**Q2. FIR emessi su carta durante la continuità, al ritorno dell'ente.** (K8a, K8b)
1. **Restano formulari cartacei: si fanno solo gli adempimenti dovuti (registro, dati dei pericolosi, copia cartacea del trasportatore), senza creare il formulario digitale (consigliata).** Partenza e firme sono già avvenute su carta; ricrearle in digitale dopo sarebbe un documento che descrive un viaggio già fatto.
2. Si crea anche il formulario digitale col numero vidimato già usato, per avere l'xFIR e la quarta copia digitale: più completo all'ente, ma da validare col legale (L3, L4) e con firme apposte dopo i fatti.

**Q3. Scorta di numeri pensata per il disservizio.** (K2, K5, K10)
1. **Il sistema calcola e propone una scorta minima di continuità (consumo medio di 10 giorni lavorativi per sede), l'ADMIN la conferma e il rifornimento esistente la mantiene (consigliata).** Il sistema sa il consumo meglio dell'utente; quanti numeri vidimare resta una scelta dichiarata.
2. Il sistema la applica da solo, visibile e modificabile.
3. Nessuna proposta: resta la soglia che ogni ADMIN imposta oggi.

**Q4. Continuità quando l'ente funziona ma la sola azienda non riesce a usarlo** (certificato scaduto o revocato, ban 423 del chiamante). (K0, K6)
1. **No: la continuità vale solo per un disservizio dell'ente; i problemi dell'azienda portano a «Vai al certificato» e alla diagnostica (consigliata).** La norma sul cartaceo di emergenza riguarda il sistema, non le credenziali del singolo; aprirla qui renderebbe il cartaceo una scorciatoia.
2. Sì, con motivo obbligatorio e avviso al SUPER_ADMIN.
