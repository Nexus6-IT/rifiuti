# Pianificazione dei giri — design

Data: 2026-12-18. Decisioni di Graziano nel brainstorming dello stesso giorno. Base: `origin/master` `3c9fa720`.
Fonte: programma prodotto `docs/superpowers/plans/2026-09-11-programma-prodotto.md` §2 punto 6
(«Operatività quotidiana»); mappa dell'esistente del 18/12.

## Perché

Oggi chi pianifica i ritiri imposta a mano, ritiro per ritiro, ordine nel giro (`ordineGiro`), mezzo e
autista. Il problema da risolvere è **pianificare i giri**: WasteFlow propone i giri del giorno rispettando
i vincoli reali, l'ufficio corregge e conferma. Il resto della catena esiste già e non cambia (distinta dei
ritiri, app di campo, generazione ed emissione in serie dei FIR).

## Obiettivi

- «Proponi giri» per una data: distribuisce i ritiri PROGRAMMATI del giorno fra i mezzi attivi, sceglie
  l'autista, ordina le tappe, stima i km.
- Vincoli (tutti scelti da Graziano):
  1. **vicinanza / ordine di percorso** (distanza in linea d'aria);
  2. **portata del mezzo**;
  3. **ADR e abilitazioni** (mezzo e autista);
  4. **fasce orarie e zone**.
- Anteprima modificabile, poi conferma: solo la conferma scrive sui ritiri.
- **Mappa** del giro nella prima versione (richiesta di Graziano).
- Le tappe sono le **unità locali** del produttore (precisazione di Graziano: «i punti ritiro sono le unità
  locali»), cioè le sedi della ditta (`SedeDitta`) già referenziate dal ritiro con `produttoreSedeId`.

## Non obiettivi

- Prenotazioni dei clienti, contenitori/attrezzature, posizione dei mezzi in tempo reale.
- Distanze stradali, tempi di percorrenza, traffico (possibile seguito con OSRM, vedi Approcci).
- Finestre orarie al minuto, pause dell'autista, più giri dello stesso mezzo nello stesso giorno.
- Pianificazione su più giorni.

## Anti-obiettivi

- Un ritiro di rifiuto pericoloso proposto su un mezzo o autista non abilitato ADR.
- Un mezzo proposto oltre la portata senza che l'ufficio lo veda.
- Una proposta che cancella in silenzio le scelte fatte a mano dall'ufficio.
- Indirizzi di persone fisiche inviati a un servizio esterno.
- Un ritiro che sparisce dalla pianificazione: ogni ritiro del giorno è in un giro o fra i «non assegnati».

## Vincoli

- Migration solo additive; colonne/tabelle nuove con `tenant_id` sotto RLS ENABLE+FORCE e nel catalogo RLS.
- Modulo commerciale `ritiri` (lo stesso delle pagine ritiri).
- La CSP del frontend va estesa per le tessere della mappa; nessun altro dominio esterno.
- Workstation e VPS con poca RAM: niente servizi nuovi sul VPS in questa versione.

## Approcci considerati

1. **Linea d'aria + geocodifica una tantum — SCELTO da Graziano.** Coordinate salvate sulle unità locali,
   distanza haversine, euristica di assegnazione e ordinamento. Leggero, nessun servizio nuovo. Limite:
   sbaglia dove le strade girano molto; l'ordine resta correggibile. Il calcolo delle distanze sta dietro una
   porta, così si può passare a OSRM senza rifare il resto.
2. OSRM installato da noi: distanze stradali vere, ma qualche GB di RAM sul VPS condiviso. Scartato ora.
3. Servizio esterno di routing (Google, HERE): costo per richiesta e indirizzi a un terzo. Scartato.

## Decisioni prese

### Di Graziano
- Distanze in linea d'aria con geocodifica una tantum.
- Geocodifica esterna **solo per le unità locali di aziende** (ditta con P.IVA); per i produttori persone
  fisiche si usa il centro del comune o il punto messo a mano. Nessun indirizzo di persona fisica esce.
- Vincoli: vicinanza, portata, ADR, fasce e zone.
- Mappa nella prima versione. Tappe = unità locali.

### Del progettista (da controllare)
- **Coordinate sull'unità locale** (`SedeDitta`): latitudine, longitudine, origine (`GEOCODIFICA`,
  `CENTRO_COMUNE`, `MANUALE`), data. Calcolate alla creazione o al cambio di indirizzo (job asincrono, mai
  bloccante per il salvataggio). Un punto `MANUALE` non si sovrascrive al cambio d'indirizzo senza conferma.
- **Servizio di geocodifica**: Nominatim (OpenStreetMap) con rispetto della sua policy (una richiesta al
  secondo, User-Agent generico, cache); dietro una porta per cambiarlo. Kill switch
  `GEOCODIFICA_ESTERNA_ATTIVA` spento di default: spento = solo centro del comune e punti manuali.
- **Centro del comune**: tabella di riferimento con le coordinate dei comuni ISTAT (oggi i 7.904 comuni non
  hanno coordinate: il builder sceglie la fonte aperta e la carica come seed, senza chiamate a runtime).
- **Portata**: colonna nuova `portata_kg` sull'automezzo; la somma delle `quantitaPresunta` (in kg; le altre
  unità si convertono solo se convertibili, altrimenti il ritiro conta come «quantità ignota» e genera un
  avviso, non un blocco). Un mezzo senza portata accetta tutto con avviso.
- **ADR**: colonna nuova `adr` (booleano) sull'automezzo. Un ritiro è ADR se il CER è pericoloso (asterisco) —
  regola semplice dichiarata; l'autista è abilitato se `adrScadenza` è successiva alla data del giro.
- **Zone**: anagrafica nuova; una zona è un elenco di comuni, con i giorni della settimana in cui si serve e i
  mezzi preferiti. Un ritiro fuori dai giorni della sua zona non si sposta di data: si pianifica con un avviso sulla tappa.
  Senza zone configurate la proposta funziona lo stesso (solo vicinanza).
- **Fasce**: i ritiri MATTINA vengono prima dei POMERIGGIO nello stesso giro.
- **Partenza e ritorno**: il deposito dell'azienda (un'unità locale dell'azienda trasportatrice scelta nelle
  impostazioni; di default la sede principale).
- **Algoritmo**: assegnazione greedy per zona e vicinanza rispettando portata e ADR, poi ordine nearest-neighbour
  migliorato con 2-opt, separato per fascia. Deterministico (stessi dati = stessa proposta).
- **Ritiri bloccati**: un ritiro con mezzo/autista/ordine impostati a mano dopo l'ultima conferma è
  «bloccato»; la proposta lo tiene dov'è e pianifica il resto intorno. Si può sbloccare dall'anteprima.
- **Non assegnati**: ritiri che non entrano (portata, ADR, nessun mezzo, coordinate mancanti) in un elenco con il
  motivo; mai forzati.
- **Anteprima**: la proposta non si salva come entità (calcolata al volo); la conferma invia la proposta
  modificata con la `versione` di ogni ritiro (lock ottimistico come oggi): se un ritiro è cambiato nel
  frattempo, 409 e nuova proposta.
- **Mappa**: Leaflet con tessere OpenStreetMap (attribuzione obbligatoria), un colore per mezzo, punti numerati
  con l'ordine di passaggio, linea del giro, deposito evidenziato; clic sul punto = dettaglio del ritiro;
  trascinare una tappa fra i giri dall'elenco accanto alla mappa (non sulla mappa).
- **Pagina coordinate**: elenco delle unità locali con coordinate `CENTRO_COMUNE` o mancanti, con la mappa per
  spostare il punto (diventa `MANUALE`).
- **Permessi**: proporre e confermare = ADMIN e OPERATOR con scrittura dei ritiri; coordinate manuali = stessi.
- `docs/FEATURES.md` §4.8 descrive un'auto-assegnazione con GPS che non esiste: va riallineato a questo design.

## Chiarimenti dopo la lettura del builder

- **Obiettivo (Graziano)**: prima **meno mezzi** (quindi meno autisti in uscita), poi **meno km**. Un mezzo in
  più costa una giornata di autista.
- (Progettista) **Ritiri bloccati**: colonna nuova `pianificazione_origine` sul ritiro (`PROPOSTA` | `MANUALE`,
  NULL = mai pianificato). La conferma della proposta scrive `PROPOSTA`; ogni modifica a mano di mezzo, autista o
  ordine (PUT del ritiro, riprogramma) scrive `MANUALE`. «Proponi giri» ripianifica i NULL e i `PROPOSTA`, tiene
  fermi i `MANUALE`. Dall'anteprima si può sbloccare un `MANUALE`.
- (Progettista) **Fuori zona o fuori giorno**: il ritiro si pianifica lo stesso (la data la decide il ritiro) con un
  **avviso sulla tappa**; i «non assegnati» sono solo i ritiri che non possono stare in nessun giro (portata, ADR,
  nessun mezzo o autista compatibile, coordinate assenti). Ogni ritiro è in un giro o fra i non assegnati.
- (Progettista) **Trasportatore**: si pianificano solo i ritiri il cui trasportatore è un trasportatore
  dell'azienda (ha mezzi propri). Un ritiro va solo su mezzi e autisti dello **stesso trasportatore**; mezzi e
  autisti senza trasportatore valgono come del trasportatore principale dell'azienda. Il **deposito è per
  trasportatore** (impostazione; default la sede principale della sua ditta). Ritiri di trasportatori terzi
  restano fuori dalla proposta, elencati a parte.
- (Progettista) **Autisti**: un autista per mezzo per l'intero giro. Disponibili = attivi, patente non scaduta
  alla data, dello stesso trasportatore; ADR valido se il giro ha ritiri ADR. Le assenze non sono modellate:
  l'ufficio toglie un autista dall'anteprima. Con meno autisti che mezzi, i mezzi in più non escono.
- (Progettista) **Persona fisica**: ditta senza partita IVA. In dubbio si tratta come persona fisica (nessuna
  geocodifica esterna). Indirizzo incompleto = centro del comune; comune assente dalla tabella delle coordinate =
  «coordinate mancanti», il ritiro va fra i non assegnati finché qualcuno non mette il punto a mano.

## Cosa resta al builder

- Fonte e formato del seed delle coordinate dei comuni.
- Dettagli dell'euristica (pesi, criteri di parità), purché deterministica e con test su casi noti.
- Struttura delle tabelle (zone, comuni della zona, mezzi preferiti) e degli endpoint.
- Layout della pagina nello stile «Libro mastro».
- Test: unit sull'algoritmo (portata, ADR, fasce, zone, bloccati, non assegnati, determinismo), Postgres su
  RLS e lock ottimistico, Karma su anteprima e mappa (Leaflet simulato), E2E «proponi → correggi → conferma →
  distinta».

```mermaid
flowchart LR
  R[Ritiri PROGRAMMATI del giorno] --> P[Proponi giri]
  C[Coordinate unita locali] --> P
  M[Mezzi: portata, ADR] --> P
  A[Autisti: ADR valido] --> P
  Z[Zone e giorni] --> P
  P --> V[Anteprima: elenco + mappa]
  V -->|correzioni| V
  V -->|conferma| S[(ritiri: mezzo, autista, ordineGiro)]
  S --> D[Distinta, app campo, FIR]
  P --> N[Non assegnati con motivo]
```
