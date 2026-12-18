# Piano H (pila 6): conservazione a norma tramite conservatore esterno

Data: 07/12/2026. Base: `origin/master` `22223bd9` (pila 5 fusa, PR #151). Solo piano: questo file è l'unica modifica del branch `docs/piano-conservazione`.

Fonti: piano della pila 6, sezione H (Q1 = A: si parte adesso, solo su fake); decisioni di Graziano dell'01/11 sulla conservazione (contratto diretto del cliente, conservatore unico, modulo opzionale a pagamento, perimetro registro/FIR/fatture); ricerca sulla conservazione dell'01/11 nella cartella di analisi (`conservazione-documenti.md`); programma di prodotto dell'11/09 (§2, riga 5: «necessaria per non essere scartati»); piano SDI `2026-11-18-sdi-provider.md` (4.5a-c), che è il modello di questo piano; ADR `docs/adr/2026-12-04-xfir-archivio-e-download-automatico.md`; DPA `docs/legal/dpa.md` §7.

---

## 1. Obiettivo e perimetro

**Obiettivo.** WasteFlow prepara i pacchetti di versamento (PdV) di registro, FIR e fatture di un'azienda e li versa al conservatore **scelto e contrattualizzato dal cliente**, con le credenziali del cliente cifrate per azienda. WasteFlow riceve il rapporto di versamento, lo conserva, ne verifica le impronte e mostra lo stato all'utente. Il conservatore sta dietro una porta (`Conservatore`). In questo piano esiste **solo l'adattatore fake**. L'adattatore reale (Aruba DocFly) si aggiunge dopo, senza toccare il dominio.

**Decisioni già prese (01/11 e 07/12), non si ridomandano**
- Contratto con il conservatore: **ogni cliente direttamente**. WasteFlow usa le credenziali/API del conservatore del cliente.
- **Conservatore unico** per fatture, registri e FIR. Non si attiva la conservazione del provider SDI.
- **Modulo opzionale a pagamento**: chi lo attiva ha il versamento automatico, gli altri gestiscono da sé (export già esistenti).
- **Perimetro: registro, FIR e fatture.** Contratti, MUD e pesate dopo.
- **Si parte adesso, solo su fake** (Q1 = A della pila 6): porta, modello, configurazione, versamento e job, con l'interruttore spento.

**Cosa sì**
- Configurazione per azienda: conservatore, ambiente, credenziali cifrate (`infrastructure/crypto/segreti.ts`, chiave dedicata), identificativo dell'archivio presso il conservatore, responsabile della conservazione, tipi di documento attivi, checklist di onboarding, verifica della connessione, interruttore `versamento_attivo` spento di default.
- Pacchetti di versamento per **registro** (esportazioni XML firmate), **FIR** (xFIR) e **fatture** (XML FatturaPA più notifiche SDI): indice del pacchetto, metadati per documento, impronte SHA-256 di ogni file e del pacchetto, chiave naturale e versione.
- Versamento con stati, idempotenza, ritentativi con backoff, stato `INCERTO` più riconciliazione, interruttore d'emergenza via env.
- Rapporto di versamento: ricezione, conservazione dei byte, verifica delle impronte contro il nostro indice.
- Audit: cronologia per pacchetto in una tabella di solo inserimento, più l'audit generale per le modifiche della configurazione (senza segreti).
- Avvisi: scadenza del versamento del registro, pacchetti rifiutati o in errore, sonda di salute.
- Frontend: scheda di configurazione, lista e dettaglio dei pacchetti, download dell'indice e del rapporto, «Riprova».

**Cosa no (in questo piano)**
- **Adattatore reale Aruba DocFly** (o altri): dopo il contratto di prova con Aruba. La porta è pensata per accoglierlo (§4.1).
- **Accensione**: `CONSERVAZIONE_VERSAMENTI_ATTIVI` resta assente in produzione, nessuna azienda con `versamento_attivo = true`, il fake è rifiutato in produzione. Si accende solo su decisione di Graziano, dopo l'adattatore reale e la verifica legale.
- **Verifica legale** di ruoli (titolare, responsabile della conservazione, delegato, ruolo di WasteFlow), termini (3 anni registro/FIR da fonte secondaria, 10 anni fatture), set minimo di metadati (Allegato 5 delle Linee guida AgID, non letto) e formato dell'indice. Il piano lascia questi punti **configurabili e marcati**, non li decide.
- Esibizione e restituzione (PdD) dal conservatore, procedura di uscita: dopo l'adattatore reale. La porta lascia il posto.
- Contratti, MUD, pesate, fatture passive, documenti dell'archivio importato dal gestionale precedente.
- FIR cartacei: vedi D4.
- Firma del pacchetto da parte nostra: vedi D1. Il default di questo piano è che firma e marca le appone il conservatore su delega.

---

## 2. Stato attuale verificato su master

| Cosa | Dove | Nota per la conservazione |
|---|---|---|
| Cifratura AES-256-GCM `iv:tag:ct` condivisa | `apps/backend/src/infrastructure/crypto/segreti.ts` (`cifraSegreto`/`decifraSegreto`) | Si riusa con una chiave nuova `CONSERVAZIONE_CREDENTIAL_ENC_KEY`. |
| Porta + registro degli adattatori con fake rifiutato in produzione | `application/fatturazione/sdi/provider-sdi.port.ts`, `registro-provider-sdi.ts` | Modello di `conservatore.port.ts` e `registro-conservatori.ts`. |
| Configurazione per azienda con credenziali write-only, verifica, interruttore, audit | `application/sdi/configurazione-sdi.service.ts` (audit `SDI_CONFIGURAZIONE_*`), `api/sdi/configurazione-sdi.controller.ts` | Stesso schema, stessi test (credenziali mai in risposta, log, audit). |
| Interruttore d'emergenza letterale `true` | `application/sdi/invii-sdi-attivi.ts` | Copia: `CONSERVAZIONE_VERSAMENTI_ATTIVI`. |
| Job per azienda: client di sistema solo per elencare, flag anti-sovrapposizione, una query per il modulo, contesto azienda | `infrastructure/jobs/sdi-invio.job.ts`, `ModuliAttiviService.tenantConModulo` | Modello dei job di preparazione, versamento e riconciliazione. |
| Catalogo moduli (`ENTERPRISE` = tutti) | `application/admin/feature-catalog.ts:15-55`; FE `features/admin/tenants/tenant-admin.{service,component}.ts` | Chiave nuova `conservazione`. |
| Registro: esportazioni XML firmate e concatenate (`precedente_id`, `digest_value`), `sha256_file`, XML gzip, stato di validazione RENTRI | `schema.prisma` `EsportazioneRegistroRentri` (`esportazioni_registro_rentri`); job mensile `application/rentri/registro/esportazione-mensile.*` | Sorgente del PdV del registro. Da verificare se `sha256_file` è sul file gzip o sull'XML (C5, T0). |
| xFIR: versioni per FIR, `sha256`, `stato_formulario`, `origine` | `FirXfirRentri` (`fir_xfir_rentri`); ADR 2026-12-04 | Sorgente del PdV del FIR. L'ADR prevede già lo spostamento su storage a oggetti «col modulo di conservazione». |
| Fatture: XML immutabile sul `DEFINITIVO`, trasmissioni e notifiche SDI di solo inserimento | `documenti_fattura` (trigger fail-closed), `TrasmissioneSdi`, `NotificaSdi` | Sorgente del PdV della fattura. R9 del piano SDI: i dati da versare sono già pronti. |
| Catalogo RLS: 116 tabelle con `tenant_id` | `infrastructure/persistence/rls-catalogo.postgres.spec.ts:117` | Questo piano aggiunge 4 tabelle: 116 → 120. |
| Elenco dei model tenant-scoped dell'estensione Prisma | `infrastructure/persistence/prisma-rls.extension.ts:103,209` | 4 model nuovi. |
| Tabelle di solo inserimento | `prisma/sql/ruoli-db.sql` (`v_solo_inserimento`) | Documenti ed eventi del pacchetto. |
| Variabili env del backend controllate contro il compose | `core/config/infrastruttura-prod.guard.spec.ts` (`NON_PASSATE`) | Due variabili nuove, non passate in produzione con motivo. |
| Sonda di salute | `application/admin/system-health/{evidenze-db,system-health}.service.ts` (`verificaTrasmissioniSdi`) | Controllo nuovo `conservazione-pacchetti`. |
| Notifiche in-app | enum `notification_type` in `schema.prisma:980` | Due valori nuovi (C9). |
| DPA | `docs/legal/dpa.md` §7.2: «la conservazione a norma presso un conservatore accreditato è del Titolare» | Coerente col modello «contratto diretto del cliente». Da rileggere con il legale prima dell'accensione. |
| Conservatore | **assente** | — |

---

## 3. Ruoli (da validare con il legale, fuori da questo piano)

- **Titolare dell'oggetto di conservazione: l'azienda cliente.**
- **Responsabile della conservazione: una persona dell'azienda cliente**, indicata nella configurazione. Delega le attività al conservatore con l'atto previsto dal contratto del conservatore.
- **Conservatore: il fornitore scelto dal cliente**, con contratto diretto.
- **WasteFlow: produttore tecnico dei pacchetti e responsabile del trattamento** (DPA). Prepara e invia, non firma, non conserva a norma. L'archivio nelle nostre tabelle **non** è conservazione a norma e la UI non lo deve mai chiamare così.

La checklist di onboarding (§4.6) registra che questi passi sono fatti. WasteFlow non verifica gli atti, ne registra solo la dichiarazione dell'ADMIN con data e utente.

---

## 4. Design

### 4.1 Porta e adattatori

`apps/backend/src/application/conservazione/conservatore.port.ts` (application, nessuna dipendenza da Nest o Prisma). Il contenuto è fissato qui, così i pezzi dell'onda 1 lavorano in parallelo sullo stesso contratto:

```ts
import type { AmbienteConservazione, CodiceConservatore, TipoDocumentoConservazione } from '../../domain/conservazione/codici'

/** Credenziali in chiaro, decifrate solo al momento dell'uso, mai loggate. */
export interface CredenzialiConservatore { [chiave: string]: string | undefined }

export interface ContestoConservatore {
  ambiente: AmbienteConservazione
  credenziali: CredenzialiConservatore
  /** Archivio del titolare presso il conservatore (per esempio uno per P.IVA). */
  idArchivio: string
}

export interface TitolareDaVerificare { partitaIva: string; codiceFiscale: string }
export type EsitoVerificaConservatore = { ok: true; dettaglio: string } | { ok: false; dettaglio: string }

export interface DocumentoDaVersare {
  nomeFile: string
  tipoMime: string
  contenuto: Buffer
  sha256: string
  metadati: Record<string, string>
}

export interface PacchettoDaVersare {
  /** Id del pacchetto: rende il versamento idempotente. */
  chiaveIdempotenza: string
  tipoDocumento: TipoDocumentoConservazione
  /** Classe documentale presso il conservatore (mappata per tipo nella configurazione). */
  classeDocumentale: string
  indice: Buffer
  indiceSha256: string
  documenti: DocumentoDaVersare[]
}

export type EsitoVersamento =
  | { tipo: 'ACCETTATO'; idVersamento: string }
  /** Errore permanente: metadati non validi, classe inesistente, archivio non abilitato. */
  | { tipo: 'RIFIUTATO'; codice: string; messaggio: string }
  /** 5xx, 429, rete, quota: si ritenta. */
  | { tipo: 'TRANSITORIO'; codice: string; ritentaDopoMs?: number }
  /** Timeout dopo l'invio dei byte: non si sa se il conservatore l'ha ricevuto. */
  | { tipo: 'INCERTO' }

export interface RapportoVersamento {
  /** Byte del rapporto come li da il conservatore (XML o PDF firmato). */
  file: Buffer
  tipoMime: string
  firmato: boolean
  /** Impronte dei documenti presi in carico, lette dal rapporto (nomeFile -> sha256). */
  impronte: Record<string, string>
  presoInCaricoIl: Date
}

export type StatoVersamentoRemoto =
  | { tipo: 'IN_ELABORAZIONE' }
  | { tipo: 'PRESO_IN_CARICO'; rapporto: RapportoVersamento }
  | { tipo: 'RIFIUTATO'; codice: string; messaggio: string }

export interface Conservatore {
  readonly codice: CodiceConservatore
  /** Prova credenziali e archivio; nessun versamento. */
  verifica(ctx: ContestoConservatore, titolare: TitolareDaVerificare): Promise<EsitoVerificaConservatore>
  /** Versamento idempotente: la stessa chiave non genera un secondo versamento. */
  versa(ctx: ContestoConservatore, p: PacchettoDaVersare): Promise<EsitoVersamento>
  /** Riconciliazione dopo un INCERTO: cerca per chiave o per impronta dell'indice. */
  cerca(ctx: ContestoConservatore, q: { chiaveIdempotenza: string; indiceSha256: string }): Promise<{ idVersamento: string } | null>
  /** Polling dello stato del versamento e del rapporto. */
  stato(ctx: ContestoConservatore, idVersamento: string): Promise<StatoVersamentoRemoto>
}

export const CONSERVATORI = Symbol('CONSERVATORI')
```

- Niente webhook: i conservatori che conosciamo danno il rapporto via polling. Se Aruba ha un callback, si aggiunge con l'adattatore reale.
- Esibizione e restituzione (`esibisci`, `esporta`) restano fuori: si aggiungono alla porta con l'adattatore reale, quando le API sono note.
- `infrastructure/conservazione/fake/conservatore-fake.ts`: in memoria e deterministico. L'esito dipende dall'ultimo carattere di `idArchivio`: `1` = RIFIUTATO, `2` = TRANSITORIO alle prime due chiamate e poi ACCETTATO, `3` = INCERTO alla prima e trovato da `cerca()`, `4` = INCERTO e non trovato, `5` = rapporto con un'impronta diversa, altro = ACCETTATO e rapporto alla seconda chiamata di `stato()`. Il rapporto del fake è un XML che elenca nome file e sha256 dei documenti ricevuti, `firmato: false`.
- `RegistroConservatori`: sceglie l'adattatore dal codice salvato in configurazione; in produzione `fake` è rifiutato (come `RegistroProviderSdi`).

### 4.2 Codici del dominio

`apps/backend/src/domain/conservazione/codici.ts`, contenuto fissato:

```ts
export const CODICI_CONSERVATORE = ['fake', 'aruba'] as const
export type CodiceConservatore = (typeof CODICI_CONSERVATORE)[number]

export const AMBIENTI_CONSERVAZIONE = ['TEST', 'PRODUZIONE'] as const
export type AmbienteConservazione = (typeof AMBIENTI_CONSERVAZIONE)[number]

export const TIPI_DOCUMENTO_CONSERVAZIONE = ['REGISTRO', 'FIR', 'FATTURA'] as const
export type TipoDocumentoConservazione = (typeof TIPI_DOCUMENTO_CONSERVAZIONE)[number]

export const STATI_PACCHETTO = [
  'DA_VERSARE', 'IN_VERSAMENTO', 'INCERTO', 'VERSATO', 'CONSERVATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO',
] as const
export type StatoPacchetto = (typeof STATI_PACCHETTO)[number]

/** Stati da cui non si esce: si rifà un pacchetto nuovo (versione successiva). Eccezioni (B1): ERRORE_VERSAMENTO e RIFIUTATO -> ANNULLATO. */
export const STATI_TERMINALI: readonly StatoPacchetto[] = ['CONSERVATO', 'RIFIUTATO', 'ERRORE_VERSAMENTO', 'ANNULLATO']

/**
 * Perché un pacchetto è stato annullato (D5, B1 di C8). Obbligatorio con ANNULLATO, vuoto altrimenti.
 * Da DA_VERSARE valgono tutti tranne SORGENTE_ALTERATA; da ERRORE_VERSAMENTO e RIFIUTATO vale solo SORGENTE_ALTERATA.
 */
export const MOTIVI_ANNULLAMENTO = [
  'CAMBIO_AMBIENTE', 'CAMBIO_CONSERVATORE', 'CAMBIO_ARCHIVIO', 'TIPO_DISATTIVATO', 'CAMBIO_CLASSE', 'MANUALE',
  'SORGENTE_ALTERATA', 'SORGENTE_SUPERATA',
] as const
export type MotivoAnnullamento = (typeof MOTIVI_ANNULLAMENTO)[number]

export const TIPI_EVENTO_PACCHETTO = [
  'CREATO', 'PRENOTATO', 'VERSATO', 'TRANSITORIO', 'INCERTO', 'TROVATO', 'NON_TROVATO',
  'RIFIUTATO', 'ERRORE', 'RAPPORTO_RICEVUTO', 'RAPPORTO_NON_CORRISPONDENTE', 'SORGENTE_ALTERATA',
  'RIPROVATO', 'NOTIFICATO', 'ANNULLATO',
] as const
export type TipoEventoPacchetto = (typeof TIPI_EVENTO_PACCHETTO)[number]
```

`'aruba'` c'è già nei codici (e nel CHECK della migration) perché la configurazione si possa preparare; il registro lo rifiuta finché non esiste l'adattatore.

### 4.3 Modello dati (una migration additiva, pezzo C1)

Quattro tabelle con `tenant_id`, **RLS ENABLE + FORCE**, le due policy standard (`isolamento_azienda`, `sola_lettura`), GRANT come `ops/db-ruoli.sh`, FK composte `(id, tenant_id)`. Catalogo 116 → 120.

1. **`configurazioni_conservazione`** (una per azienda, UNIQUE su `tenant_id`)
   - `conservatore` VARCHAR CHECK in (`fake`,`aruba`), `ambiente` CHECK in (`TEST`,`PRODUZIONE`).
   - `credenziali_cifrate` TEXT NOT NULL (`iv:tag:ct`). Mai restituite dall'API: si possono solo sostituire.
   - `id_archivio` VARCHAR(200) NOT NULL.
   - `classi_documentali` JSONB NOT NULL default `{}`: tipo documento → classe presso il conservatore.
   - `tipi_attivi` TEXT[] NOT NULL default `{}`, CHECK sottoinsieme di `REGISTRO`,`FIR`,`FATTURA`.
   - `responsabile_nome` VARCHAR(200) NULL, `responsabile_ruolo` VARCHAR(200) NULL. Nessun codice fiscale di persona.
   - `onboarding` JSONB NOT NULL default `{}`: passi spuntati con data e utente.
   - `versamento_attivo` BOOLEAN NOT NULL default **false**; CHECK: `versamento_attivo` richiede `verificata_il IS NOT NULL`.
   - `data_inizio` DATE NULL: documenti prodotti da questa data in poi (D3).
   - `verificata_il`, `ultimo_esito_verifica`, `versione`, timestamp.
2. **`pacchetti_conservazione`** (PdV, uno per tentativo di versamento di una chiave naturale)
   - `tipo_documento` enum `tipo_documento_conservazione`; `chiave_naturale` VARCHAR(200) (`REGISTRO:esportazione:<id>`, `FIR:formulario:<fir_id>:<xfir_id>`, `FATTURA:documento:<id>` (`chiaveNaturale` di C2)); `versione` INT ≥ 1; `sostituisce_id` FK composta NULL (pacchetto precedente della stessa chiave **e dello stesso ambiente**). `ambiente` (`TEST`/`PRODUZIONE`, copia della configurazione al momento della preparazione) è parte dell'identità del pacchetto e non cambia mai.
   - `conservatore`, `ambiente`, `id_archivio` (copie al momento della preparazione).
   - `periodo_da`, `periodo_a` DATE; `scadenza_versamento` DATE NULL (calcolata, D2).
   - `indice` BYTEA, `indice_sha256` CHAR(64), `numero_documenti`, `dimensione_byte` BIGINT.
   - `stato` enum `stato_pacchetto_conservazione` (§4.4), `id_versamento` VARCHAR NULL, `tentativi`, `prossimo_tentativo_il`, `prenotato_il`, `ultimo_errore_codice`, `ultimo_errore_messaggio` (troncato a 500, senza dati personali).
   - `rapporto` BYTEA NULL, `rapporto_sha256` CHAR(64) NULL, `rapporto_tipo_mime`, `rapporto_firmato` BOOLEAN NULL, `preso_in_carico_il`, `rapporto_ricevuto_il`, `rapporto_corrisponde` BOOLEAN NULL.
   - `creato_da` UUID NULL (null = job), `versione_riga`, timestamp.
   - UNIQUE `(tenant_id, ambiente, chiave_naturale, versione)`.
   - **Unico parziale**: un solo pacchetto «vivo» per chiave **e ambiente**, `UNIQUE (tenant_id, ambiente, chiave_naturale) WHERE stato NOT IN ('RIFIUTATO','ERRORE_VERSAMENTO','ANNULLATO')`. Un `CONSERVATO` resta vivo: la stessa chiave non si riversa **nello stesso ambiente**; in un altro ambiente sì: un `CONSERVATO` in `TEST` non impedisce di versare lo stesso documento in `PRODUZIONE`, né viceversa (le rettifiche del registro stanno nelle esportazioni successive, che hanno chiave propria).
   - CHECK: `VERSATO`/`CONSERVATO` hanno `id_versamento`; `CONSERVATO` ha `rapporto` e `rapporto_sha256`; `ERRORE_VERSAMENTO`/`RIFIUTATO` hanno `ultimo_errore_codice`; `motivo_annullamento` (elenco chiuso `MOTIVI_ANNULLAMENTO`) è obbligatorio con `ANNULLATO` e vuoto con ogni altro stato. Un pacchetto nasce sempre `DA_VERSARE` e senza esiti (trigger BEFORE INSERT).
   - Indici `(tenant_id, stato, prossimo_tentativo_il)` per il job, `(tenant_id, tipo_documento, periodo_da)` per la lista.
   - Trigger di transizione (stessa eccezione dichiarata della 4.5a): rifiuta le transizioni fuori da §4.4 e ogni modifica di `chiave_naturale`, `versione`, `tipo_documento`, `indice`, `indice_sha256`; `rapporto*` si scrivono una volta sola; DELETE negato.
3. **`documenti_pacchetto_conservazione`** (**solo inserimento**)
   - `pacchetto_id` FK composta, `ordine`, `nome_file`, `tipo_mime`, `sha256` CHAR(64), `dimensione` BIGINT, `metadati` JSONB.
   - `sorgente_tabella` VARCHAR CHECK in (`esportazioni_registro_rentri`,`fir_xfir_rentri`,`documenti_fattura`,`notifiche_sdi`), `sorgente_id` UUID.
   - **I byte non si copiano**: le sorgenti sono già immutabili (trigger di `documenti_fattura`, solo inserimento di `notifiche_sdi`, versioni per sha di `fir_xfir_rentri`, XML firmato di `esportazioni_registro_rentri`). Il job rilegge la sorgente e ne ricontrolla lo sha256 prima di versare (`SORGENTE_ALTERATA`). Se il volume cresce, si sposta tutto su storage a oggetti insieme all'xFIR (ADR 2026-12-04), fuori da questo piano.
   - UNIQUE `(tenant_id, pacchetto_id, ordine)` e `(tenant_id, pacchetto_id, nome_file)`.
4. **`eventi_pacchetto_conservazione`** (**solo inserimento**, cronologia e audit del pacchetto)
   - `pacchetto_id`, `tipo` CHECK in `TIPI_EVENTO_PACCHETTO`, `stato_da`, `stato_a` NULL, `codice` VARCHAR NULL, `messaggio` VARCHAR(500) NULL, `utente_id` NULL, `creato_il`.
   - Indice `(tenant_id, pacchetto_id, creato_il)`.

`documenti_pacchetto_conservazione` ed `eventi_pacchetto_conservazione` entrano in `v_solo_inserimento` di `prisma/sql/ruoli-db.sql`, con REVOKE anche in migration se i ruoli esistono, e con trigger che le proteggono anche dal proprietario (come l'archivio importato I11).

### 4.4 Stati e regole (dominio puro, `domain/conservazione/`)

```mermaid
stateDiagram-v2
  [*] --> DA_VERSARE: preparazione (job o «Prepara ora»)
  DA_VERSARE --> IN_VERSAMENTO: job prenota (FOR UPDATE SKIP LOCKED)
  DA_VERSARE --> ANNULLATO: cambio di configurazione (PUT C4) o ADMIN a mano, con motivo
  IN_VERSAMENTO --> VERSATO: ACCETTATO (id_versamento)
  IN_VERSAMENTO --> DA_VERSARE: TRANSITORIO (backoff, max 5)
  IN_VERSAMENTO --> ERRORE_VERSAMENTO: 5 tentativi superati o SORGENTE_ALTERATA
  IN_VERSAMENTO --> RIFIUTATO: RIFIUTATO dal conservatore
  IN_VERSAMENTO --> INCERTO: INCERTO o stallo > 15 min
  INCERTO --> VERSATO: cerca() trova il versamento
  INCERTO --> DA_VERSARE: cerca() conferma l'assenza
  VERSATO --> CONSERVATO: rapporto ricevuto (impronte verificate o no, vedi sotto)
  VERSATO --> RIFIUTATO: stato() RIFIUTATO
  RIFIUTATO --> [*]: «Riprova» = pacchetto nuovo, versione + 1
  ERRORE_VERSAMENTO --> [*]: «Riprova» = pacchetto nuovo, versione + 1
  ERRORE_VERSAMENTO --> ANNULLATO: ADMIN a mano, sorgente alterata (B1)
  RIFIUTATO --> ANNULLATO: ADMIN a mano, sorgente alterata (B1)
  DA_VERSARE --> ANNULLATO: FIR superato da uno più recente (SORGENTE_SUPERATA, riconciliazione)
  ANNULLATO --> [*]: la preparazione crea la versione successiva, che sostituisce l'annullato
  CONSERVATO --> [*]
```

- **`ANNULLATO` (D5, esteso da B1)**: unica uscita da `DA_VERSARE` oltre alla prenotazione (un pacchetto già prenotato o versato non si annulla); **eccezione B1 (C8, decisa da Graziano)**: anche da `ERRORE_VERSAMENTO` (qualunque ultimo errore) e da `RIFIUTATO`, solo ADMIN, solo col motivo `SORGENTE_ALTERATA` e solo se il controllo delle impronte (lo stesso di «Riprova», rieseguito da `annulla`) conferma la sorgente alterata o sparita (altrimenti 409 `SORGENTE_INTEGRA`), con evento `ANNULLATO` e utente. Il trigger fissa stati e motivo (quel motivo solo da quei due stati, e da lì solo quello): non può leggere i byte delle sorgenti, quindi la prova sta nel service. Libera la chiave: la preparazione (C5) crea la versione successiva ricostruita dai dati correnti **se la sorgente supera i suoi controlli** (un xFIR il cui contenuto non coincide più con la sua impronta salvata viene saltato con `SHA_NON_CORRISPONDE`: nessuna versione nuova finché la sorgente non torna coerente). Terminale, non occupa la chiave naturale. Il pacchetto che lo segue ha la **versione successiva** (pred + 1) con `sostituisce_id` = l'annullato (la v1 non si rifà: resta l'unico `(chiave, versione)` e ogni versione > 1 ha un predecessore); lo crea la preparazione (C5), non «Riprova». Chi lo innesca: **automaticamente** a ogni cambio di configurazione che invalida i pacchetti in attesa (PUT di C4: ambiente → `CAMBIO_AMBIENTE`, conservatore → `CAMBIO_CONSERVATORE`, archivio → `CAMBIO_ARCHIVIO`, tipo tolto da `tipi_attivi` → `TIPO_DISATTIVATO`, classe documentale cambiata → `CAMBIO_CLASSE`, solo per i pacchetti del tipo la cui classe è cambiata: l'indice immutabile porta la classe vecchia) nella stessa transazione del PUT; **a mano** solo ADMIN (`MANUALE`); **dalla riconciliazione** (C8) un FIR `DA_VERSARE` superato da un pacchetto più recente dello stesso formulario e ambiente (`SORGENTE_SUPERATA`, B5 di C6); **estensione di D5 (integrazione, decisa dal coordinatore)**: anche un `RIFIUTATO` o `ERRORE_VERSAMENTO` (non ancora sostituito dalla sua versione successiva) superato da un pacchetto più recente di un altro xFIR dello stesso formulario (`SORGENTE_SUPERATA`) o di un tipo non più attivo nell'ambiente corrente (`TIPO_DISATTIVATO`), con evento: il trigger ammette `RIFIUTATO → ANNULLATO` e `ERRORE_VERSAMENTO → ANNULLATO` con `SORGENTE_ALTERATA`, `SORGENTE_SUPERATA` o `TIPO_DISATTIVATO` (per `ERRORE_VERSAMENTO` e per i due motivi della riconciliazione con la **nuova migration** `20261209100000_conservazione_errore_superato`, che sostituisce solo la funzione del trigger: la `20261208100000` va in produzione col deploy dell'integrazione e non si modifica più); la sonda e gli avvisi (C9) non contano gli `ANNULLATO`. **Eccezione (B-b):** un `ERRORE_VERSAMENTO` con ultimo errore `SORGENTE_ALTERATA` (manomissione) NON si chiude in automatico, nemmeno se superato o di un tipo disattivato: lo chiude solo un ADMIN con il motivo `SORGENTE_ALTERATA` (il trigger lo impone). **Riattivare un tipo (R2):** togliere un tipo da `tipi_attivi` e rimetterlo manda indietro, senza passare da «Riprova», i pacchetti `RIFIUTATO` o `ERRORE_VERSAMENTO` di quel tipo: la riconciliazione li annulla (`TIPO_DISATTIVATO`) e, riattivato il tipo, la preparazione (C5) crea la versione successiva da dati correnti, che si versa di nuovo. È accettato perché è una scelta esplicita dell'ADMIN (cambiare i tipi attivi), la nuova versione nasce dalle sorgenti di oggi e con la configurazione di oggi come con «Riprova», lo storico resta (il predecessore `ANNULLATO`, con il suo errore e gli eventi) e il costo è un solo versamento in più per pacchetto. Un `INCERTO` riportato a `DA_VERSARE` dalla riconciliazione con la configurazione cambiata nel frattempo passa subito ad `ANNULLATO` col motivo di C4 (M1). Ogni annullamento scrive l'evento `ANNULLATO` (`codice` = motivo, `utente_id` se manuale). **Escluso dagli avvisi** (C9) e dalla sonda: non è un guasto.
- **Funzione pura `transizioneAmmessa(da, a)`** con la stessa tabella del trigger. Il test del dominio e quello Postgres usano lo stesso elenco di coppie, scritto una volta nel dominio e copiato nel test Postgres (il trigger SQL non può importare TypeScript).
- **Rapporto non corrispondente**: se le impronte del rapporto non coincidono con quelle dell'indice (documento mancante, sha diverso, documento in più), il pacchetto va comunque in `CONSERVATO` con `rapporto_corrisponde = false`, evento `RAPPORTO_NON_CORRISPONDENTE` e avviso agli ADMIN. Non si riversa da soli: il conservatore ha preso in carico qualcosa, e decide il responsabile della conservazione.
- **Backoff**: 1, 5, 15, 60, 240 minuti; al massimo 5 tentativi; `ritentaDopoMs` del conservatore vince se più lungo.
- **Chiave naturale, ambiente e versione**: l'unità d'identità è (chiave naturale, ambiente); le versioni e la catena `sostituisce_id` valgono dentro un ambiente. `chiaveNaturale(tipo, sorgente)` pura; la versione è `max + 1` dentro la transazione, protetta dall'UNIQUE.
- **Scadenza del versamento** (`scadenzaVersamento(tipo, dati)`), parametri in una tabella costante marcata «da verificare con il legale»:
  - registro: 12 mesi dalla prima registrazione dell'anno di riferimento (ricerca §2.1, fonte secondaria);
  - FIR: nessuna scadenza di legge nota, si versa alla chiusura;
  - fattura: 3 mesi dal termine della dichiarazione dei redditi dell'anno (DM 17/06/2014, non riletto). Il termine della dichiarazione è un parametro.
- **Termine di conservazione** nei metadati: registro e FIR 3 anni, fattura 10 anni, nella stessa tabella costante.

### 4.5 Pacchetto: indice, metadati, impronte

```mermaid
flowchart LR
  subgraph Sorgenti immutabili
    R[esportazioni_registro_rentri<br/>XML firmato]
    X[fir_xfir_rentri<br/>xFIR]
    F[documenti_fattura.xml<br/>+ notifiche_sdi.file]
  end
  R --> S[Selettori per tipo<br/>C5]
  X --> S
  F --> S
  S --> D[Documenti + metadati<br/>sha256 per file]
  D --> I[Indice del PdV<br/>XML canonico, C2]
  I --> H[indice_sha256]
  H --> P[(pacchetti_conservazione<br/>DA_VERSARE)]
  D --> PD[(documenti_pacchetto_conservazione)]
```

- **Contenuto per tipo**
  - `REGISTRO`: una esportazione XML firmata di `esportazioni_registro_rentri` in stato `VALIDATA` o `VALIDATA_CON_AVVISI` (D2), decompressa (il documento è l'XML, non il gzip). Metadati: unità locale (codice RENTRI), anno, progressivo da/a, numero registrazioni, data di creazione, `digest_value`, id dell'esportazione precedente (catena), id della transazione di validazione, sha del certificato firmatario.
  - Selezione del registro per PERIODO delle registrazioni (decisione di Graziano, B2), non per `data_creazione`: entra l'esportazione la cui ultima registrazione cade dal giorno di `data_inizio` (Europe/Rome) in poi. Un'esportazione che attraversa la data di inizio entra. Con `data_inizio` = 1 gennaio, quella di dicembre dell'anno prima, creata e validata a gennaio, resta fuori. Senza registrazioni nell'intervallo vale la data di creazione.
  - `FIR`: l'ultima versione `AUTOMATICO` di `fir_xfir_rentri` di un formulario in stato finale presso l'ente (l'elenco degli stati finali sta nel selettore, testato). Metadati: numero FIR, data di emissione, P.IVA/CF di produttore, trasportatore e destinatario (aziende, non persone), stato presso l'ente, ruolo dell'azienda nel formulario.
  - `FATTURA`: `documenti_fattura.xml` di un documento `DEFINITIVO` emesso, più i file delle `notifiche_sdi` della trasmissione con esito fiscale definitivo (`EMESSA` o `RIFIUTATA_DAL_COMMITTENTE`, dal dominio SDI). Un documento segnato emesso a mano, senza trasmissione: solo l'XML, con metadato `canale = ESTERNO`. Metadati: numero, data, tipo documento (TD), P.IVA del cedente e del cessionario, nome file SDI, id SDI, esito.
  - Fatture verso la PA (`FPA12`): l'esito è definitivo solo con `ACCETTATA`, `RIFIUTATA`, `DECORSI_TERMINI` o `NON_RECAPITABILE` (`CONSEGNATA` non basta: l'esito del committente arriva entro 15 giorni). Canale `ESTERNO` solo se senza trasmissione e con `emesso_il` più vecchio di 24 h (l'invio SDI scrive emissione e trasmissione in due transazioni). Il FIR usa l'ultimo xFIR in stato finale di qualunque origine (AUTOMATICO o MANUALE).
- **Metadati comuni** (set minimo provvisorio, da confrontare con l'Allegato 5 AgID prima dell'accensione): identificativo univoco (id del pacchetto più ordine), data del documento, tipo documentale, titolare (P.IVA e CF dell'azienda), impronta SHA-256, formato (MIME), versione, tempo di conservazione, classe documentale, responsabile della conservazione (nome e ruolo, se impostati).
- **Indice**: XML proprio, ispirato a UNI SInCRO ma **senza dichiararne la conformità**. Elementi: pacchetto (id, tipo, versione, chiave naturale, titolare, periodo, creazione), per ogni documento (nome, MIME, dimensione, sha256, metadati in ordine alfabetico). Serializzazione **deterministica**: stesso input, stessi byte, stesso `indice_sha256`. L'adattatore reale traduce l'indice nel formato del conservatore; il nostro resta la nostra prova.
- Nessun dato personale oltre a quelli già nei documenti e al nome del responsabile. Mai credenziali o token nell'indice.

### 4.6 Configurazione, credenziali e sicurezza

- Chiave nuova **`CONSERVAZIONE_CREDENTIAL_ENC_KEY`**, separata da RENTRI e SDI. In `NON_PASSATE` di `infrastruttura-prod.guard.spec.ts` con motivo «nessun conservatore reale in produzione: da passare con `:?` all'accensione». Il backend rifiuta di salvare o usare credenziali se la chiave manca (fail-closed, messaggio chiaro).
- Le credenziali si decifrano solo nel job o nella verifica. Mai in log, audit o risposte (`credenzialiImpostate: true/false`). Si cambiano solo con PUT, che scrive nell'audit «credenziali del conservatore sostituite» senza valore, e azzera `verificata_il` e `versamento_attivo`.
- Ruoli: configurazione, «Prepara ora» e «Riprova» solo ADMIN (`RUOLI_AMMINISTRATORI`); lettura dei pacchetti a `RUOLI_LETTURA`. Vale la sessione unica per utente già esistente.
- Modulo `conservazione` (`@RichiedeModulo('conservazione')`) su tutte le rotte; in produzione i moduli restano in modalità `registra`. L'interruttore vero sono `versamento_attivo` e l'env.
- **Onboarding** (checklist, senza blocchi oltre la verifica): contratto con il conservatore firmato dal cliente; atto di nomina/delega del responsabile firmato; classi documentali configurate presso il conservatore; DPA di WasteFlow accettato. «Versamento attivo» si accende solo con verifica riuscita **e** checklist completa (409 `ONBOARDING_INCOMPLETO`).
- Dati verso l'esterno: i documenti vanno al conservatore del cliente su sua scelta e con le sue credenziali. È la finalità dichiarata del modulo. Il fake gira in locale e in CI.

### 4.7 Flusso di versamento

```mermaid
sequenceDiagram
  participant JP as Job preparazione (ogni ora)
  participant DB as Postgres (RLS)
  participant JV as Job versamento (ogni minuto)
  participant C as Conservatore
  participant JR as Job riconciliazione (ogni 15 min)
  JP->>DB: sorgenti nuove dei tipi attivi, dalla data_inizio
  JP->>DB: INSERT pacchetto DA_VERSARE + documenti + evento CREATO (ON CONFLICT: niente)
  JV->>DB: prenota DA_VERSARE scaduti (SKIP LOCKED) -> IN_VERSAMENTO
  JV->>DB: rilegge le sorgenti, ricontrolla gli sha256
  JV->>C: versa(indice, documenti, chiave = id pacchetto)
  C-->>JV: ACCETTATO / RIFIUTATO / TRANSITORIO / INCERTO
  JV->>DB: VERSATO / RIFIUTATO / DA_VERSARE+backoff / INCERTO + evento
  JR->>C: stato(id_versamento) per i VERSATO; cerca() per gli INCERTO
  C-->>JR: PRESO_IN_CARICO + rapporto / IN_ELABORAZIONE / RIFIUTATO
  JR->>DB: CONSERVATO + rapporto + verifica impronte + evento
```

- **Pre-condizioni** di preparazione e versamento: modulo `conservazione`, configurazione verificata, `versamento_attivo`, tipo documento in `tipi_attivi`, classe documentale mappata per quel tipo (altrimenti evento `ERRORE` codice `CLASSE_NON_CONFIGURATA` al primo versamento, senza chiamare il conservatore).
- **Ambiente**: la preparazione scrive `ambiente` dalla configurazione e cerca i pacchetti esistenti **per (chiave, ambiente)**; la catena delle versioni (`sostituisce_id`) non attraversa gli ambienti (trigger). Un cambio di ambiente annulla (C4, `CAMBIO_AMBIENTE`) solo i `DA_VERSARE` dell'ambiente di partenza; i pacchetti già versati o in corso nell'ambiente vecchio restano dove sono e non bloccano il nuovo.
- **Idempotenza**: lato nostro l'unico parziale, l'`ON CONFLICT DO NOTHING` e la prenotazione `SKIP LOCKED`; lato conservatore la chiave di idempotenza (domanda ai provider) o `cerca()` per impronta dell'indice prima di ogni nuovo tentativo dopo un `INCERTO`.
- **Interruttore d'emergenza** `CONSERVAZIONE_VERSAMENTI_ATTIVI`: solo il letterale `true` accende. Spento = il job non prenota né versa; preparazione, riconciliazione (`stato`, `cerca`) e avvisi proseguono. «Prepara ora» funziona; nessun 409 sul versamento perché non c'è un'azione utente di versamento.
- **Job** sul modello di `sdi-invio.job.ts`: client di sistema solo per elencare le aziende con configurazione e modulo, una query per il modulo, lavoro azienda per azienda nel suo contesto, flag anti-sovrapposizione, errori via `segnalaErroreJob`, nei log solo id e conteggi.
- **Prepara ora** (`POST /conservazione/pacchetti/prepara`, ADMIN): stessa preparazione del job, solo per l'azienda corrente, con risposta `{ creati, saltati[motivo] }`.
- **Riprova** (`POST /conservazione/pacchetti/:id/riprova`, ADMIN): solo da `RIFIUTATO` o `ERRORE_VERSAMENTO`; crea la versione successiva della stessa chiave, ricostruita dalle sorgenti (non copiata), con `sostituisce_id` ed evento `RIPROVATO` su entrambi.

### 4.8 API (nuove, additive)

| Rotta | Ruolo | Pezzo | Note |
|---|---|---|---|
| `GET /conservazione/configurazione` | ADMIN | C4 | Senza credenziali (`credenzialiImpostate`). 404 se assente. |
| `PUT /conservazione/configurazione` | ADMIN | C4 | Conservatore, ambiente, credenziali (write-only, obbligatorie alla creazione), id archivio, classi, tipi attivi, responsabile, onboarding, data inizio; `versione`. |
| `POST /conservazione/configurazione/verifica` | ADMIN | C4 | `verifica()` del conservatore, salva l'esito. |
| `PATCH /conservazione/configurazione/versamento-attivo` | ADMIN | C4 | `{ attivo, versione }`; acceso solo con verifica e onboarding completo. |
| `POST /conservazione/pacchetti/prepara` | ADMIN | C6 | §4.7. |
| `GET /conservazione/pacchetti?tipo=&stato=&da=&a=&pagina=` | lettura | C7 | Righe senza byte: tipo, chiave, versione, periodo, stato, tentativi, ultimo errore, date, `rapportoCorrisponde`. |
| `GET /conservazione/pacchetti/:id` | lettura | C7 | Documenti (nome, MIME, dimensione, sha256, metadati) ed eventi. |
| `GET /conservazione/pacchetti/:id/indice` | lettura | C7 | Download dell'indice XML. |
| `GET /conservazione/pacchetti/:id/rapporto` | lettura | C7 | Download del rapporto, 404 se assente. |
| `POST /conservazione/pacchetti/:id/riprova` | ADMIN | C7 | §4.7. |
| `POST /conservazione/pacchetti/:id/annulla` | ADMIN | C7, B1 in C8 | `{ motivo: 'MANUALE' \| 'SORGENTE_ALTERATA', nota? }`; `MANUALE` solo da `DA_VERSARE`, `SORGENTE_ALTERATA` solo da `RIFIUTATO` o `ERRORE_VERSAMENTO` e solo se le impronte confermano la sorgente alterata (§4.4), evento `ANNULLATO` con utente. 400 per ogni altro motivo, 409 `MOTIVO_NON_AMMESSO` (stato giusto, motivo sbagliato) o `NON_ANNULLABILE` (ogni altro stato o altro errore). |
| `GET /conservazione/riepilogo` | lettura | C7 | Conteggi per stato e tipo, prossima scadenza del registro. |

### 4.9 Avvisi e sonda

- Job `conservazione-avvisi.job.ts` (ogni ora): scansiona i pacchetti e manda **una** notifica in-app agli ADMIN per pacchetto (deduplicata con l'evento `NOTIFICATO`) per `ERRORE_VERSAMENTO`, `RIFIUTATO`, `INCERTO` oltre un'ora, `CONSERVATO` con rapporto non corrispondente, `VERSATO` senza rapporto oltre 48 ore. Tipo di notifica nuovo `CONSERVAZIONE_VERSAMENTO_FALLITO`.
- Stesso job: registro con esportazioni dell'anno non ancora `CONSERVATO` a 30 giorni dalla `scadenza_versamento` → `CONSERVAZIONE_IN_SCADENZA` (una per registro e anno, deduplicata).
- Sonda di salute `conservazione-pacchetti` in `system-health`: conteggi `INCERTO`, `ERRORE_VERSAMENTO`, `RIFIUTATO` e `IN_VERSAMENTO` fermi oltre 15 minuti.

### 4.10 Frontend

- **Impostazioni → «Conservazione a norma»** (`features/conservazione/configurazione-conservazione.component.ts`): conservatore e ambiente; credenziali con «impostate ✓ / sostituisci»; id archivio; classi documentali per tipo; tipi attivi; responsabile; data di inizio; checklist di onboarding; «Verifica connessione» ed esito; interruttore «Versamento attivo» disabilitato finché verifica e checklist non sono complete. Testo fisso: «WasteFlow prepara e invia i pacchetti al tuo conservatore. La conservazione a norma la fa il conservatore con cui hai il contratto.»
- **Pagina «Pacchetti di conservazione»** (`features/conservazione/pacchetti-conservazione.component.ts`): riepilogo in testa (conteggi, prossima scadenza del registro), tabella con filtri tipo/stato/periodo e badge di stato, dettaglio con documenti e impronte, cronologia degli eventi, download dell'indice e del rapporto, «Riprova» (ADMIN), «Prepara ora» (ADMIN). Polling della pagina con `polling-transitorio.ts` finché ci sono pacchetti `DA_VERSARE`, `IN_VERSAMENTO`, `INCERTO` o `VERSATO`.
- Voce di menu con `feature: 'conservazione'`; chiave aggiunta all'elenco moduli dell'amministrazione aziende.
- Stile della direzione B «Libro mastro». Testo in italiano, termini tecnici in inglese.

---

## 5. Pezzi

Ogni pezzo è una PR verso `master` con CI verde, dimensionata per **un implementer sonnet**. Gli insiemi di file sono **disgiunti dentro la stessa onda**; un file passa a un altro pezzo solo nell'onda successiva, dopo il merge. Un file necessario fuori elenco va chiesto al coordinatore.

```mermaid
flowchart LR
  C0[C0 contratti] --> C1[C1 modello dati]
  C0 --> C2[C2 dominio pacchetto]
  C0 --> C3[C3 fake + registro]
  C1 --> C4[C4 configurazione]
  C3 --> C4
  C1 --> C5[C5 preparazione]
  C2 --> C5
  C4 --> C6[C6 versamento + job]
  C5 --> C6
  C4 --> C7[C7 lettura + riprova API]
  C5 --> C7
  C6 --> C8[C8 riconciliazione + rapporto]
  C6 --> C9[C9 avvisi + sonda]
  C7 --> C10[C10 frontend]
  C4 --> C10
  C8 --> C11[C11 e2e + runbook]
  C9 --> C11
  C10 --> C11
```

| Onda | Pezzi in parallelo | Migration | Review finale opus |
|---|---|---|---|
| 0 | C0 | no | no |
| 1 | C1, C2, C3 | C1 sì | C1 sì |
| 2 | C4, C5 | no | C4 sì, C5 sì |
| 3 | C6, C7 | no | C6 sì |
| 4 | C8, C9, C10 | C9 sì | C8 sì, C9 sì |
| 5 | C11 | no | no |

Con la RAM della workstation (16 GB): al massimo 3 pezzi con Postgres insieme. C2, C3 e C10 non usano Postgres.

**Regole comuni** (come la pila 6)
- TDD: il test che fallisce viene prima del codice.
- Mai il nome del gestionale precedente nelle righe nuove.
- tsc con `--incremental false`; eslint e prettier puliti, anche sugli spec nuovi; `npm run test:cov` completo prima della PR.
- Spec Postgres con il ruolo `wasteflow_app`; migration additive con `NOT VALID` + `VALIDATE` dove serve; nessun dato reale.
- Nel FE, Karma sui file toccati.
- Commit senza attribuzioni AI.
- Nessun pezzo accende nulla: `CONSERVAZIONE_VERSAMENTI_ATTIVI` mai nel compose, nessuna azienda configurata in produzione.

### C0 — Contratti (onda 0, S)
- **File (nuovi):** `apps/backend/src/domain/conservazione/codici.ts`, `apps/backend/src/domain/conservazione/codici.spec.ts`, `apps/backend/src/application/conservazione/conservatore.port.ts`.
- **Migration:** no.
- **Test (TDD):** gli elenchi costanti non hanno duplicati; `STATI_TERMINALI ⊂ STATI_PACCHETTO`; il file della porta compila senza import da `@nestjs` o `@prisma` (test che legge il sorgente).
- **Fatto quando:** contenuto identico a §4.1 e §4.2 (salvo formattazione prettier), CI verde. È la base comune dell'onda 1.
- **Review finale opus:** no.

### C1 — Modello dati (onda 1, M)
- **File:** `apps/backend/prisma/migrations/20261208100000_conservazione_pacchetti/migration.sql` (nuovo), `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/sql/ruoli-db.sql`, `apps/backend/src/infrastructure/persistence/rls-catalogo.postgres.spec.ts`, `apps/backend/src/infrastructure/persistence/prisma-rls.extension.ts`, `apps/backend/src/application/conservazione/conservazione.schema.postgres.spec.ts` (nuovo).
- **Migration:** **sì** (4 tabelle, 2 enum, CHECK, unici parziali, trigger di transizione e di sola aggiunta, RLS, GRANT).
- **Test (TDD, Postgres):**
  - T0 linea di base: master verde, catalogo 116, `prisma migrate diff` vuoto;
  - RLS senza tenant e con un altro tenant → 0 righe su tutte e quattro;
  - secondo pacchetto vivo per la stessa chiave → 23505; un `RIFIUTATO` più uno nuovo con versione + 1 → ammesso; un `CONSERVATO` più uno nuovo → 23505;
  - ogni coppia di §4.4 ammessa, almeno cinque coppie vietate respinte (`CONSERVATO → DA_VERSARE`, `DA_VERSARE → VERSATO`, `RIFIUTATO → DA_VERSARE`, `VERSATO → IN_VERSAMENTO`, `ERRORE_VERSAMENTO → VERSATO`);
  - modifica di `indice`, `indice_sha256`, `chiave_naturale`, `versione` → respinta; seconda scrittura di `rapporto` → respinta; DELETE di un pacchetto → negato;
  - UPDATE/DELETE su documenti ed eventi → negato anche col proprietario;
  - CHECK: `VERSATO` senza `id_versamento`, `CONSERVATO` senza rapporto, `versamento_attivo` senza `verificata_il`, `tipi_attivi` con un valore estraneo → respinti;
  - catalogo 120, con il commento dei conteggi aggiornato come le righe precedenti;
  - `migrate diff` vuoto dopo la migration.
- **Fatto quando:** CI verde, catalogo 120, nessuna tabella esistente modificata (elenco scritto nel test).
- **Review finale opus:** **sì** (migration, RLS, trigger, dati legali).

### C2 — Dominio del pacchetto (onda 1, M, senza Postgres)
- **File (nuovi):** in `apps/backend/src/domain/conservazione/`: `stati.ts` (+ spec), `indice-pacchetto.ts` (+ spec), `metadati.ts` (+ spec), `impronte.ts` (+ spec), `scadenze.ts` (+ spec), `rapporto.ts` (+ spec), `backoff.ts` (+ spec), `chiave-naturale.ts` (+ spec).
- **Migration:** no.
- **Test (TDD):**
  - `transizioneAmmessa`: tabella completa di §4.4 (ogni coppia esplicita, ammesse e vietate);
  - indice: serializzazione deterministica (stesso input in ordine diverso di documenti e chiavi dei metadati → stessi byte e stesso sha), escape XML, nessun campo vuoto emesso, sha256 dell'indice uguale a `createHash` sui byte;
  - metadati: set comune e per tipo (§4.5) con chiavi fisse; un metadato obbligatorio mancante → errore tipizzato `METADATO_MANCANTE` con il nome;
  - impronte: sha256 di un buffer; confronto rapporto/indice: uguali → corrisponde; documento mancante, in più o con sha diverso → non corrisponde con l'elenco delle differenze;
  - scadenze: registro con prima registrazione il 13/02/2025 → 12/02/2026; fattura con termine della dichiarazione parametrico; FIR → nessuna scadenza; tabella dei termini (3, 3, 10 anni) marcata «da verificare»;
  - backoff 1-5-15-60-240 minuti, massimo 5, `ritentaDopoMs` più lungo vince;
  - chiave naturale per i tre tipi; formati diversi non collidono.
- **Fatto quando:** CI verde, nessuna dipendenza da Nest o Prisma (test sul sorgente come C0), copertura del dominio ≥ 95 %.
- **Review finale opus:** no (dominio puro; i punti legali sono parametri marcati).

### C3 — Adattatore fake e registro dei conservatori (onda 1, S-M, senza Postgres)
- **File (nuovi):** `apps/backend/src/infrastructure/conservazione/fake/conservatore-fake.ts` (+ spec), `apps/backend/src/application/conservazione/registro-conservatori.ts` (+ spec).
- **Migration:** no.
- **Test (TDD):** ogni esito di §4.1 guidato dall'ultimo carattere di `idArchivio`; la stessa `chiaveIdempotenza` due volte → un solo versamento (stesso `idVersamento`); `cerca()` dopo un INCERTO `3` → trovato, `4` → null; `stato()`: `IN_ELABORAZIONE` alla prima, `PRESO_IN_CARICO` alla seconda con impronte uguali a quelle versate (diverse con `5`); `verifica()` ok con credenziali non vuote; registro: `fake` rifiutato con `NODE_ENV=production`, `aruba` → `SCONOSCIUTO` finché non c'è l'adattatore, codice duplicato → errore.
- **Fatto quando:** CI verde; il fake non fa I/O e non usa timer reali (orologio iniettabile).
- **Review finale opus:** no.

### Vincoli trasversali dalle review di C1 e C2 (07-08/12)

Valgono per i pezzi indicati e vanno ripetuti nei loro brief.

- **C4:** alla PUT che cambia ambiente, conservatore, archivio, tipi attivi o la classe documentale di un tipo (solo i pacchetti di quel tipo, motivo `CAMBIO_CLASSE`), porta ad `ANNULLATO` con il motivo corrispondente i pacchetti `WHERE stato = 'DA_VERSARE'` dell'azienda **e dell'ambiente di partenza** (`ambiente = attuale`, nella stessa transazione, con evento).
- **C5:** scrive `ambiente` dalla configurazione e verifica l'esistenza **per (chiave, ambiente)**: i pacchetti dell'altro ambiente non contano (TEST non blocca PRODUZIONE e viceversa). Crea sempre la versione 1 (della chiave in quell'ambiente). Una versione > 1 nasce in C5 **solo** per sostituire un predecessore `ANNULLATO` (versione + 1, `sostituisce_id`); dopo un `RIFIUTATO` la nuova versione nasce solo da «Riprova» (C7). Il DB non distingue i due casi: lo garantiscono il codice e un test. Prende un lock sulla configurazione dell'azienda (`FOR SHARE`) mentre prepara.
- **C6:** legge `ambiente` dal pacchetto, non dalla configurazione corrente, per scegliere le credenziali e l'endpoint (e confronta con la configurazione: se l'ambiente è cambiato non versa, già coperto dal controllo di invarianza); prenota una riga alla volta (un pacchetto incompleto, per il vincolo su `numero_documenti`, non deve far fallire la prenotazione di tutta l'azienda); prima di versare verifica che la configurazione sia invariata rispetto alla preparazione, altrimenti non versa; porta il pacchetto in `IN_VERSAMENTO` prima di registrare un errore. Backoff: esaurito al 6° fallimento transitorio (5 ritentativi con attese 1-5-15-60-240 minuti), quindi il test «TRANSITORIO ×5» va letto come ×6.
- **C7:** rotta `annulla` (tabella §4.8).
- **Invariante (review P1):** i pacchetti `DA_VERSARE` esistono solo nell'ambiente corrente della configurazione: C5 prepara solo in quello, C4 annulla quelli del vecchio ambiente al cambio, C6 non versa se l'ambiente del pacchetto differisce da quello corrente. Va provato da un test di C11 (cambio TEST→PRODUZIONE con pacchetti in tutti gli stati).
- **C9:** gli `ANNULLATO` sono esclusi da avvisi, conteggi d'allarme e sonda.

### C4 — Configurazione per azienda e modulo (onda 2, M)
- **File:** nuovi `apps/backend/src/application/conservazione/configurazione-conservazione.service.ts` (+ spec Postgres), `apps/backend/src/api/conservazione/configurazione-conservazione.controller.ts` (+ spec), `apps/backend/src/api/conservazione/dto/configurazione-conservazione.dto.ts`, `apps/backend/src/api/conservazione/conservazione.module.ts`, `apps/backend/src/api/conservazione/conservazione-configurazione.module.ts`; **tre scheletri vuoti** (solo `@Module({ imports: [ConservazioneConfigurazioneModule] })`, importati da `conservazione.module.ts`): `apps/backend/src/api/conservazione/conservazione-versamento.module.ts` (poi di C6 nell'onda 3 e di C8 nell'onda 4), `apps/backend/src/api/conservazione/conservazione-lettura.module.ts` (poi di C7), `apps/backend/src/api/conservazione/conservazione-avvisi.module.ts` (poi di C9). Gli scheletri servono a tenere disgiunti i file delle onde 3 e 4. Modificati: `apps/backend/src/app.module.ts`, `apps/backend/src/application/admin/feature-catalog.ts` (+ spec se esiste), `apps/backend/src/core/config/infrastruttura-prod.guard.spec.ts`.
- **Migration:** no (le chiavi dei moduli stanno in JSON sul tenant).
- **Test (TDD):**
  - le credenziali non compaiono mai nella risposta, nei log (spy sul logger) né nell'audit; PUT senza credenziali alla creazione → 400; sostituzione → audit «sostituite» senza valore, `verificata_il` e `versamento_attivo` azzerati;
  - chiave `CONSERVAZIONE_CREDENTIAL_ENC_KEY` assente → 409/500 con messaggio chiaro, nessuna scrittura;
  - `versamento-attivo` senza verifica → 409 `NON_VERIFICATA`; con verifica e onboarding incompleto → 409 `ONBOARDING_INCOMPLETO`; VIEWER → 403; `versione` superata → 409;
  - verifica con il fake: esito salvato; conservatore `aruba` → 409 `CONSERVATORE_NON_DISPONIBILE`;
  - modulo `conservazione` nel catalogo con etichetta «Conservazione a norma (tramite conservatore del cliente)», modulo AGGIUNTIVO A PAGAMENTO (decisione di Graziano, 01/11): in nessun piano, nemmeno ENTERPRISE; si accende per azienda con `featureFlags`;
  - `NON_PASSATE` con `CONSERVAZIONE_CREDENTIAL_ENC_KEY` e il motivo di §4.6. Solo questa: `CONSERVAZIONE_VERSAMENTI_ATTIVI` la legge il codice di C6, che aggiunge la sua riga (il test «variabili non più lette» fallirebbe se la mettesse C4).
- **Fatto quando:** CI verde; `app.module.ts` importa `ConservazioneModule`; nessuna azienda configurabile in produzione (nessun conservatore reale disponibile).
- **Review finale opus:** **sì** (credenziali, cifratura, ruoli).

### C5 — Preparazione dei pacchetti (onda 2, M-L)
- **File (nuovi):** in `apps/backend/src/application/conservazione/`: `sorgenti/sorgente-registro.ts`, `sorgenti/sorgente-fir.ts`, `sorgenti/sorgente-fatture.ts`, `sorgenti/sorgente.ts` (interfaccia comune), `prepara-pacchetti.service.ts`, `ricostruisci-documenti.ts` (lettura dei byte dalla sorgente e controllo dello sha, usato poi da C6 e C7), con le spec Postgres di ognuno.
- **Non tocca** nessun modulo Nest: le spec costruiscono i provider con `Test.createTestingModule`. Il wiring è di C6.
- **Migration:** no.
- **Test (TDD, Postgres):**
  - T0: verificare su quale contenuto è calcolato `esportazioni_registro_rentri.sha256_file` (XML o gzip) e scriverlo nel test; l'impronta nel pacchetto è sempre quella dell'XML decompresso;
  - registro: solo esportazioni validate, solo dalla `data_inizio`; una per pacchetto; metadati della catena;
  - FIR: solo formulari in stato finale e versione `AUTOMATICO` più recente; un FIR senza xFIR non produce nulla; lo stesso xFIR riscaricato (stesso sha) → nessun pacchetto nuovo; una versione nuova dell'xFIR (sha diverso) dopo un pacchetto `CONSERVATO` → pacchetto nuovo con chiave propria (`FIR:<fir_id>:<xfir_id>`, §4.3), evento `CREATO` che cita il pacchetto precedente;
  - fatture: `DEFINITIVO` emesso con esito fiscale definitivo → XML più notifiche in ordine di ricezione; segnato emesso a mano → solo XML con `canale = ESTERNO`; `BOZZA`, `ANNULLATO`, esito in corso → niente;
  - idempotenza: due preparazioni in parallelo sulla stessa sorgente → un pacchetto; seconda preparazione → `saltati: GIA_PREPARATO`;
  - tipi non attivi, modulo assente, configurazione non verificata → nessun pacchetto, motivo nel risultato;
  - classe documentale mancante per il tipo → pacchetto creato, il versamento poi fallisce con `CLASSE_NON_CONFIGURATA` (C6);
  - `ricostruisci-documenti`: sorgente alterata (sha diverso, simulato con un UPDATE da superutente su una tabella senza trigger) → errore tipizzato `SORGENTE_ALTERATA`;
  - nessuna query N+1: numero di query costante con 1 e 50 sorgenti.
- **Fatto quando:** CI verde; evento `CREATO` per ogni pacchetto; nessun pacchetto in produzione (nessuna configurazione).
- **Review finale opus:** **sì** (dati legali, selezione delle sorgenti, idempotenza).

### C6 — Versamento e job (onda 3, M-L)
- **File:** nuovi `apps/backend/src/application/conservazione/versamenti-conservazione-attivi.ts` (+ spec), `apps/backend/src/application/conservazione/elabora-versamento.service.ts` (+ spec Postgres), `apps/backend/src/infrastructure/jobs/conservazione-preparazione.job.ts` (+ spec), `apps/backend/src/infrastructure/jobs/conservazione-versamento.job.ts` (+ spec), `apps/backend/src/api/conservazione/prepara-conservazione.controller.ts` (+ spec). Modificati: `apps/backend/src/api/conservazione/conservazione-versamento.module.ts`, `apps/backend/src/core/config/infrastruttura-prod.guard.spec.ts` (riga `CONSERVAZIONE_VERSAMENTI_ATTIVI`).
- **Migration:** no.
- **Test (TDD):**
  - interruttore: assente, `1`, `TRUE`, ` true` → spento; solo `true` → acceso; si legge a ogni giro;
  - spento: nessuna prenotazione né `versa()`; preparazione prosegue;
  - con il fake: ACCETTATO → `VERSATO` con `id_versamento`; TRANSITORIO ×5 → `ERRORE_VERSAMENTO`; TRANSITORIO `2` → `VERSATO` al terzo giro rispettando il backoff (orologio iniettato); RIFIUTATO → `RIFIUTATO` con codice; INCERTO → `INCERTO`; stallo `IN_VERSAMENTO` > 15 min → `INCERTO`;
  - sorgente alterata → `ERRORE_VERSAMENTO` con `SORGENTE_ALTERATA`, nessun `versa()`;
  - classe documentale mancante → `ERRORE_VERSAMENTO` con `CLASSE_NON_CONFIGURATA`, nessun `versa()`;
  - due istanze del job in parallelo → un solo `versa()` per pacchetto (contato);
  - ogni transizione scrive il suo evento; nei log solo id e conteggi (spy);
  - job: solo aziende con modulo e configurazione, una query per il modulo, un errore su un'azienda non ferma le altre, il client applicativo non è iniettato (Proxy che lancia, come `rentri-jobs-sistema.spec.ts`);
  - `POST /conservazione/pacchetti/prepara`: ADMIN → `{ creati, saltati }`; VIEWER → 403.
- **Fatto quando:** CI verde; `CONSERVAZIONE_VERSAMENTI_ATTIVI` in `NON_PASSATE` con motivo «default nel codice: SPENTO, si accende solo dopo l'adattatore reale e la verifica legale».
- **Review finale opus:** **sì** (chiamate esterne, concorrenza, interruttore).

### C7 — Lettura e «Riprova» (onda 3, M)
- **File:** nuovi `apps/backend/src/application/conservazione/lettura-conservazione.service.ts` (+ spec Postgres), `apps/backend/src/application/conservazione/riprova-pacchetto.service.ts` (+ spec Postgres), `apps/backend/src/api/conservazione/pacchetti-conservazione.controller.ts` (+ spec), `apps/backend/src/api/conservazione/dto/pacchetti-conservazione.dto.ts`. Modificato: `apps/backend/src/api/conservazione/conservazione-lettura.module.ts`.
- **Migration:** no.
- **Test (TDD):**
  - lista con filtri e paginazione, senza byte, numero di query costante con 1 e 100 pacchetti; altro tenant → vuoto;
  - dettaglio con documenti ed eventi in ordine; indice e rapporto scaricati con `Content-Type` e nome file corretti, sha dei byte scaricati uguale a quello salvato; rapporto assente → 404;
  - riprova da `RIFIUTATO`/`ERRORE_VERSAMENTO` → versione + 1 ricostruita dalle sorgenti (via `ricostruisci-documenti` di C5), `sostituisce_id`, evento `RIPROVATO` su entrambi; da qualunque altro stato → 409 `NON_RIPROVABILE`; due riprova in parallelo → una sola versione nuova;
  - riepilogo: conteggi per stato e tipo, prossima scadenza del registro;
  - VIEWER legge, non riprova (403); modulo assente → comportamento della modalità `registra`.
- **Fatto quando:** CI verde; contratto delle risposte uguale a §4.8 (DTO esportati per il FE nel commento della PR).
- **Review finale opus:** no.

### C8 — Riconciliazione e rapporto di versamento (onda 4, M)
- **File:** nuovi `apps/backend/src/application/conservazione/riconcilia-versamenti.service.ts` (+ spec Postgres), `apps/backend/src/infrastructure/jobs/conservazione-riconciliazione.job.ts` (+ spec). Modificato: `apps/backend/src/api/conservazione/conservazione-versamento.module.ts`.
- **Migration:** nessuna nuova: B1 modifica **sul posto** quella di C1 `20261208100000_conservazione_pacchetti` (non applicata altrove): CHECK dei motivi (+ `SORGENTE_ALTERATA`, `SORGENTE_SUPERATA`) e trigger di transizione (+ `ERRORE_VERSAMENTO → ANNULLATO` e `RIFIUTATO → ANNULLATO` con i vincoli sui motivi); il commento di rollback è aggiornato.
- **Job per ogni azienda con VERSATO o INCERTO (M4):** la riconciliazione gira anche senza modulo o abbonamento operativo (come `rentri-trasmissioni-sospese.job.ts`): non invia nulla di nuovo, raccoglie il rapporto e risolve gli incerti.
- **Altri file (B1 e riconciliazione):** `domain/conservazione/{codici,stati}.ts` (+ spec), spec Postgres dello schema C1, `riprova-pacchetto.service.ts` + `pacchetti-conservazione.controller.ts` + DTO (annulla da `ERRORE_VERSAMENTO`), `infrastructure/persistence/punti-di-sistema.spec.ts` (una riga per il nuovo job).
- **Test (TDD):**
  - `VERSATO` + `IN_ELABORAZIONE` → resta `VERSATO`; + `PRESO_IN_CARICO` → `CONSERVATO` con byte e sha del rapporto, `preso_in_carico_il`, `rapporto_corrisponde = true`, evento `RAPPORTO_RICEVUTO`;
  - rapporto con impronte diverse (fake `5`) → `CONSERVATO` con `rapporto_corrisponde = false` ed evento `RAPPORTO_NON_CORRISPONDENTE` con l'elenco delle differenze (senza contenuti);
  - `VERSATO` + `RIFIUTATO` remoto → `RIFIUTATO` con codice;
  - `INCERTO` + `cerca()` trovato → `VERSATO` (evento `TROVATO`); non trovato → `DA_VERSARE` (evento `NON_TROVATO`);
  - la riconciliazione gira anche con l'interruttore spento; due istanze in parallelo → un solo aggiornamento (UPDATE condizionato sullo stato);
  - job: stesso schema di C6 (Proxy, una query per il modulo, errori isolati).
  - **Margine (R2-B2 di C6):** `INCERTO` dopo `TIMEOUT_VERSAMENTO` (o stallo) → niente `cerca()` prima di 10 minuti dall'ultimo tentativo (`MARGINE_INCERTO_MS`, il più recente fra prenotazione e passaggio a `INCERTO`).
  - **FIR superato (B5 di C6):** un FIR `DA_VERSARE` con un pacchetto più recente dello stesso formulario e ambiente (stato diverso da `ANNULLATO`) → `ANNULLATO` con motivo `SORGENTE_SUPERATA` ed evento; REGISTRO/FATTURA, FIR già prenotati e pacchetti di altri ambienti non si toccano.
  - **B1:** `annulla` da `RIFIUTATO` o `ERRORE_VERSAMENTO` solo con `SORGENTE_ALTERATA` e solo con sorgente realmente alterata (409 `SORGENTE_INTEGRA` altrimenti); poi la preparazione crea la versione successiva con `sostituisce_id`; schema Postgres: coppia ammessa e vincoli sui motivi.
- **Fatto quando:** CI verde; con il fake il percorso `DA_VERSARE → CONSERVATO` passa in un test Postgres unico (preparazione, versamento, riconciliazione).
- **B1 (da C7, deciso da Graziano): uscita da `ERRORE_VERSAMENTO` dopo `SORGENTE_ALTERATA`** = `ANNULLATO` esteso (vedi §4.4, §4.8). «Riprova» resta 409 (le sorgenti sono immutabili, quindi il caso indica una manomissione); l'ADMIN annulla con motivo `SORGENTE_ALTERATA`, la chiave si libera e la preparazione ricostruisce dai dati correnti.
- **Review finale opus:** **sì** (stato legale finale, verifica delle impronte).

### C9 — Avvisi, notifiche e sonda (onda 4, M)
- **File:** nuovi `apps/backend/prisma/migrations/20261208200000_notifiche_conservazione/migration.sql`, `apps/backend/src/application/conservazione/avvisi-conservazione.service.ts` (+ spec Postgres), `apps/backend/src/infrastructure/jobs/conservazione-avvisi.job.ts` (+ spec). Modificati: `apps/backend/prisma/schema.prisma` (solo l'enum `NotificationType`), `apps/backend/src/api/conservazione/conservazione-avvisi.module.ts`, `apps/backend/src/application/admin/system-health/evidenze-db.service.ts` (+ spec), `apps/backend/src/application/admin/system-health/system-health.service.ts` (+ spec).
- **Migration:** **sì** (`ALTER TYPE notification_type ADD VALUE` per `CONSERVAZIONE_VERSAMENTO_FALLITO` e `CONSERVAZIONE_IN_SCADENZA`, additiva).
- **Test (TDD):**
  - una notifica per pacchetto e per motivo agli ADMIN dell'azienda, deduplicata con l'evento `NOTIFICATO`: secondo giro → nessuna nuova;
  - `INCERTO` da 59 minuti → niente, da 61 → notifica; `VERSATO` senza rapporto da 49 ore → notifica;
  - registro con esportazioni non conservate a 31 giorni dalla scadenza → niente, a 30 → `CONSERVAZIONE_IN_SCADENZA` una volta;
  - azienda senza modulo → niente;
  - sonda: conteggi giusti, nessun dato di contenuto nel testo della sonda;
  - `migrate diff` vuoto.
- **Fatto quando:** CI verde; nessun avviso in produzione (nessuna configurazione).
- **Review finale opus:** **sì** (migration).

### C10 — Frontend (onda 4, M-L, senza Postgres)
- **File:** nuovi in `apps/frontend/src/app/features/conservazione/`: `conservazione.model.ts`, `configurazione-conservazione.service.ts` (+ spec), `configurazione-conservazione.component.ts` (+ spec), `pacchetti-conservazione.service.ts` (+ spec), `pacchetti-conservazione.component.ts` (+ spec), `pacchetto-dettaglio.component.ts` (+ spec). Modificati: `apps/frontend/src/app/app.routes.ts`, `apps/frontend/src/app/shared/components/layout.component.ts`, `apps/frontend/src/app/features/admin/tenants/tenant-admin.service.ts`, `apps/frontend/src/app/features/admin/tenants/tenant-admin.component.ts`.
- **Migration:** no.
- **Test (TDD, Karma):**
  - configurazione: credenziali mai precompilate, «sostituisci» manda il campo solo se compilato; interruttore disabilitato senza verifica o con checklist incompleta; 409 mostrati in italiano;
  - lista: badge per ogni stato, filtri nella query, polling solo con stati in corso e fermo alla distruzione del componente;
  - dettaglio: impronte, cronologia, download con il nome file, «Riprova» solo per ADMIN e solo negli stati ammessi;
  - rotte con `data: { modulo: 'conservazione' }`; voce di menu con `feature: 'conservazione'`.
- **Fatto quando:** Karma verde sui file toccati, build di produzione verde, nessuna dicitura che chiami «conservazione a norma» l'archivio di WasteFlow.
- **B6 (da C7): la nota di annullamento non deve contenere dati personali** (regola di UI: testo d'aiuto accanto al campo; la nota resta negli eventi del tenant, max 400 caratteri). La UI mostra «bloccato: sorgente alterata», senza «Riprova», per `SORGENTE_ALTERATA`.
- **Review finale opus:** no.

### C11 — e2e e runbook (onda 5, S-M)
- **File:** nuovi `e2e/tests/conservazione/percorsi-conservazione.spec.ts` (stesso schema di `e2e/tests/sdi/`), `docs/operazioni/conservazione-pilota.md` (stesso schema di `docs/operazioni/sdi-pilota.md`); l'accensione dell'interruttore e del modulo nel solo ambiente e2e nei file indicati dal coordinatore (come per l'SDI).
- **Migration:** no.
- **Test:** e2e col fake: configurazione (archivio che finisce con `0`), verifica, checklist, versamento attivo; interruttore acceso solo nell'ambiente e2e; FIR concluso con xFIR → «Prepara ora» → badge «Conservato» → download del rapporto; archivio che finisce con `1` → «Rifiutato» → «Riprova» → nuova versione. Skill `uat-e2e-entity-testing` per i casi di bordo.
- **Runbook** (parte del pezzo): onboarding di un'azienda, generazione e rotazione di `CONSERVAZIONE_CREDENTIAL_ENC_KEY`, interruttore d'emergenza, cosa fare con `INCERTO`, `RIFIUTATO` e rapporto non corrispondente, cosa manca prima dell'accensione (§6).
  - **Cambio di ambiente o di conservatore con pacchetti già partiti:** `INCERTO` e `VERSATO` dell'ambiente lasciato non si riconciliano più (la riconciliazione non usa credenziali di un altro ambiente: contati in `saltati`, nessun avviso per l'ambiente non corrente). Prima di cambiare ambiente, chiudere `INCERTO` e `VERSATO` (attendere il rapporto); un `INCERTO` che torna `DA_VERSARE` con la configurazione cambiata passa ad `ANNULLATO` (`CAMBIO_*`, M1 di integrazione).
- **Fatto quando:** e2e verde in CI; runbook letto dal coordinatore.
- **Review finale opus:** no.

**Dimensione stimata:** C0 S, C1 M, C2 M, C3 S-M, C4 M, C5 M-L, C6 M-L, C7 M, C8 M, C9 M, C10 M-L, C11 S-M.

---

## 6. Fuori da questo piano (prima dell'accensione)

1. **Adattatore reale Aruba DocFly Premium** (canale web service): dopo il contratto di prova, con test di contratto su un fake HTTP `tools/conservazione-fake` che imita il sottoinsieme dell'API (stesso schema di `tools/rentri-fake` e del pezzo 4.5e), più un workflow manuale verso l'ambiente di test di Aruba. Le risposte alle domande ai provider (ricerca §6) servono prima: chiave di idempotenza, formato dell'indice, metadati per le classi RENTRI, rapporto di versamento (formato e firma), limiti di dimensione.
2. **Accensione**: `CONSERVAZIONE_CREDENTIAL_ENC_KEY` e `CONSERVAZIONE_VERSAMENTI_ATTIVI=true` sul VPS, `versamento_attivo` per le aziende pilota. Solo su decisione di Graziano.
3. **Verifica legale**: ruoli (§3), atto di nomina/delega, termini di conservazione (3 anni registro/FIR da fonte secondaria; 10 anni fatture), scadenza del versamento delle fatture, set minimo di metadati (Allegato 5 AgID), coerenza del DPA §7.2 e del contratto con il cliente.
4. **Esibizione, restituzione (PdD) e procedura di uscita** dal conservatore.
5. **Storage a oggetti** per xFIR, rapporti e indici se il volume cresce (ADR 2026-12-04).
6. **Email riepilogativa giornaliera per azienda** agli ADMIN (prima dell'accensione): gli avvisi di C9 sono solo in-app e restano fuori dall'escalation email (filtro per tipo, per evitare k² email); un obbligo con termine (registro: 12 mesi) non può dipendere da chi apre l'app. Una email al giorno per azienda, solo se ci sono avvisi di errore, rifiuto o scadenza nuovi o ancora aperti, con soli conteggi e un link a `/conservazione/pacchetti`; niente email per incerto o esclusioni.
7. **«Riscarica xFIR da RENTRI»** (pezzo successivo): dopo l'annullamento B1 di un FIR con xFIR alterato la preparazione salta la sorgente (`SHA_NON_CORRISPONDE`, C9 avvisa); l'azione riscarica l'xFIR con il caso d'uso di archiviazione esistente e inserisce una riga NUOVA (le sorgenti sono immutabili): chiave nuova, il vecchio xFIR esce dai candidati.
   **Fatto (pila 7, G2).** Colonna `fir_xfir_rentri.riscarico` e unico `(fir, tenant, sha256, riscarico)`; `POST /conservazione/pacchetti/:id/riscarica-xfir` (solo ADMIN, richiede anche il modulo `rentri`) su un pacchetto FIR `ANNULLATO` (motivo `SORGENTE_ALTERATA`) o `ERRORE_VERSAMENTO` (codice `SORGENTE_ALTERATA`), dopo il controllo delle impronte. **L'origine della riga nuova resta `MANUALE`: il marcatore del riscarico è `riscarico > 0`** (nessuna origine dedicata, per non cambiare il CHECK `origine_valida` e il tipo `OrigineXfir`). Ogni riscarico scrive un evento `XFIR_RISCARICATO` sul pacchetto (con l'utente, senza cambio di stato; con codice `XFIR_INTEGRO` se l'archivio era già integro e non nasce nulla). Il tipo evento è aggiunto al CHECK nella stessa migration `20261210100000`.
8. Perimetro successivo: contratti, MUD, pesate, fatture passive.

9. **Prima di accendere l'email riepilogativa (review G1 della pila 7):** (M1) gli ADMIN disabilitati la ricevono ancora, perché `users` non ha uno stato attivo (la disabilitazione vive solo in Keycloak): serve lo stato locale o la lettura da Keycloak; (M2) definire i destinatari oltre agli ADMIN dell'azienda (proprietario self-service, consulenti ADMIN, ADMIN della madre) e segnalare in Bugsink un'azienda `SENZA_DESTINATARI`; l'email non nomina l'azienda (B3). **Fatto (pila 14).** Destinatari: solo gli ADMIN attivi dell'azienda; proprietario non ADMIN, consulenti, ADMIN della madre e SUPER_ADMIN esclusi; azienda senza destinatari → Bugsink `SENZA_DESTINATARI`.

## 7. Rischi

- **R1 API del conservatore non documentate pubblicamente** (Aruba: web service solo nel Premium, specifiche non trovate). Mitigazione: la porta è piccola (verifica, versa, cerca, stato) e l'indice resta nostro.
- **R2 Formato dell'indice e metadati**: il nostro indice non dichiara conformità UNI SInCRO; il conservatore genera il suo. Se un conservatore vuole l'indice nel suo formato, lo traduce l'adattatore.
- **R3 Firma e marca**: se il conservatore non firma su delega (D1), serve un passo «da firmare» prima del versamento: uno stato nuovo e una migration, non previsti qui.
- **R4 Concorrenza**: Aruba RENTRI Smart è anche concorrente di WasteFlow. La porta permette di cambiare conservatore.
- **R5 Sorgenti alterate**: la protezione è il ricontrollo dello sha prima del versamento; le sorgenti sono già immutabili per trigger o per costruzione.
- **R6 Costi per il cliente**: Aruba conta per GB; i pacchetti piccoli (un FIR, una fattura) costano poco in spazio ma molti in numero. Se il conservatore conta per versamento, servirà un raggruppamento (pacchetti per periodo): la chiave naturale lo permette, ma non è in questo piano.

---

## 8. Domande per Graziano (solo decisioni di prodotto o legali)

I pezzi partono con l'opzione consigliata; tra parentesi il pezzo che cambia se la risposta è diversa.

**D1. Chi firma e mette la marca temporale sul pacchetto.** (C6, più stato nuovo e migration)
1. **Il conservatore, su delega del responsabile della conservazione del cliente (consigliata)**: è la prassi di mercato (atto di nomina all'onboarding); WasteFlow non firma e non tocca certificati del cliente.
2. Il responsabile del cliente con firma remota in WasteFlow prima di ogni versamento: un passo in più per ogni pacchetto e un QTSP da contrattualizzare.
3. WasteFlow con un proprio sigillo: ci rende parte del processo di conservazione, con responsabilità che oggi il DPA esclude.

**D2. Quando si versa il registro.** (C5, C9)
1. **Ogni esportazione mensile, appena validata da RENTRI (consigliata)**: le esportazioni sono già firmate e concatenate, il versamento annuale di legge è coperto in automatico e le rettifiche finiscono nelle esportazioni successive senza rifare pacchetti.
2. Una volta l'anno, con tutte le esportazioni dell'anno, entro la scadenza dei 12 mesi: meno versamenti, ma un errore si scopre tardi.
3. Solo a mano, con «Prepara ora».

**D3. Documenti prodotti prima dell'attivazione del modulo.** (C4, C5)
1. **L'ADMIN sceglie una data di inizio, al massimo l'inizio dell'anno in corso; da lì si versa tutto (consigliata)**: copre il registro dell'anno, che va versato comunque, senza riversare anni che il cliente ha già conservato altrove.
2. Solo i documenti nuovi, dalla data di attivazione.
3. Tutto quello che è ancora nei termini (3 anni registro e FIR, 10 anni fatture).

**D4. FIR cartacei (senza xFIR).** (C5)
1. **Fuori: l'obbligo resta sull'originale cartaceo e la scansione non lo sostituisce (consigliata)**; la UI lo dice nella scheda di configurazione.
2. Versare la scansione come copia, con un tipo documentale a parte e la dicitura «copia».
3. Rimandare la scelta al parere del legale.

**D5. Annullare un pacchetto in attesa (decisa da Graziano).** (C1, C4, C5, C9)
Nuovo stato terminale `ANNULLATO`, raggiunto solo da `DA_VERSARE`, con motivo obbligatorio (`CAMBIO_AMBIENTE`, `CAMBIO_CONSERVATORE`, `CAMBIO_ARCHIVIO`, `TIPO_DISATTIVATO`, `CAMBIO_CLASSE`, `MANUALE`). Scatta in automatico a un cambio di configurazione (PUT di C4) e a mano solo per gli ADMIN; è escluso dagli avvisi e dalla sonda. Libera la chiave naturale: la preparazione (C5) crea la versione successiva con `sostituisce_id` = l'annullato.
