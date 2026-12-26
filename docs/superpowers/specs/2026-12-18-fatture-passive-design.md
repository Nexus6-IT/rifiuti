# Fatture passive (4.5p) — design

Data: 2026-12-18. Decisioni di Graziano nel brainstorming dello stesso giorno. Base: `origin/master` `3c9fa720`.
Fonte: piano SDI `docs/superpowers/plans/2026-11-18-sdi-provider.md`, domanda D5 e rischio R10.

## Perché

Un'azienda che gestisce rifiuti riceve fatture da trasportatori, impianti di destino, consorzi e altri
fornitori. Oggi WasteFlow gestisce solo le fatture **emesse**. L'obiettivo è dare al cliente **un unico
archivio consultabile** delle fatture ricevute, accanto alle emesse, senza dover aprire il cassetto
fiscale o il portale del provider.

## Obiettivi

- Ricevere le fatture passive in due modi, che finiscono nello **stesso archivio**:
  1. dal provider SDI (webhook più riconciliazione periodica), come per le emesse;
  2. con il **caricamento manuale** degli XML scaricati dal cassetto fiscale (file singoli `.xml`/`.xml.p7m`
     o uno zip).
- Evitare i doppioni quando la stessa fattura arriva dalle due strade.
- Una pagina «Fatture ricevute» con elenco, ricerca e dettaglio leggibile; scarico del file originale.

## Non obiettivi

- Nessun legame con FIR, movimenti, costi o contratti; nessun controllo dei prezzi fatturati.
- Nessuna registrazione contabile, nessun export al commercialista, nessuno scadenzario dei pagamenti.
- Nessun esito del committente (accettazione/rifiuto) verso il fornitore: per le FPR12 fra privati non esiste.
- Nessuna conservazione a norma delle passive in questo pezzo (seguito possibile).
- Nessuna FPA12 ricevuta (le aziende clienti sono private).

## Anti-obiettivi (fallimento anche se «funziona»)

- Una fattura di un'azienda visibile a un'altra azienda (RLS obbligatoria).
- Un file caricato o ricevuto che viene modificato dopo l'archiviazione (l'originale è immutabile).
- Un XML malevolo che esegue codice o legge file del server (XXE, entità esterne, zip bomb).
- Doppioni silenziosi della stessa fattura.

## Vincoli

- Solo il provider `fake` esiste oggi; il provider reale (Openapi) e la registrazione del codice destinatario
  `PIC7CPS` all'Agenzia delle Entrate arrivano con il pilota. La ricezione dal provider si costruisce e si
  prova sul `fake`; in produzione resta inattiva finché un'azienda non ha provider e onboarding.
- Modulo commerciale `sdi` (come le emesse): senza modulo, rotte, job e pagina ignorano l'azienda.
- Migration solo additive; ogni tabella nuova con `tenant_id` ha RLS ENABLE+FORCE ed entra nel catalogo RLS.
- Kill switch esistenti invariati (`SDI_INVII_ATTIVI` resta spento: riguarda solo gli invii).

## Approcci considerati

1. **Solo provider** (webhook + riconciliazione). Semplice, riusa tutto, ma inutile fino al pilota.
2. **Solo caricamento manuale.** Utile subito, nessun costo per transazione, ma tutto a mano.
3. **Entrambi in un solo archivio — SCELTO da Graziano.** Usabile subito con il caricamento, passa al provider
   quando il pilota parte; l'archivio e la pagina sono gli stessi, il costo in più è solo l'upload.

## Decisioni prese

- Graziano: scopo = archivio e consultazione; ricezione = provider + caricamento manuale.
- (Scelta del progettista) **Tabella propria** `fatture_ricevute`, non `trasmissioni_sdi`: quest'ultima è legata
  a `documento_id` delle fatture emesse e alla sua macchina a stati di invio. Il valore `RICEVUTA` dell'enum
  `direzione` resta inutilizzato (documentarlo).
- (Scelta del progettista) **Una riga per fattura**, non per file: un file FatturaPA può contenere più
  `FatturaElettronicaBody` (lotto). Il file originale si salva una volta e le righe lo referenziano.
- (Scelta del progettista) **Chiave anti-doppione**: P.IVA/CF del cedente + tipo documento + numero + data
  della fattura, unica per azienda. Lo sha256 del file evita di ricaricare lo stesso file; la chiave logica
  evita il doppione fra un `.p7m` dal provider e un `.xml` caricato a mano. Al doppione: nessun errore, esito
  «già presente» e il canale di arrivo si aggiunge alla riga esistente.
- (Scelta del progettista) **Origine** della riga: `PROVIDER` o `CARICAMENTO`, più chi l'ha caricata e quando.
- (Scelta del progettista) **Destinatario controllato**: la fattura si archivia solo se il cessionario
  (P.IVA o CF) è l'azienda stessa; altrimenti il caricamento la rifiuta con un messaggio chiaro, e dal provider
  finisce in un elenco di eventi scartati con segnalazione Bugsink.
- (Scelta del progettista) **Lettura del file**: `.p7m` si apre estraendo il contenuto CAdES senza verificare
  la catena (verifica della firma = seguito); parser XML con entità esterne e DTD disattivati; limite di
  dimensione per file (5 MB) e per zip (50 MB, 500 file, nessuna cartella annidata oltre un livello).
- (Scelta del progettista) **Dettaglio leggibile**: HTML generato dal backend dai campi estratti (cedente,
  numero, data, righe, riepiloghi IVA, totale, pagamento, allegati elencati), non il foglio di stile XSL
  dell'AdE (evita un motore XSLT nel backend). Scarico del file originale e degli allegati.
- (Scelta del progettista) **Permessi**: lettura per chi ha la lettura della fatturazione; caricamento solo ADMIN
  e OPERATOR con permesso di scrittura della fatturazione. Nessuna cancellazione (solo SUPER_ADMIN, seguito).
- (Scelta del progettista) **Webhook**: si estende `EsitoWebhook` con un evento «fattura ricevuta» e si aggiunge
  alla porta un metodo di ripiego per elencare le fatture ricevute in un intervallo (riconciliazione ogni 6 ore,
  come le notifiche). Il `fake` simula entrambi.
- (Scelta del progettista) **Onboarding**: nuovo passo `CODICE_DESTINATARIO_REGISTRATO` nella checklist di
  `/sdi/configurazione`, spuntato a mano, con il testo che spiega la registrazione di `PIC7CPS` (rischio R10).

## Chiarimenti dopo la lettura del builder (scelte del progettista)

- **Identificativo del cedente nella chiave**: `IdFiscaleIVA` (IdPaese + IdCodice) se presente, altrimenti
  `CodiceFiscale`. Così un cedente estero ha una chiave valida. Chiave unica per azienda:
  (cedente, `TipoDocumento`, `Numero`, `Data`).
- **Tutti i tipi documento si archiviano**, comprese TD16-TD19 (integrazioni e autofatture), purché il
  cessionario sia l'azienda; il tipo si mostra in elenco e si può filtrare. Nessuna logica contabile su di essi.
- **Lotti**: si archivia body per body nella stessa transazione. Un body già presente = «già presente», gli
  altri si archiviano. Se il file non è leggibile o un body è invalido rispetto ai campi minimi (cedente, tipo,
  numero, data, totale), si rifiuta **tutto il file** con l'elenco dei motivi: niente archivio parziale di un
  file rotto.
- **Azienda di un evento del provider**: la risolve il token del webhook già per azienda
  (`risoluzione-tenant-sdi.service.ts`), poi il controllo «cessionario = azienda» conferma. Se non combaciano,
  evento scartato e segnalato (mai assegnato a un'altra azienda). Madre e figlie con la stessa P.IVA restano
  separate perché decide il token, non la P.IVA.
- **p7m**: estrazione del contenuto con `node-forge` (già dipendenza del backend), nessuna libreria nuova.
  La pagina mostra «firma non verificata» accanto ai file firmati; la verifica della firma è un seguito.
- **Durata**: nessuna cancellazione automatica; l'archivio non sostituisce la conservazione a norma (obbligo del
  cliente, 10 anni) e la pagina lo dice in una riga. Nessun job di archiviazione in questo pezzo.

## Cosa resta al builder

- Schema esatto delle tabelle (file, fatture, eventuali allegati), indici di ricerca.
- Ritmo e finestra della riconciliazione; gestione dei limiti del provider.
- Dettagli della pagina (filtri, ordinamento, paginazione) secondo lo stile «Libro mastro».
- Test: unit sul parser (lotti, p7m, XXE, zip), Postgres su RLS e doppioni, Karma sulla pagina, E2E sul `fake`
  (arrivo da webhook, caricamento manuale, doppione fra i due canali).

```mermaid
flowchart LR
  P[Provider SDI<br/>webhook / riconciliazione] --> R[Ricezione]
  U[Caricamento manuale<br/>xml, p7m, zip] --> R
  R --> V{Cessionario = azienda?<br/>doppione?}
  V -- no --> S[Scartata / gia presente]
  V -- si --> A[(fatture_ricevute<br/>+ file originale)]
  A --> G[Pagina Fatture ricevute]
```
