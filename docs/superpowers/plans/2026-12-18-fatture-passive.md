# Fatture passive (4.5p) — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** archivio per azienda delle fatture ricevute, alimentato dal provider SDI (webhook + riconciliazione ogni 6 ore) e dal caricamento manuale di `.xml`/`.xml.p7m`/`.zip`, senza doppioni, con pagina «Fatture ricevute» (elenco, ricerca, dettaglio leggibile, scarico dell'originale e degli allegati).

**Architecture:** due tabelle nuove con RLS (`file_fatture_ricevute` immutabile, `fatture_ricevute` una riga per `FatturaElettronicaBody`). Un solo servizio di archiviazione (`ArchiviaFattureRicevuteService`) riceve un file da qualunque canale: lo apre (p7m → XML), lo legge con un parser senza DTD, controlla il cessionario, archivia body per body sotto un advisory lock per azienda. Il provider passa dall'inbox esistente `eventi_sdi_ricevuti`: il webhook e la riconciliazione inseriscono eventi `FATTURA_RICEVUTA`, `SdiEventiJob` li elabora scaricando il file dal provider.

**Tech Stack:** NestJS 10, Prisma 5 + SQL grezzo, PostgreSQL (RLS), `@xmldom/xmldom` 0.9.12 + `xpath` (già dipendenze), `node-forge` (già dipendenza, p7m), `jszip` (già dipendenza, zip), `handlebars` (già dipendenza, HTML del dettaglio), Angular 21 + PrimeNG, Karma, Jest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-fatture-passive-design.md` (APPROVATO da Graziano il 18/12). Il piano non riapre nessuna decisione dello spec.

Data: 18/12/2026. Base: `origin/master` `3c9fa720`. Branch di lavoro suggerito: `feat/fatture-passive`, aperto **dopo** la fusione della pila 14 (vedi vincolo sulle migration).

## Global Constraints

- Migration **solo additive**, nome `20261218120000_fatture_ricevute` (timestamp > `20261218110000`: la pila 14 usa `20261218100000` e `20261218110000`). Nessun DROP, nessuna modifica a dati esistenti.
- Ogni tabella con `tenant_id`: `ENABLE` + `FORCE ROW LEVEL SECURITY`, esattamente le due policy `isolamento_azienda` e `sola_lettura` (come `configurazioni_sdi` in `20261119100000_sdi_trasmissioni/migration.sql:253-258`). Catalogo RLS: **123 (dopo la pila 14) → 125**, `expect(righe.length).toBe(125)` in `apps/backend/src/infrastructure/persistence/rls-catalogo.postgres.spec.ts` con la riga di commento delle due tabelle.
- Modulo commerciale `sdi`: ogni rotta nuova ha `@RichiedeModulo('sdi')`; i job filtrano con `ModuliAttiviService.tenantConModulo(…, 'sdi')`; le rotte frontend hanno `data: { modulo: 'sdi' }`.
- Kill switch invariati: `SDI_INVII_ATTIVI` non si tocca e non governa la ricezione; nessun interruttore nuovo.
- Parser XML: qualunque `<!DOCTYPE` o `<!ENTITY` rifiutato sul testo **prima** del parse (schema di `infrastructure/rentri/eregi/leggi-eregi.ts:85-100`); fail-closed su ogni segnalazione di xmldom.
- Limiti: **5 MB** per file (`.xml` o `.p7m`, e per l'XML estratto da un p7m); **zip 50 MB, al massimo 500 file, nessuna cartella annidata oltre un livello**; decompresso totale di uno zip ≤ 100 MB (scelta del builder contro lo zip bomb).
- p7m: estrazione del contenuto CAdES con `node-forge`, **senza** verifica della catena; la UI mostra «firma non verificata».
- Nessuna dipendenza nuova (bastano `@xmldom/xmldom`, `xpath`, `node-forge`, `jszip`, `handlebars`).
- Il nome del gestionale precedente non compare in nessuna riga nuova (codice, commenti, test, migration, testi UI).
- Permessi: lettura = `RUOLI_LETTURA` (`api/clienti/ruoli.ts`); caricamento = `RUOLI_SCRITTURA` (SUPER_ADMIN, ADMIN, OPERATOR) verificato anche sul ruolo effettivo nell'azienda (`richiediRuoloEffettivo`); nessuna rotta di cancellazione.
- Il valore `RICEVUTA` dell'enum `direzione_trasmissione_sdi` resta inutilizzato: lo si documenta nel commento della migration.
- Nessun dato della fattura nei log né in Bugsink: solo id, conteggi e codici di motivo.
- Italiano in UI, commenti e messaggi; termini tecnici in inglese.

## Review Focus

1. **Encoding dichiarato ISO-8859-1/windows-1252** con lettere accentate nella denominazione: la denominazione deve uscire corretta, non con caratteri sostitutivi → test in Task 3.
2. **p7m in base64 testuale** (non DER), con a capo o BOM: l'estrazione deve riuscire come per il DER → test in Task 4.
3. **FatturaPA senza `ImportoTotaleDocumento`** (campo facoltativo dell'XSD, frequente): totale calcolato dai `DatiRiepilogo` (imponibile + imposta), mai un rifiuto → test in Task 3.
4. **Lo stesso file caricato due volte in contemporanea** (due schede): una sola riga, un esito «già presente», nessun 500 → test in Task 8.
5. **Nomi nello zip con `../`, percorsi assoluti o caratteri non UTF-8, e nomi di allegati con virgolette**: nessun file scritto su disco, nome ripulito nell'esito e `Content-Disposition` sicuro allo scarico → test in Task 4 e Task 11.

---

## Mappa dei file

| File | Responsabilità | Task |
|---|---|---|
| `apps/backend/prisma/migrations/20261218120000_fatture_ricevute/migration.sql` | tabelle, indici, trigger di immutabilità, RLS | 1 |
| `apps/backend/prisma/schema.prisma` | modelli `FileFatturaRicevuta`, `FatturaRicevuta` | 1 |
| `apps/backend/src/application/sdi/ricevute/fatture-ricevute.schema.postgres.spec.ts` | prova dello schema per nome | 1 |
| `apps/backend/src/domain/fatturazione/ricevute/identita-fiscale.ts` | chiave del cedente, cessionario = azienda | 2 |
| `apps/backend/src/infrastructure/fatturapa/ricevute/leggi-fattura-pa.ts` | XML → header + body letti | 3 |
| `apps/backend/src/infrastructure/fatturapa/ricevute/apri-file-fattura.ts` | riconoscimento tipo, p7m → XML | 4 |
| `apps/backend/src/infrastructure/fatturapa/ricevute/leggi-zip.ts` | zip → file con limiti | 4 |
| `apps/backend/src/application/fatturazione/sdi/provider-sdi.port.ts` | evento e metodi di ricezione | 5 |
| `apps/backend/src/infrastructure/sdi/fake/provider-sdi-fake.ts`, `…/fattura-ricevuta-fake.ts` | simulazione della ricezione | 5 |
| `apps/backend/src/application/sdi/evento-sdi.ts` | corpo dell'evento `FATTURA_RICEVUTA` | 5 |
| `apps/backend/src/domain/fatturazione/sdi/codici.ts`, `apps/frontend/src/app/features/sdi/{sdi.model.ts,configurazione-sdi.component.ts}` | passo `CODICE_DESTINATARIO_REGISTRATO` | 6 |
| `tools/sdi-fake/src/{app.js,ricevute.js}` | ricezione nel fake HTTP | 7 |
| `apps/backend/src/application/sdi/ricevute/archivia-fatture-ricevute.service.ts` | archiviazione unica dei due canali | 8 |
| `apps/backend/src/application/sdi/ricevute/ricevi-fattura-sdi.service.ts`, `webhook-sdi.service.ts`, `elabora-eventi-sdi.service.ts` | arrivo dal provider | 9 |
| `apps/backend/src/application/sdi/ricevute/riconcilia-fatture-ricevute.service.ts`, `infrastructure/jobs/sdi-fatture-ricevute.job.ts` | ripiego ogni 6 ore | 10 |
| `apps/backend/src/application/sdi/ricevute/lettura-fatture-ricevute.service.ts`, `…/dettaglio-html.ts`, `apps/backend/src/api/sdi/fatture-ricevute.controller.ts`, `…/fatture-ricevute-upload.ts`, `…/dto/fatture-ricevute.dto.ts` | API | 11 |
| `apps/frontend/src/app/features/sdi/fatture-ricevute/*` | pagina | 12 |
| `e2e/tests/sdi/fatture-ricevute.spec.ts`, `e2e/utils/fattura-ricevuta-xml.ts` | E2E sul `fake` | 13 |

## Onde e parallelismo

| Onda | Task in parallelo | Prerequisiti | File condivisi |
|---|---|---|---|
| 0 | **1, 2, 3, 4, 5, 6, 7, 12** | nessuno | nessuno (Task 12 lavora su mock HTTP col contratto del Task 11) |
| 1 | **8** | 1, 2, 3, 4 | — |
| 2 | **9, 11** | 9: 5, 8 · 11: 8 | `api/sdi/sdi.module.ts` (solo righe aggiunte in `providers`/`controllers`: al merge si tengono entrambe) |
| 3 | **10** | 9 | `api/sdi/sdi.module.ts` (come sopra) |
| 4 | **13** | tutti | — |

---

### Task 1: Schema dati, RLS e catalogo

**Files:**
- Create: `apps/backend/prisma/migrations/20261218120000_fatture_ricevute/migration.sql`
- Modify: `apps/backend/prisma/schema.prisma` (dopo `model EventoSdiRicevuto`, ~riga 4815; relazioni inverse su `Tenant`)
- Modify: `apps/backend/src/infrastructure/persistence/rls-catalogo.postgres.spec.ts` (123 → 125 + commento)
- Test: `apps/backend/src/application/sdi/ricevute/fatture-ricevute.schema.postgres.spec.ts`

**Interfaces:**
- Produces (SQL, usato con `$queryRaw` dai Task 8-11):
  - `file_fatture_ricevute(id uuid pk, tenant_id uuid, nome_file varchar(255), contenuto bytea, sha256 char(64), dimensione int, firmato boolean, origine origine_fattura_ricevuta, provider varchar(20) null, id_provider varchar(100) null, caricato_da uuid null, created_at timestamp(3))`
    - `UNIQUE (tenant_id, sha256)`; `UNIQUE (tenant_id, provider, id_provider) WHERE id_provider IS NOT NULL`; `UNIQUE (id, tenant_id)`.
    - CHECK `octet_length(contenuto) <= 5242880`, `sha256 ~ '^[0-9a-f]{64}$'`, `dimensione = octet_length(contenuto)`, `(origine = 'PROVIDER') = (provider IS NOT NULL AND id_provider IS NOT NULL)`, `provider IN ('fake','openapi','invoicetronic')`.
    - Trigger `file_fatture_ricevute_immutabile` BEFORE UPDATE OR DELETE → `RAISE EXCEPTION` (l'originale non cambia mai; la cancellazione SUPER_ADMIN è un seguito).
  - `fatture_ricevute(id uuid pk, tenant_id uuid, file_id uuid, indice_body smallint, cedente_id varchar(40), cedente_denominazione varchar(200), tipo_documento varchar(4), numero varchar(20), data date, totale numeric(15,2), divisa char(3), cessionario_id varchar(40), dati jsonb, origine origine_fattura_ricevuta, da_provider boolean, da_caricamento boolean, caricata_da uuid null, created_at timestamp(3), updated_at timestamp(3))`
    - FK composita `(file_id, tenant_id) → file_fatture_ricevute(id, tenant_id)`.
    - **Chiave anti-doppione** `UNIQUE (tenant_id, cedente_id, tipo_documento, numero, data)`; `UNIQUE (file_id, indice_body)`.
    - CHECK `tipo_documento ~ '^TD[0-9]{2}$'`, `da_provider OR da_caricamento`, `(origine = 'PROVIDER' AND da_provider) OR (origine = 'CARICAMENTO' AND da_caricamento)`.
    - Indici: `(tenant_id, data DESC, id)`, `(tenant_id, tipo_documento)`, `(tenant_id, lower(cedente_denominazione))`.
    - Trigger `fatture_ricevute_solo_canali` BEFORE UPDATE: ammesse solo modifiche a `da_provider`/`da_caricamento` da `false` a `true` e a `updated_at`; ogni altra colonna o un `true → false` → eccezione. BEFORE DELETE → eccezione.
  - Enum `origine_fattura_ricevuta ('PROVIDER','CARICAMENTO')`.
- Produces (Prisma): `FileFatturaRicevuta`, `FatturaRicevuta`, enum `OrigineFatturaRicevuta` (usati solo per tipi e `findMany` semplici; le scritture sono SQL grezzo).

- [ ] **Step 1: Scrivi il test di schema** `fatture-ricevute.schema.postgres.spec.ts` sul modello di `application/sdi/sdi.schema.postgres.spec.ts`:
  - `it('le due tabelle hanno RLS e FORCE')` → `relrowsecurity` e `relforcerowsecurity` true per `file_fatture_ricevute` e `fatture_ricevute`.
  - `it('un\'azienda non vede le fatture di un\'altra')`: riga inserita nel contesto di A, `SELECT count(*)` nel contesto di B = 0.
  - `it('il file archiviato non si modifica né si cancella')`: `UPDATE … SET nome_file='x'` e `DELETE` → errore.
  - `it('la chiave (cedente, tipo, numero, data) è unica per azienda')`: seconda INSERT uguale → violazione `23505`; stessa chiave in un'altra azienda → ok.
  - `it('i canali passano solo da false a true')`: `UPDATE SET da_caricamento=true` ok; `SET da_provider=false` (era true) → errore; `SET numero='9'` → errore.
  - `it('un file oltre 5 MB è rifiutato')`: `contenuto` di 5 242 881 byte → violazione CHECK.
- [ ] **Step 2: Esegui** `cd apps/backend && npm run test:postgres -- fatture-ricevute.schema` → FAIL (tabelle assenti).
- [ ] **Step 3: Scrivi la migration** con l'intestazione dello stile di `20261119100000_sdi_trasmissioni/migration.sql:1-32` (scopo, «additiva e sicura in deploy», ripristino a mano con i DROP nell'ordine, `SET LOCAL lock_timeout = '5s'`), più la riga: «Il valore `RICEVUTA` di `direzione_trasmissione_sdi` resta inutilizzato: le fatture ricevute hanno tabelle proprie perché `trasmissioni_sdi` è legata a `documento_id` e alla macchina a stati dell'invio». REVOKE di `UPDATE, DELETE, TRUNCATE` su `file_fatture_ricevute` a `wasteflow_app` se il ruolo esiste (stesso blocco `DO $$ … $$` di `notifiche_sdi`). Aggiungi i modelli a `schema.prisma`, poi `npx prisma generate`.
- [ ] **Step 4: Aggiorna il catalogo**: `expect(righe.length).toBe(125)` e commento `// 124-125 dalle fatture passive (4.5p): file_fatture_ricevute e fatture_ricevute, provate per nome in application/sdi/ricevute/fatture-ricevute.schema.postgres.spec.ts.` Se la pila 14 non è ancora fusa il numero di partenza è 122: il valore finale si allinea al rebase (123 + 2).
- [ ] **Step 5: Esegui** `npm run test:postgres -- fatture-ricevute.schema rls-catalogo` → PASS.
- [ ] **Step 6: Commit** `feat(sdi): tabelle delle fatture ricevute con RLS e originale immutabile (4.5p)`.

---

### Task 2: Identità fiscale (dominio puro)

**Files:**
- Create: `apps/backend/src/domain/fatturazione/ricevute/identita-fiscale.ts`
- Test: `apps/backend/src/domain/fatturazione/ricevute/identita-fiscale.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface IdentitaFiscaleXml { idPaese: string | null; idCodice: string | null; codiceFiscale: string | null }
  export interface IdentitaAzienda { partitaIva: string | null; codiceFiscale: string | null }
  /** `IT01234567890` (IdPaese+IdCodice) se c'è IdFiscaleIVA, altrimenti `CF:<codice fiscale>`; null se nessuno dei due. Maiuscolo, senza spazi. */
  export function chiaveCedente(id: IdentitaFiscaleXml): string | null
  /** Vero se IdCodice (con IdPaese IT) o CodiceFiscale del cessionario coincide con P.IVA o CF dell'azienda. */
  export function cessionarioEAzienda(cessionario: IdentitaFiscaleXml, azienda: IdentitaAzienda): boolean
  ```

- [ ] **Step 1: Test** (Jest):
  - `chiaveCedente({idPaese:'it', idCodice:' 01234567890 ', codiceFiscale:null})` → `'IT01234567890'`.
  - `chiaveCedente({idPaese:'DE', idCodice:'123456789', codiceFiscale:null})` → `'DE123456789'` (cedente estero).
  - `chiaveCedente({idPaese:null, idCodice:null, codiceFiscale:'rssmra80a01h501u'})` → `'CF:RSSMRA80A01H501U'`.
  - `chiaveCedente({idPaese:null, idCodice:null, codiceFiscale:null})` → `null`.
  - `cessionarioEAzienda({idPaese:'IT', idCodice:'01234567890', codiceFiscale:null}, {partitaIva:'IT01234567890', codiceFiscale:null})` → `true` (P.IVA dell'azienda salvata col prefisso).
  - `cessionarioEAzienda({idPaese:null, idCodice:null, codiceFiscale:'01234567890'}, {partitaIva:'01234567890', codiceFiscale:null})` → `true` (CF numerico = P.IVA).
  - `cessionarioEAzienda({idPaese:'FR', idCodice:'01234567890', codiceFiscale:null}, {partitaIva:'01234567890', codiceFiscale:null})` → `false`.
  - `cessionarioEAzienda({…'01234567890'}, {partitaIva:null, codiceFiscale:null})` → `false`.
- [ ] **Step 2: Esegui** `npx jest identita-fiscale` → FAIL.
- [ ] **Step 3: Implementa** le due funzioni (normalizzazione: trim, maiuscolo, togli spazi, togli il prefisso `IT` dalla P.IVA dell'azienda).
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): chiave del cedente e controllo del cessionario (4.5p)`.

---

### Task 3: Lettore FatturaPA

**Files:**
- Create: `apps/backend/src/infrastructure/fatturapa/ricevute/leggi-fattura-pa.ts`
- Create: `apps/backend/src/infrastructure/fatturapa/ricevute/__fixtures__/` (XML di prova scritti a mano: `singola.xml`, `lotto-due-body.xml`, `senza-totale.xml`, `latin1.xml`, `con-allegato.xml`, `fpa12.xml`, `body-senza-numero.xml`)
- Test: `apps/backend/src/infrastructure/fatturapa/ricevute/leggi-fattura-pa.spec.ts`

**Interfaces:**
- Consumes: `IdentitaFiscaleXml` (Task 2, solo il tipo).
- Produces:
  ```ts
  export const DIMENSIONE_MASSIMA_XML = 5 * 1024 * 1024
  export interface AllegatoLetto { indice: number; nome: string; formato: string | null; descrizione: string | null; dimensione: number }
  export interface BodyLetto {
    indice: number                      // 0-based, ordine nel file
    tipoDocumento: string               // TDxx
    numero: string; data: string        // data ISO aaaa-mm-gg
    divisa: string
    totale: string                      // decimale con 2 cifre, come stringa
    totaleCalcolato: boolean            // true se ImportoTotaleDocumento assente
    causale: string[]
    righe: { numero: string; descrizione: string; quantita: string | null; unitaMisura: string | null; prezzoUnitario: string; prezzoTotale: string; aliquotaIva: string; natura: string | null }[]
    riepiloghi: { aliquotaIva: string; natura: string | null; imponibile: string; imposta: string; esigibilita: string | null }[]
    pagamento: { condizioni: string | null; dettagli: { modalita: string; scadenza: string | null; importo: string; iban: string | null }[] } | null
    allegati: AllegatoLetto[]
  }
  export interface FatturaPaLetta {
    formato: 'FPR12'
    cedente: IdentitaFiscaleXml & { denominazione: string }   // Denominazione o Nome+Cognome
    cessionario: IdentitaFiscaleXml
    bodies: BodyLetto[]
  }
  export type EsitoLetturaFatturaPa = { ok: true; fattura: FatturaPaLetta } | { ok: false; motivi: string[] }
  export function leggiFatturaPa(xml: Buffer): EsitoLetturaFatturaPa
  /** Contenuto base64 decodificato dell'allegato `indice` del body `indiceBody`; null se assente. */
  export function estraiAllegato(xml: Buffer, indiceBody: number, indice: number): { nome: string; contenuto: Buffer } | null
  ```

- [ ] **Step 1: Test**:
  - `singola.xml` → `ok`, `bodies.length === 1`, `tipoDocumento 'TD01'`, `numero 'FT-12'`, `data '2026-11-30'`, `totale '122.00'`, `totaleCalcolato false`, `cedente.denominazione 'Trasporti Rossi Srl'`.
  - `lotto-due-body.xml` → `bodies.map(b => b.numero)` uguale a `['1','2']`, indici `[0,1]`.
  - `senza-totale.xml` (riepilogo imponibile `100.00`, imposta `22.00`) → `totale '122.00'`, `totaleCalcolato true`.
  - `latin1.xml` (prologo `encoding="ISO-8859-1"`, byte `0xE0` in denominazione) → `cedente.denominazione 'Società à'` (Review Focus 1).
  - Prefisso di namespace diverso (`<ns3:FatturaElettronica>`) → letto uguale.
  - XML con `<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>` → `ok:false`, `motivi` contiene `'DOCTYPE o definizione di entità non ammessi'`, e nessun parse (spy su `DOMParser.prototype.parseFromString` non chiamato).
  - Buffer di `DIMENSIONE_MASSIMA_XML + 1` byte → `ok:false`, motivo `'file oltre 5 MB'`.
  - `fpa12.xml` → `ok:false`, motivo `'formato FPA12 non gestito (solo FPR12)'`.
  - `body-senza-numero.xml` (lotto con un body senza `Numero`) → `ok:false`, `motivi` contiene `'body 2: numero mancante'` (tutto il file rifiutato).
  - XML malformato → `ok:false`, motivo `'XML non leggibile'`.
  - `con-allegato.xml` → `bodies[0].allegati[0]` = `{indice:0, nome:'ddt.pdf', formato:'PDF', …, dimensione: <byte decodificati>}`; `estraiAllegato(xml,0,0)!.contenuto` inizia con `%PDF`.
- [ ] **Step 2: Esegui** `npx jest leggi-fattura-pa` → FAIL.
- [ ] **Step 3: Implementa** `leggiFatturaPa`. Ordine: tetto di dimensione; decodifica (encoding dal prologo: `ISO-8859-1`/`windows-1252` con `TextDecoder('windows-1252')`, altrimenti UTF-8; togli un BOM); rifiuto di `<!DOCTYPE`/`<!ENTITY` sul testo (regex di `leggi-eregi.ts`); `DOMParser` con `onError` che conta ogni segnalazione (fail-closed); navigazione per `localName` (i figli FatturaPA non sono qualificati, la radice può avere qualunque prefisso). Campi minimi per body: cedente (dall'header), tipo, numero, data, totale; un body che ne manca uno rende `ok:false` con tutti i motivi raccolti. I testi si troncano alla lunghezza delle colonne (denominazione 200, numero 20).
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): lettore FatturaPA FPR12 senza DTD per le fatture ricevute (4.5p)`.

---

### Task 4: Apertura dei file: p7m, zip, riconoscimento

**Files:**
- Create: `apps/backend/src/infrastructure/fatturapa/ricevute/apri-file-fattura.ts`
- Create: `apps/backend/src/infrastructure/fatturapa/ricevute/leggi-zip.ts`
- Test: `…/apri-file-fattura.spec.ts`, `…/leggi-zip.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  // apri-file-fattura.ts
  export type FileApribile = { ok: true; xml: Buffer; firmato: boolean } | { ok: false; motivo: string }
  /** `.xml` → così com'è; `.p7m` (DER o base64) → contenuto CAdES estratto con node-forge, catena NON verificata. */
  export function apriFileFattura(nomeFile: string, contenuto: Buffer): FileApribile
  export function eZip(nomeFile: string, contenuto: Buffer): boolean   // estensione .zip E magic PK\x03\x04
  export function nomePulito(nome: string): string                       // basename, solo [\w.\- ], max 255
  // leggi-zip.ts
  export const LIMITI_ZIP = { dimensione: 50 * 1024 * 1024, file: 500, decompressoTotale: 100 * 1024 * 1024, perFile: 5 * 1024 * 1024 } as const
  export interface VoceZip { nome: string; contenuto: Buffer | null; motivo: string | null }  // contenuto null = voce saltata con motivo
  export type EsitoZip = { ok: true; voci: VoceZip[] } | { ok: false; motivo: string }
  export async function leggiZip(contenuto: Buffer): Promise<EsitoZip>
  ```

- [ ] **Step 1: Test di `apriFileFattura`** (il p7m di prova si costruisce nel test con `node-forge`: chiave RSA 1024, certificato auto-firmato, `pkcs7.createSignedData()` con contenuto attaccato):
  - `.xml` → `{ok:true, firmato:false}` e `xml` identico.
  - `.xml.p7m` DER → `{ok:true, firmato:true}`, `xml` uguale al contenuto firmato.
  - `.p7m` in base64 con a capo ogni 64 caratteri → stesso esito (Review Focus 2).
  - `.p7m` con byte casuali → `{ok:false, motivo:'file firmato non leggibile'}`.
  - `.pdf` → `{ok:false, motivo:'tipo di file non ammesso (solo .xml, .xml.p7m, .zip)'}`.
  - p7m il cui contenuto supera 5 MB → `{ok:false, motivo:'file oltre 5 MB'}`.
- [ ] **Step 2: Test di `leggiZip`** (zip di prova costruiti nel test con `jszip`):
  - zip con `a.xml` e `cartella/b.xml.p7m` → due voci con contenuto.
  - zip con `x/y/c.xml` → voce `c.xml` con `motivo 'cartella annidata oltre un livello'`, `contenuto null`.
  - zip con `__MACOSX/._a.xml` e `note.txt` → voci saltate con motivo `'ignorato'`.
  - zip con 501 voci → `{ok:false, motivo:'zip con più di 500 file'}`.
  - voce che si decomprime oltre 5 MB (6 MB di zeri, DEFLATE) → voce con `motivo 'file oltre 5 MB'` e la lettura si ferma a 5 MB + 1 (si misura con lo stream, non con la dimensione dichiarata).
  - somma decompressa oltre 100 MB → `{ok:false, motivo:'zip oltre il limite di decompressione'}`.
  - voce `../../etc/passwd.xml` → nome nell'esito `passwd.xml` (Review Focus 5).
  - buffer di 50 MB + 1 → `{ok:false, motivo:'zip oltre 50 MB'}`.
  - zip dentro lo zip → voce saltata `'zip annidato non ammesso'`.
- [ ] **Step 3: Esegui** `npx jest apri-file-fattura leggi-zip` → FAIL.
- [ ] **Step 4: Implementa**. p7m: se il buffer non inizia con `0x30` prova la decodifica base64 (togliendo spazi e a capo); `forge.asn1.fromDer(forge.util.createBuffer(binario))` → `forge.pkcs7.messageFromAsn1` → contenuto (gestire anche il contenuto spezzato in più OCTET STRING). zip: `JSZip.loadAsync` solo dopo il controllo di dimensione e numero di voci (`Object.keys(zip.files)`); ogni voce letta con `internalStream('nodebuffer')`, contando i byte e fermandosi oltre `perFile` o oltre `decompressoTotale`. Niente scrittura su disco.
- [ ] **Step 5: Esegui** → PASS.
- [ ] **Step 6: Commit** `feat(sdi): apertura di p7m e zip con limiti per le fatture ricevute (4.5p)`.

---

### Task 5: Porta del provider, fake ed evento «fattura ricevuta»

**Files:**
- Modify: `apps/backend/src/application/fatturazione/sdi/provider-sdi.port.ts`
- Modify: `apps/backend/src/infrastructure/sdi/fake/provider-sdi-fake.ts`
- Create: `apps/backend/src/infrastructure/sdi/fake/fattura-ricevuta-fake.ts`
- Modify: `apps/backend/src/application/sdi/evento-sdi.ts`
- Test: `…/provider-sdi-fake.spec.ts` (estendere), `application/sdi/evento-sdi.spec.ts` (estendere), `…/fattura-ricevuta-fake.spec.ts`

**Interfaces:**
- Produces (porta):
  ```ts
  export interface FatturaRicevutaGrezza { idProvider: string; nomeFile: string }
  export interface FileFatturaRicevutaProvider { nomeFile: string; contenuto: Buffer }
  // nuovo ramo di EsitoWebhook:
  | { tipo: 'FATTURA_RICEVUTA'; idEvento: string; fattura: FatturaRicevutaGrezza }
  // nuovi metodi di ProviderSdi:
  /** Ripiego: fatture ricevute dal provider nell'intervallo [dal, al). */
  fattureRicevute(ctx: ContestoProvider, intervallo: { dal: Date; al: Date }): Promise<FatturaRicevutaGrezza[]>
  /** Scarica il file originale (xml o p7m) di una fattura ricevuta. */
  scaricaFatturaRicevuta(ctx: ContestoProvider, idProvider: string): Promise<FileFatturaRicevutaProvider>
  ```
  Il webhook porta solo l'id (il parser JSON ha un limite di 100 KB e un file arriva a 5 MB): il file lo scarica il job.
- Produces (evento):
  ```ts
  export interface CorpoEventoFatturaRicevuta { tipoEvento: 'FATTURA_RICEVUTA'; idFatturaProvider: string; nomeFile: string }
  export function corpoDaFatturaRicevuta(f: FatturaRicevutaGrezza): CorpoEventoFatturaRicevuta
  /** null se il corpo non è un evento FATTURA_RICEVUTA ben formato (mai un'eccezione). */
  export function fatturaRicevutaDaCorpo(corpo: unknown): FatturaRicevutaGrezza | null
  ```
  `notificaDaCorpo` resta invariata e continua a restituire `null` per questi corpi.
- Produces (fake):
  ```ts
  // fattura-ricevuta-fake.ts
  export interface DatiFatturaRicevutaFake { cessionario: string; cedente: string; tipo: string; numero: string; data: string } // data aaaa-mm-gg
  /** id `fake-ric:<cessionario>:<cedente>:<tipo>:<numero>:<data>` (numero senza ':'). */
  export function idFatturaRicevutaFake(d: DatiFatturaRicevutaFake): string
  export function datiDaIdFake(id: string): DatiFatturaRicevutaFake | null
  /** XML FPR12 deterministico: un body, totale 122.00, cedente «Fornitore di prova <cedente>». */
  export function xmlFatturaRicevutaFake(d: DatiFatturaRicevutaFake): Buffer
  ```
  `ProviderSdiFake`: `registraRicevuta(f: FatturaRicevutaGrezza & { ricevutaIl: Date }): void` (stato in memoria per i test della riconciliazione); `fattureRicevute` filtra le registrate per intervallo; `scaricaFatturaRicevuta` costruisce l'XML da `datiDaIdFake(id)` e lancia `Error('fattura ricevuta sconosciuta')` se l'id non si legge, `Error('provider non raggiungibile')` se l'id contiene `:ERRORE:` come tipo; `interpretaWebhook` accetta il corpo `{ id, fatturaRicevuta: { idProvider, nomeFile } }` → `FATTURA_RICEVUTA` (firma e timestamp verificati come oggi).

- [ ] **Step 1: Test**:
  - fake: corpo firmato `{id:'evt-1', fatturaRicevuta:{idProvider:'fake-ric:…', nomeFile:'IT01234567890_00001.xml'}}` → `{tipo:'FATTURA_RICEVUTA', idEvento:'evt-1', fattura:{…}}`; firma sbagliata → `NON_AUTENTICO`; `fatturaRicevuta` senza `idProvider` → `IGNORATO`; i corpi di notifica esistenti restano `VALIDO`.
  - fake: `scaricaFatturaRicevuta(ctx, idFatturaRicevutaFake(d))` → `leggiFatturaPa(contenuto)` (Task 3) ha `cessionario.idCodice === d.cessionario` e `bodies[0].numero === d.numero`. Se il Task 3 non è ancora fuso, l'asserzione è su regex di `<Numero>` e `<IdCodice>`.
  - fake: `fattureRicevute(ctx, {dal, al})` restituisce solo le registrate con `ricevutaIl` nell'intervallo.
  - evento: `fatturaRicevutaDaCorpo(corpoDaFatturaRicevuta(f))` deep-equal `f`; `fatturaRicevutaDaCorpo({tipoEvento:'FATTURA_RICEVUTA'})` → `null`; `notificaDaCorpo(corpoDaFatturaRicevuta(f))` → `null`.
- [ ] **Step 2: Esegui** `npx jest provider-sdi-fake evento-sdi fattura-ricevuta-fake` → FAIL.
- [ ] **Step 3: Implementa** porta, fake ed evento. Aggiorna il commento in testa al fake con la tabella degli id `fake-ric`.
- [ ] **Step 4: Esegui** anche `npx tsc --noEmit -p apps/backend` (gli altri adattatori di `PROVIDER_SDI` devono implementare i metodi nuovi: oggi c'è solo il fake) → PASS.
- [ ] **Step 5: Commit** `feat(sdi): evento e metodi di ricezione delle fatture nella porta del provider, simulati dal fake (4.5p)`.

---

### Task 6: Passo di onboarding `CODICE_DESTINATARIO_REGISTRATO`

**Files:**
- Modify: `apps/backend/src/domain/fatturazione/sdi/codici.ts:78-85`
- Modify: `apps/frontend/src/app/features/sdi/sdi.model.ts:12-19`
- Modify: `apps/frontend/src/app/features/sdi/configurazione-sdi.component.ts` (testo di aiuto sotto il passo)
- Test: `apps/backend/src/application/sdi/configurazione-sdi.service.postgres.spec.ts` (un caso), `apps/frontend/src/app/features/sdi/configurazione-sdi.component.spec.ts` (un caso)

**Interfaces:**
- Produces: `'CODICE_DESTINATARIO_REGISTRATO'` in coda a `PASSI_ONBOARDING_SDI`. Il Task 10 lo legge con `onboarding ? 'CODICE_DESTINATARIO_REGISTRATO'`.
- Testo fisso dell'etichetta: `'Codice destinatario PIC7CPS registrato presso l’Agenzia delle Entrate'`. Testo di aiuto: `'Per ricevere le fatture dei fornitori tramite il provider, registra il codice destinatario PIC7CPS nell’area riservata Fatture e Corrispettivi dell’Agenzia delle Entrate (servizio «Registrazione dell’indirizzo telematico»). Finché non è registrato, le fatture arrivano solo nel cassetto fiscale: puoi caricarle a mano da «Fatture ricevute».'`

- [ ] **Step 1: Test**: backend `impostaPasso` con `passo:'CODICE_DESTINATARIO_REGISTRATO', fatto:true` → `onboarding.CODICE_DESTINATARIO_REGISTRATO.da === utenteId`; frontend: il checkbox `sdi-passo-CODICE_DESTINATARIO_REGISTRATO` mostra l'etichetta e il testo di aiuto contiene `PIC7CPS`.
- [ ] **Step 2: Esegui** `npm run test:postgres -- configurazione-sdi.service` e `cd apps/frontend && npx ng test --include='**/configurazione-sdi.component.spec.ts' --watch=false` → FAIL.
- [ ] **Step 3: Implementa** (nessuna migration: `onboarding` è JSONB senza vincolo sulle chiavi).
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): passo di onboarding per la registrazione del codice destinatario (4.5p)`.

---

### Task 7: Ricezione nel fake HTTP `tools/sdi-fake`

Allinea il fake HTTP (che userà l'adattatore reale, 4.5e) al fake in-process. Nessuna dipendenza npm.

**Files:**
- Create: `tools/sdi-fake/src/ricevute.js`
- Modify: `tools/sdi-fake/src/app.js` (rotte e commento di testa)
- Test: `tools/sdi-fake/test/ricevute.test.js`

**Interfaces:**
- Produces (HTTP, autenticate con Bearer come le altre):
  - `GET /v1/fatture-ricevute?dal=<ISO>&al=<ISO>` → `200 [{ idProvider, nomeFile, ricevutaIl }]`
  - `GET /v1/fatture-ricevute/:id/file` → `200` corpo binario (`application/octet-stream`) o `404 {codice:'NON_TROVATO'}`
  - `POST /__fattura-ricevuta` (senza autenticazione, solo collaudo) `{ piva, nomeFile, xmlBase64 }` → registra e consegna il webhook firmato `{ id:'evt-ric-<n>', fatturaRicevuta:{ idProvider, nomeFile } }` alla configurazione di `piva`.

- [ ] **Step 1: Test** (`node --test`): registrazione → compare nell'elenco con l'intervallo giusto e non con uno precedente; scarico del file → byte identici a `xmlBase64`; id sconosciuto → 404; webhook consegnato con firma verificabile da `firmaWebhook`; `__reset` svuota anche le ricevute.
- [ ] **Step 2: Esegui** `cd tools/sdi-fake && node --test` → FAIL.
- [ ] **Step 3: Implementa** riusando `leggiCorpo`, `json` e il ciclo di ritentativi di `consegnaEvento`.
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi-fake): fatture ricevute con elenco, scarico e webhook (4.5p)`.

---

### Task 8: Archiviazione unica delle fatture ricevute

**Files:**
- Create: `apps/backend/src/application/sdi/ricevute/archivia-fatture-ricevute.service.ts`
- Test: `apps/backend/src/application/sdi/ricevute/archivia-fatture-ricevute.service.postgres.spec.ts`

**Interfaces:**
- Consumes: `chiaveCedente`, `cessionarioEAzienda` (Task 2); `leggiFatturaPa` (Task 3); `apriFileFattura`, `nomePulito` (Task 4); tabelle del Task 1; identità dell'azienda da `tenants.partita_iva`/`codice_fiscale` (stessa fonte di `leggiCedenteVista`, `application/fatturazione/cedente.service.ts:219-248`).
- Produces:
  ```ts
  export type OrigineArchiviazione =
    | { tipo: 'CARICAMENTO'; utenteId: string }
    | { tipo: 'PROVIDER'; provider: CodiceProviderSdi; idProvider: string }
  export type MotivoRifiuto = 'FILE_NON_VALIDO' | 'CESSIONARIO_DIVERSO' | 'AZIENDA_SENZA_IDENTITA_FISCALE'
  export interface EsitoFatturaArchiviata { id: string; numero: string; data: string; cedente: string; tipoDocumento: string; esito: 'NUOVA' | 'GIA_PRESENTE' }
  export interface EsitoArchiviazioneFile {
    nomeFile: string
    esito: 'ARCHIVIATO' | 'GIA_PRESENTE' | 'RIFIUTATO'
    motivo: MotivoRifiuto | null
    motivi: string[]                       // testi per l'utente (dal lettore o dal controllo del cessionario)
    fatture: EsitoFatturaArchiviata[]
  }
  @Injectable() export class ArchiviaFattureRicevuteService {
    archivia(tenantId: string, file: { nomeFile: string; contenuto: Buffer }, origine: OrigineArchiviazione): Promise<EsitoArchiviazioneFile>
  }
  ```
- Regole (dallo spec, qui fissate):
  - File illeggibile o un body senza i campi minimi → `RIFIUTATO`, `motivo FILE_NON_VALIDO`, nessuna scrittura.
  - Cessionario diverso dall'azienda → `RIFIUTATO`, `motivo CESSIONARIO_DIVERSO`, `motivi ['La fattura è intestata a <IdCodice/CF del cessionario>, non a questa azienda']`.
  - Tutto in **una transaction** in `nelContestoTenant`, preceduta da `pg_advisory_xact_lock(hashtextextended('fatture_ricevute:' || tenantId, 0))`: archiviazioni della stessa azienda in fila, nessuna gara sulla chiave.
  - Per ogni body: chiave già presente → `GIA_PRESENTE` e `UPDATE … SET da_provider|da_caricamento = true, updated_at = now()` se il canale è nuovo; altrimenti `NUOVA`.
  - Il file si salva **solo se almeno un body è nuovo**, e una sola volta per `sha256`; le righe nuove referenziano il file. Se tutti i body sono già presenti, il file non si salva e quelle righe ricevono solo il canale.
  - Esito del file: `ARCHIVIATO` se almeno una `NUOVA`, altrimenti `GIA_PRESENTE`.
  - `dati` (jsonb) = `{ cedente: {denominazione, …}, causale, righe, riepiloghi, pagamento, allegati, totaleCalcolato }` del body; `firmato` del file da `apriFileFattura`.

- [ ] **Step 1: Test Postgres** (azienda di prova con P.IVA impostata; XML dal generatore `xmlFatturaRicevutaFake` del Task 5 o dalle fixture del Task 3):
  - `it('archivia una fattura caricata a mano')` → `esito 'ARCHIVIATO'`, una riga con `da_caricamento true`, `da_provider false`, `caricata_da = utenteId`, file con `origine 'CARICAMENTO'`.
  - `it('lo stesso file ricaricato è «già presente» senza nuove righe')` → secondo esito `GIA_PRESENTE`, conteggi invariati (1 file, 1 fattura).
  - `it('stessa fattura dal provider in p7m dopo il caricamento in xml: nessun doppione, canale aggiunto')` → `GIA_PRESENTE`, `da_provider true` e `da_caricamento true` sulla stessa riga, 1 solo file.
  - `it('lotto con un body già presente archivia solo l\'altro')` → fatture `[GIA_PRESENTE, NUOVA]`, esito `ARCHIVIATO`.
  - `it('lotto con un body invalido rifiuta tutto il file')` → `RIFIUTATO`, `FILE_NON_VALIDO`, 0 righe, 0 file.
  - `it('cessionario diverso: rifiutata con messaggio chiaro')` → `CESSIONARIO_DIVERSO`, `motivi[0]` contiene la P.IVA del cessionario, 0 righe.
  - `it('azienda senza P.IVA né CF')` → `AZIENDA_SENZA_IDENTITA_FISCALE`.
  - `it('TD16 archiviata come le altre')` → `tipoDocumento 'TD16'`, `NUOVA`.
  - `it('due archiviazioni concorrenti dello stesso file')` → `Promise.all` di due `archivia` identiche: esiti `{ARCHIVIATO, GIA_PRESENTE}` in qualunque ordine, nessuna eccezione, 1 riga (Review Focus 4).
  - `it('l\'azienda B non vede né deduplica sulle fatture di A')`: stessa fattura (cessionario cambiato per B) → `NUOVA` anche in B; `SELECT` nel contesto di B non vede le righe di A.
- [ ] **Step 2: Esegui** `npm run test:postgres -- archivia-fatture-ricevute` → FAIL.
- [ ] **Step 3: Implementa** il servizio (SQL grezzo come `webhook-sdi.service.ts`; inserimenti con `ON CONFLICT … DO NOTHING RETURNING` dentro il lock come seconda difesa).
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): archiviazione delle fatture ricevute con anti-doppione e controllo del cessionario (4.5p)`.

---

### Task 9: Arrivo dal provider (webhook, inbox, scarto)

**Files:**
- Create: `apps/backend/src/application/sdi/ricevute/ricevi-fattura-sdi.service.ts`
- Create: `apps/backend/src/application/sdi/ricevute/segnala-scarto-fattura-ricevuta.ts`
- Modify: `apps/backend/src/application/sdi/webhook-sdi.service.ts:85-101` (ramo `FATTURA_RICEVUTA`)
- Modify: `apps/backend/src/application/sdi/elabora-eventi-sdi.service.ts:73-80` (smistamento prima di `notificaDaCorpo`)
- Modify: `apps/backend/src/api/sdi/sdi.module.ts` (provider `RiceviFatturaSdiService`, `ArchiviaFattureRicevuteService`)
- Test: `…/ricevi-fattura-sdi.service.postgres.spec.ts`, `api/sdi/webhook-sdi.controller.http.spec.ts` (un caso)

**Interfaces:**
- Consumes: `fatturaRicevutaDaCorpo`, `corpoDaFatturaRicevuta`, `EsitoWebhook.FATTURA_RICEVUTA`, `scaricaFatturaRicevuta` (Task 5); `ArchiviaFattureRicevuteService.archivia` (Task 8); `ConfigurazioneSdiService.leggiPerInvio` (contesto del provider), `RegistroProviderSdi.trova`.
- Produces:
  ```ts
  /** Esito per `esito_elaborazione` di `eventi_sdi_ricevuti`. */
  export type EsitoEventoFatturaRicevuta = 'ARCHIVIATA' | 'GIA_PRESENTE' | 'SCARTATA:CESSIONARIO_DIVERSO' | 'SCARTATA:FILE_NON_VALIDO' | 'SCARTATA:AZIENDA_SENZA_IDENTITA_FISCALE' | 'SCARTATA:PROVIDER_NON_DISPONIBILE'
  @Injectable() export class RiceviFatturaSdiService {
    /** Scarica e archivia; lancia sugli errori transitori del provider (l'evento resta da elaborare). */
    elabora(tenantId: string, provider: CodiceProviderSdi, f: FatturaRicevutaGrezza): Promise<EsitoEventoFatturaRicevuta>
  }
  export function segnalaScartoFatturaRicevuta(tenantId: string, motivo: string): void  // Sentry.captureMessage livello warning, tag tenantId e motivo, mai il contenuto; try/catch come segnalaErroreJob
  ```
- Regole: il webhook inserisce l'evento con `corpoDaFatturaRicevuta` nella stessa INSERT idempotente di oggi (`id_evento_provider` = `esito.idEvento`). `ElaboraEventiSdiService.elaboraUno`: se `fatturaRicevutaDaCorpo(e.corpo)` non è null → `ricevi.elabora(...)` e `chiudi(…, esito)`; altrimenti percorso attuale invariato. Un errore lanciato da `elabora` segue `segnaErrore` (ritenta fino a 24 ore, poi chiude `ERRORE`). Ogni esito `SCARTATA:*` chiama `segnalaScartoFatturaRicevuta`. L'azienda è sempre quella del token: un cessionario diverso non si assegna mai a un'altra azienda.

- [ ] **Step 1: Test**:
  - HTTP: webhook firmato `FATTURA_RICEVUTA` → 200 `{ricevuto:true}` e una riga in `eventi_sdi_ricevuti` con `corpo.tipoEvento = 'FATTURA_RICEVUTA'`; stessa consegna due volte → una riga.
  - Postgres `it('l\'evento si elabora in una fattura archiviata con da_provider')` → dopo `giroAzienda`: `esito_elaborazione 'ARCHIVIATA'`, `elaborato_il` valorizzato, file con `origine 'PROVIDER'`, `provider 'fake'`, `id_provider` = id dell'evento.
  - `it('cessionario diverso: evento scartato e segnalato')` → `esito_elaborazione 'SCARTATA:CESSIONARIO_DIVERSO'`, nessuna riga in `fatture_ricevute`, `Sentry.captureMessage` chiamato una volta con tag `motivo` e **senza** numero o P.IVA nel messaggio.
  - `it('provider non raggiungibile: l\'evento resta da elaborare')` (id con tipo `ERRORE`) → `elaborato_il` null, `esito_elaborazione 'ERRORE'`.
  - `it('le notifiche delle fatture emesse si elaborano come prima')` → evento di notifica RC esistente: comportamento invariato (riuso di un caso di `ricevute-sdi.postgres.spec.ts`).
  - `it('madre e figlia con la stessa P.IVA restano separate')` → evento sul token della figlia: riga solo nella figlia.
- [ ] **Step 2: Esegui** `npm run test:postgres -- ricevi-fattura-sdi ricevute-sdi` e `npx jest webhook-sdi.controller.http` → FAIL.
- [ ] **Step 3: Implementa**.
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): ricezione delle fatture passive dal webhook del provider (4.5p)`.

---

### Task 10: Riconciliazione delle fatture ricevute (ogni 6 ore)

**Files:**
- Create: `apps/backend/src/application/sdi/ricevute/riconcilia-fatture-ricevute.service.ts`
- Create: `apps/backend/src/infrastructure/jobs/sdi-fatture-ricevute.job.ts`
- Modify: `apps/backend/src/api/sdi/sdi.module.ts` (service + job)
- Test: `…/riconcilia-fatture-ricevute.service.postgres.spec.ts`, `infrastructure/jobs/sdi-fatture-ricevute.job.spec.ts`

**Interfaces:**
- Consumes: `fattureRicevute` (Task 5), `corpoDaFatturaRicevuta` (Task 5), elaborazione degli eventi (Task 9).
- Produces:
  ```ts
  export const FINESTRA_RICONCILIAZIONE_RICEVUTE_MS = 3 * 86_400_000   // 3 giorni: ogni giro ricopre i due precedenti
  export const LIMITE_RICEVUTE_PER_GIRO = 200
  export interface EsitoGiroRicezioneSdi { elencate: number; accodate: number; errori: number }
  @Injectable() export class RiconciliaFattureRicevuteService { giroAzienda(tenantId: string, ora: Date): Promise<EsitoGiroRicezioneSdi> }
  @Injectable() export class SdiFattureRicevuteJob { @Cron('0 0 */6 * * *') eseguiRicezione(): Promise<…|null> }
  ```
- Regole: salta l'azienda senza configurazione, con provider non disponibile (`ProviderSdiNonDisponibileError`, come `riconcilia-notifiche-sdi.service.ts:50-60`) o **senza il passo `CODICE_DESTINATARIO_REGISTRATO`** (così in produzione resta inattiva finché l'onboarding non è fatto). Per ogni fattura elencata inserisce in `eventi_sdi_ricevuti` un evento con `id_evento_provider = 'ric:' + idProvider` (SHA-256 se > 100 caratteri, come nel webhook) `ON CONFLICT DO NOTHING`; l'elaborazione la fa `SdiEventiJob`. Se la stessa fattura arriva anche dal webhook, il secondo evento finisce `GIA_PRESENTE` (dedup su `id_provider` e sulla chiave logica). Il job è il modello di `SdiRiconciliazioneJob` (flag anti-sovrapposizione, client di sistema solo per elencare le aziende, `segnalaErroreJob`), con un limite di `LIMITE_RICEVUTE_PER_GIRO` elementi per azienda.

- [ ] **Step 1: Test**:
  - `it('accoda le fatture della finestra e non quelle più vecchie')`: fake con due ricevute (ieri e 10 giorni fa) → `accodate 1`.
  - `it('due giri non duplicano gli eventi')` → seconda chiamata `accodate 0`.
  - `it('senza il passo di onboarding non interroga il provider')` → spy su `fattureRicevute` non chiamata.
  - `it('evento accodato e poi elaborato produce la fattura')` → `giroAzienda` + `ElaboraEventiSdiService.giroAzienda` → 1 riga `da_provider true`.
  - `it('webhook e riconciliazione della stessa fattura: una riga')`.
  - job: giro sovrapposto saltato; errore di un'azienda non ferma le altre (stesso schema di `sdi-riconciliazione.job.spec.ts`).
- [ ] **Step 2: Esegui** `npm run test:postgres -- riconcilia-fatture-ricevute` e `npx jest sdi-fatture-ricevute.job` → FAIL.
- [ ] **Step 3: Implementa**.
- [ ] **Step 4: Esegui** → PASS.
- [ ] **Step 5: Commit** `feat(sdi): riconciliazione delle fatture ricevute ogni 6 ore (4.5p)`.

---

### Task 11: API di consultazione e caricamento

**Files:**
- Create: `apps/backend/src/application/sdi/ricevute/lettura-fatture-ricevute.service.ts`
- Create: `apps/backend/src/application/sdi/ricevute/dettaglio-html.ts` + `dettaglio-fattura-ricevuta.hbs` (template Handlebars, letto all'avvio)
- Create: `apps/backend/src/api/sdi/fatture-ricevute.controller.ts`, `apps/backend/src/api/sdi/fatture-ricevute-upload.ts`, `apps/backend/src/api/sdi/dto/fatture-ricevute.dto.ts`
- Modify: `apps/backend/src/api/sdi/sdi.module.ts` (controller + `LetturaFattureRicevuteService`)
- Test: `…/lettura-fatture-ricevute.service.postgres.spec.ts`, `…/dettaglio-html.spec.ts`, `api/sdi/fatture-ricevute.controller.spec.ts`

**Interfaces (contratto usato anche dal Task 12):**

| Metodo e rotta (`/api/v1`) | Ruoli | Risposta |
|---|---|---|
| `GET /fatture-ricevute?q&tipo&dal&al&origine&pagina&perPagina` | `RUOLI_LETTURA` | `{ elementi: FatturaRicevutaRiga[]; totale: number }` (ordine `data DESC, id`; `perPagina` 1-100, default 25; `q` cerca in denominazione, numero, `cedente_id`, ILIKE con escape di `%` e `_`) |
| `GET /fatture-ricevute/:id` | `RUOLI_LETTURA` | `FatturaRicevutaDettaglio` |
| `GET /fatture-ricevute/:id/html` | `RUOLI_LETTURA` | `text/html; charset=utf-8`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, `X-Content-Type-Options: nosniff` |
| `GET /fatture-ricevute/:id/file` | `RUOLI_LETTURA` | originale, `application/octet-stream`, `Content-Disposition: attachment; filename="<nomePulito>"; filename*=UTF-8''<encodeURIComponent>` |
| `GET /fatture-ricevute/:id/allegati/:indice` | `RUOLI_LETTURA` | allegato decodificato, stesse intestazioni; 404 `ALLEGATO_NON_TROVATO` |
| `POST /fatture-ricevute/caricamento` (multipart, campo `file`, uno per richiesta) | `RUOLI_SCRITTURA` + `richiediRuoloEffettivo(…, ['SUPER_ADMIN','ADMIN','OPERATOR'])` | `{ esiti: EsitoArchiviazioneFile[] }` (uno per file; per uno zip uno per voce, le voci saltate con `esito 'RIFIUTATO'` e il motivo) |
| `GET /fatture-ricevute/scartate?pagina&perPagina` | `RUOLI_AMMINISTRATORI` | `{ elementi: { id, ricevutoIl, provider, nomeFile, motivo }[]; totale }` da `eventi_sdi_ricevuti` con `esito_elaborazione LIKE 'SCARTATA:%'` |

```ts
export interface FatturaRicevutaRiga { id: string; cedente: string; cedenteId: string; tipoDocumento: string; numero: string; data: string; totale: string; divisa: string; daProvider: boolean; daCaricamento: boolean; firmato: boolean; nAllegati: number; arrivataIl: string }
export interface FatturaRicevutaDettaglio extends FatturaRicevutaRiga { nomeFile: string; caricataDa: string | null; allegati: AllegatoLetto[] }
```
Controller: `@Controller('fatture-ricevute')`, `@RichiedeModulo('sdi')`, `@UseGuards(JwtAuthGuard, RolesGuard)`, azienda da `requireRequestTenantId(req)`, mai dal corpo. Upload: interceptor sul modello di `api/clienti/allegato-contratto-upload.ts` con `fileSize: 50 MB + 1`, `files: 1`, `fields: 0`; il servizio applica 5 MB ai file non zip (413 `'Il file supera 5 MB'`), 50 MB allo zip (413 `'Lo zip supera 50 MB'`). Ogni voce di uno zip è una `archivia` separata (un file rotto non blocca gli altri). Errori 404 generici `FATTURA_RICEVUTA_NON_TROVATA` (anche per un id di un'altra azienda).

Il dettaglio HTML (`renderDettaglioFatturaRicevuta(d: FatturaRicevutaDettaglio & { dati: … }): string`) mostra: cedente (denominazione e identificativo), tipo, numero, data, causale, tabella righe, riepiloghi IVA, totale (con «calcolato dai riepiloghi» se `totaleCalcolato`), pagamento, elenco allegati; in fondo la riga fissa `'Questo archivio è una copia di consultazione: non sostituisce la conservazione a norma, che resta a carico dell’azienda per 10 anni.'` Solo `{{ }}` (escape di Handlebars), mai `{{{ }}}`.

- [ ] **Step 1: Test**:
  - HTML: denominazione `'<script>alert(1)</script>'` → nell'output compare `&lt;script&gt;` e non `<script>`; contiene la riga sulla conservazione; `totaleCalcolato` → testo «calcolato dai riepiloghi».
  - Postgres lettura: filtro `tipo 'TD16'`, ricerca `q '100%'` (non deve diventare un jolly), paginazione, ordine per data; id di un'altra azienda → 404.
  - Controller: VIEWER su `POST caricamento` → 403; OPERATOR → 200; senza modulo `sdi` in modalità `blocca` → 404/403 come le altre rotte SDI; `.pdf` → esito `RIFIUTATO` con motivo «tipo di file non ammesso»; `.xml` di 5 MB + 1 → 413; scarico con nome `fattura "1".xml` → `Content-Disposition` senza virgolette non escapate (Review Focus 5); allegato con indice oltre il numero → 404.
  - `GET /scartate` come OPERATOR → 403; come ADMIN elenca l'evento scartato del Task 9.
- [ ] **Step 2: Esegui** `npm run test:postgres -- lettura-fatture-ricevute` e `npx jest dettaglio-html fatture-ricevute.controller` → FAIL.
- [ ] **Step 3: Implementa**.
- [ ] **Step 4: Esegui** → PASS; poi `npx tsc --noEmit -p apps/backend`.
- [ ] **Step 5: Commit** `feat(sdi): API delle fatture ricevute: elenco, dettaglio leggibile, scarico e caricamento (4.5p)`.

---

### Task 12: Pagina «Fatture ricevute»

**Files:**
- Create: `apps/frontend/src/app/features/sdi/fatture-ricevute/{fatture-ricevute.model.ts, fatture-ricevute.service.ts, fatture-ricevute-lista.component.ts, fattura-ricevuta-dettaglio.component.ts, caricamento-fatture-dialog.component.ts}` + `.spec.ts` di ciascuno
- Modify: `apps/frontend/src/app/app.routes.ts` (dopo `sdi/configurazione`, ~riga 280), `apps/frontend/src/app/rotte-moduli.spec.ts` (riga ~42), `apps/frontend/src/app/shared/components/layout.component.ts` (~riga 1352)

**Interfaces:**
- Consumes: il contratto HTTP del Task 11 (i tipi `FatturaRicevutaRiga`, `FatturaRicevutaDettaglio`, `EsitoArchiviazioneFile` si ricopiano in `fatture-ricevute.model.ts`).
- Produces: rotte `sdi/fatture-ricevute` e `sdi/fatture-ricevute/:id`, entrambe `canActivate: [moduloGuard]`, `data: { modulo: 'sdi' }`; voce di menu `{ label: 'Fatture ricevute', route: '/sdi/fatture-ricevute', icon: 'pi pi-inbox', feature: 'sdi' }`.

Comportamento (stile «Libro mastro», come `features/fatturazione/documenti/documenti-lista.component.ts`):
- Lista: tabella con data, cedente, tipo, numero, totale (allineato a destra, `it-IT`), icona canali (provider/caricamento), icona «firmato»; filtri ricerca (debounce 300 ms), tipo documento, intervallo date, origine; paginazione server; riga cliccabile → dettaglio. Pulsante «Carica fatture» visibile solo se `permessiFatturazione(ruolo).prepara` (ADMIN, OPERATOR, SUPER_ADMIN). Per ADMIN un pannello chiudibile «Arrivi scartati» da `GET /fatture-ricevute/scartate`. Una riga fissa sotto il titolo con il testo sulla conservazione del Task 11. Stato vuoto: «Nessuna fattura ricevuta. Caricale dal cassetto fiscale o attiva la ricezione dal provider in Invio SDI».
- Dettaglio: `<iframe sandbox="" [srcdoc]>` col corpo di `GET …/html` (sandbox vuoto: niente script); pulsanti «Scarica originale» e uno per allegato; badge «firma non verificata» se `firmato`.
- Caricamento: `<input type="file" multiple accept=".xml,.p7m,.zip">`; i file partono **uno alla volta**; per ogni file un riquadro con esito: «Archiviata» (n nuove), «Già presente», «Rifiutata: <motivi>»; i file oltre 5 MB (non zip) o 50 MB (zip) si segnalano prima dell'invio.

- [ ] **Step 1: Test Karma**:
  - service: `lista({q:'rossi', pagina:2})` → GET `…/fatture-ricevute?q=rossi&pagina=2`; `carica(file)` → POST multipart con campo `file`.
  - lista: VIEWER non vede «Carica fatture»; OPERATOR sì; ADMIN vede «Arrivi scartati», OPERATOR no; totale formattato `1.234,56 €`.
  - dettaglio: l'iframe ha `sandbox=""` e `srcdoc` col contenuto ricevuto; badge «firma non verificata» presente solo se `firmato`.
  - dialog: tre file → tre POST in sequenza (il secondo parte dopo la risposta del primo); risposta con un `RIFIUTATO` mostra i motivi; un `.xml` di 6 MB non parte e mostra «supera 5 MB».
  - `rotte-moduli.spec.ts`: le due rotte richiedono `sdi`.
- [ ] **Step 2: Esegui** `cd apps/frontend && npx ng test --include='**/fatture-ricevute/**/*.spec.ts' --include='**/rotte-moduli.spec.ts' --watch=false` → FAIL.
- [ ] **Step 3: Implementa** i componenti standalone.
- [ ] **Step 4: Esegui** → PASS; poi `npx ng build` senza errori.
- [ ] **Step 5: Commit** `feat(sdi): pagina Fatture ricevute con caricamento e dettaglio (4.5p)`.

---

### Task 13: E2E sul fake

**Files:**
- Create: `e2e/tests/sdi/fatture-ricevute.spec.ts`
- Create: `e2e/utils/fattura-ricevuta-xml.ts` (stesso XML deterministico di `xmlFatturaRicevutaFake`, costruito qui senza importare dal backend)

**Interfaces:**
- Consumes: id `fake-ric:<cessionario>:<cedente>:<tipo>:<numero>:<data>` (Task 5); webhook firmato come in `e2e/tests/sdi/invio-sdi.spec.ts:271-300`; API del Task 11; selettori `data-testid` del Task 12 (`fr-lista`, `fr-carica`, `fr-esito-<n>`, `fr-riga-<numero>`, `fr-canale-provider`, `fr-canale-caricamento`).

Preparazione via API (azienda ENTERPRISE con modulo `sdi`, P.IVA impostata, configurazione SDI `fake` con segreto noto), azioni sotto prova dalla UI, come lo spec esistente. Si salta senza `DATABASE_URL`.

- [ ] **Step 1: Scrivi i test**:
  - `test('arrivo dal webhook: la fattura compare in elenco con il canale provider')` → POST webhook firmato con `fatturaRicevuta.idProvider = fake-ric:<pivaAzienda>:<pivaFornitore>:TD01:E2E-1:2026-12-01`; attesa (job eventi ogni 30 s, `ATTESA_SERVER`) della riga `fr-riga-E2E-1` con `fr-canale-provider`.
  - `test('caricamento manuale di un xml dalla UI')` → `setInputFiles` di `E2E-2`, esito «Archiviata», riga in elenco con `fr-canale-caricamento`; apertura del dettaglio: l'iframe contiene il numero e la riga sulla conservazione; «Scarica originale» scarica un file con lo stesso contenuto.
  - `test('doppione fra i due canali: nessuna riga in più')` → caricamento manuale di `E2E-1` (già arrivata dal webhook): esito «Già presente», in elenco una sola riga `E2E-1` con entrambi i canali.
  - `test('fattura intestata ad altri: rifiutata con messaggio chiaro')` → XML con cessionario diverso: esito «Rifiutata» con la P.IVA del cessionario nel testo.
  - `test('VIEWER vede l\'elenco ma non il caricamento')`.
- [ ] **Step 2: Esegui** `cd e2e && npx playwright test tests/sdi/fatture-ricevute.spec.ts` con lo stack locale → PASS (lo spec arriva dopo i Task 1-12: si scrive e si fa passare nello stesso task).
- [ ] **Step 3: Esegui** anche `npx playwright test tests/sdi/` per controllare che `invio-sdi.spec.ts` e `percorsi-completi.spec.ts` restino verdi.
- [ ] **Step 4: Commit** `test(e2e): fatture ricevute da webhook e caricamento, doppione fra i canali (4.5p)`.

---

## Verifica finale del branch

- [ ] `cd apps/backend && npm test && npm run test:postgres` → verdi; il catalogo RLS dice 125.
- [ ] `cd apps/frontend && npx ng test --watch=false && npx ng build` → verdi.
- [ ] `cd tools/sdi-fake && node --test` → verde.
- [ ] `git diff origin/master -- . | grep -iE 'w[i]nwaste'` → nessuna riga.
- [ ] `git diff origin/master --stat -- apps/backend/package.json apps/frontend/package.json` → nessuna dipendenza nuova.
- [ ] Le migration del branch sono solo `20261218120000_fatture_ricevute` e non contengono `DROP` né `ALTER … DROP`.

## Seguiti esplicitamente fuori (dallo spec)

Verifica della firma dei p7m; cancellazione da SUPER_ADMIN; conservazione a norma delle passive; legame con FIR, movimenti, costi; adattatore reale Openapi (con la mappatura dei suoi eventi sul ramo `FATTURA_RICEVUTA`).
