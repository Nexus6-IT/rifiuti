# Pianificazione dei giri — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** «Proponi giri» per una data: WasteFlow distribuisce i ritiri PROGRAMMATI fra mezzi e autisti dell'azienda rispettando vicinanza, portata, ADR, fasce e zone, mostra elenco e mappa, l'ufficio corregge e conferma; solo la conferma scrive sui ritiri.

**Architecture:** dominio puro `domain/giri` (haversine dietro la porta `CalcoloDistanze`, assegnazione greedy + nearest-neighbour + 2-opt, valutazione di un'assegnazione modificata), servizi applicativi `application/giri/{coordinate,zone,pianificazione}` con tre moduli Nest propri, controller sotto `/giri` con `@RichiedeModulo('ritiri')`. Coordinate salvate su `sedi_ditte`, calcolate da un job `@Cron` asincrono (centro del comune da seed; Nominatim solo per aziende e solo con kill switch acceso). Frontend Angular: pagina «Pianifica giri» con elenco a colonne (CDK drag-drop) e mappa Leaflet, pagina coordinate, pagina impostazioni (zone e depositi).

**Tech Stack:** NestJS + Prisma + PostgreSQL (RLS ENABLE+FORCE), `@nestjs/schedule`, Angular 17 + PrimeNG 17 + `@angular/cdk` (già presente), Leaflet 1.9.4 (nuovo), Jest/Postgres reale, Karma, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-18-pianificazione-giri-design.md` (approvato da Graziano il 18/12). Le decisioni e i chiarimenti lì scritti non si riaprono.

Base: `origin/master` `3c9fa720`. Branch di lavoro: da creare all'esecuzione (`feat/pianificazione-giri`), dopo la fusione della pila 14 e delle fatture passive.

## Global Constraints

- Migration solo additive: una sola, `20261218130000_pianificazione_giri` (> `20261218120000` delle fatture passive); nessuna colonna esistente cambiata o rimossa.
- Ogni tabella nuova con `tenant_id`: RLS ENABLE + FORCE, policy `isolamento_azienda` e `sola_lettura`, FK composte `(id, tenant_id)`, voce in `prisma-rls.extension.ts`. Catalogo RLS: **125 → 128** (base 125 dopo pila 14 e fatture passive; se una delle due non è ancora fusa, il numero si ricalcola come «base al momento + 3»).
- Tabelle globali senza `tenant_id` (`coordinate_comuni`, `cache_geocodifica`) fuori dal catalogo per costruzione; `cache_geocodifica` non contiene testo di indirizzi, solo l'hash.
- Modulo commerciale: `ritiri` (backend `@RichiedeModulo('ritiri')`, frontend `data: { modulo: 'ritiri' }`).
- Permessi di scrittura (proporre, valutare, confermare, coordinate manuali, zone, depositi): `RUOLI_SCRITTURA_RITIRI` (`SUPER_ADMIN`, `ADMIN`, `OPERATOR`) col ruolo effettivo; lettura di zone e depositi: tutti i ruoli dell'azienda.
- Kill switch `GEOCODIFICA_ESTERNA_ATTIVA`: acceso solo col letterale `true` (trim, minuscole, come `rentri-status.client.ts:29`); assente o altro = spento = solo centro del comune e punti manuali.
- Nominatim: al massimo **1 richiesta al secondo** per processo, `User-Agent: WasteFlow-geocodifica/1.0` (nessun nome, email o dominio di persona), cache su `cache_geocodifica`, timeout 10 s, `countrycodes=it`, URL configurabile `NOMINATIM_URL` (default `https://nominatim.openstreetmap.org/search`).
- **Mai** indirizzi di persone fisiche verso l'esterno: persona fisica = ditta con `partita_iva` NULL o vuota; nel dubbio persona fisica.
- Dipendenze nuove: solo `leaflet@1.9.4` (dependency, licenza BSD-2-Clause, nessuna dipendenza transitiva; è l'ultima stabile: la 2.0 è ancora beta) e `@types/leaflet@1.9.21` (devDependency, solo tipi, pubblicata 10/2025). Versioni esatte, senza `^`.
- CSP del frontend (`apps/frontend/nginx.conf`, `location /`): unico dominio esterno nuovo `https://tile.openstreetmap.org` in `img-src`; nessun altro.
- Mappa: tessere OpenStreetMap con attribuzione `© OpenStreetMap contributors` sempre visibile; nessuna immagine di marker esterna (solo `circleMarker`/`divIcon`).
- Seed coordinate comuni: fonte aperta **Wikidata** (proprietà P635 «codice ISTAT» e P625 «coordinate», licenza **CC0 1.0**), file in repo `apps/backend/prisma/reference-data/coordinate-comuni.csv`, nessuna chiamata a runtime.
- Algoritmo deterministico: stessi dati in qualunque ordine = stessa proposta; ogni ritiro PROGRAMMATO del giorno con trasportatore dell'azienda è in un giro o fra i non assegnati; i ritiri di trasportatori terzi sono elencati a parte.
- Obiettivo dell'euristica: prima **meno mezzi**, poi **meno km**.
- Il nome del gestionale di provenienza dei dati importati non compare in nessuna riga nuova (codice, test, commenti, documenti, commit).
- Testi UI, commenti, messaggi in italiano; termini tecnici in inglese. Commit senza alcuna attribuzione AI.

## Review Focus

1. **Ritiro cambiato fra proposta e conferma** (un altro operatore lo modifica o genera il FIR): 409 e **nessun** ritiro scritto, neppure gli altri del giro. Test in Task 8.
2. **Quantità in litri o unità non convertibile**: il ritiro si pianifica con avviso `QUANTITA_IGNOTA` e conta 0 kg nel carico, mai bloccato. Test in Task 2.
3. **Indirizzo cambiato su una sede con punto MANUALE**: il punto non si tocca, la sede compare «da confermare» nella pagina coordinate. Test in Task 5.
4. **Giorno senza autisti validi** (tutti con patente scaduta, o nessun mezzo attivo): nessun errore, tutti i ritiri fra i non assegnati con motivo `NESSUN_MEZZO_O_AUTISTA`. Test in Task 2.
5. **Comune scritto in modo diverso dal catalogo ISTAT** (maiuscole, apostrofo tipografico `’`, spazi doppi, accento come apostrofo «Citta'»): la sede trova lo stesso il centro del comune. Test in Task 5.

---

## Mappa dei file e onde

| Onda | Task | Area (file posseduti) |
|---|---|---|
| 0 | 1 Modello dati | `prisma/migrations/20261218130000_*`, `schema.prisma`, `rls-catalogo.postgres.spec.ts`, `prisma-rls.extension.ts`, `src/giri/*.module.ts` (scheletri), `app.module.ts` |
| 0 | 2 Dominio dei giri | `src/domain/giri/**` |
| 0 | 4 Mappa Leaflet | `apps/frontend/package.json`, `angular.json`, `nginx.conf`, `features/giri/mappa-giri.*` |
| 1 | 3 Seed coordinate comuni | `prisma/reference-data/coordinate-comuni.csv`, `prisma/build-coordinate-comuni.js`, `application/reference-data/*` |
| 1 | 5 Coordinate delle sedi | `application/giri/coordinate/**`, `infrastructure/geocodifica/**`, `api/giri/coordinate.controller.ts`, `src/giri/giri-coordinate.module.ts` |
| 1 | 6 Origine della pianificazione e mezzi | `application/ritiri/ritiri.service.ts`, `ritiri.tipi.ts`, `infrastructure/persistence/ritiri.repository.ts`, `application/pese/automezzi.service.ts`, DTO di ritiri e automezzi |
| 1 | 7 Zone e depositi | `application/giri/zone/**`, `api/giri/zone.controller.ts`, `src/giri/giri-zone.module.ts` |
| 2 | 8 Proposta, valutazione, conferma | `application/giri/pianificazione/**`, `api/giri/pianificazione.controller.ts`, `src/giri/giri-pianificazione.module.ts` |
| 1 | 9 FE pagina «Pianifica giri» | `features/giri/{giri.model,giri.service,pianificazione-giri.component}.ts` |
| 1 | 10 FE coordinate e impostazioni | `features/giri/{impostazioni-giri.service,coordinate-sedi.component,impostazioni-giri.component}.ts` |
| 2 | 11 FE mezzi, ritiri, rotte, menu | `features/pese/automezzi.component.ts`, `pese.service.ts`, `features/ritiri/ritiri.component.ts`, `ritiri.model.ts`, `app.routes.ts`, `layout.component.ts` |
| 3 | 12 E2E e documentazione | `e2e/tests/ritiri/giri.spec.ts`, `docs/FEATURES.md` §4.8 |

Dipendenze: onda 1 richiede Task 1 fuso (schema e client Prisma); Task 9 e 10 richiedono Task 4; onda 2 richiede Task 2 e 7 (Task 8) e Task 9 e 10 (Task 11); onda 3 richiede tutto. I task di una stessa onda non condividono file: ciascuno registra i propri provider solo nel proprio modulo (`src/giri/giri-*.module.ts`), creato vuoto dal Task 1. Ogni task segue i contratti HTTP scritti qui, così frontend e backend procedono in parallelo.

---

### Task 1: Modello dati (onda 0)

**Files:**
- Create: `apps/backend/prisma/migrations/20261218130000_pianificazione_giri/migration.sql`
- Modify: `apps/backend/prisma/schema.prisma` (modelli `SedeDitta`, `Automezzo`, `Ritiro`, `Trasportatore`; nuovi modelli ed enum sotto)
- Modify: `apps/backend/src/infrastructure/persistence/rls-catalogo.postgres.spec.ts` (da `toBe(125)` a `toBe(128)`, con il commento «126-128 dalla pianificazione dei giri: `zone_giro`, `zone_giro_comuni`, `zone_giro_automezzi`, provate per nome in `application/giri/giri.schema.postgres.spec.ts`»)
- Modify: `apps/backend/src/infrastructure/persistence/prisma-rls.extension.ts` (aggiungi `ZonaGiro`, `ZonaGiroComune`, `ZonaGiroAutomezzo` con commento «Pianificazione dei giri»)
- Create: `apps/backend/src/giri/giri.module.ts`, `giri-coordinate.module.ts`, `giri-zone.module.ts`, `giri-pianificazione.module.ts` (moduli vuoti; `GiriModule` importa gli altri tre)
- Modify: `apps/backend/src/app.module.ts` (importa `GiriModule`)
- Test: `apps/backend/src/application/giri/giri.schema.postgres.spec.ts`

**Interfaces — Produces (schema):**
- enum `origine_coordinate` (`GEOCODIFICA`, `CENTRO_COMUNE`, `MANUALE`) → Prisma `OrigineCoordinate`; enum `origine_pianificazione` (`PROPOSTA`, `MANUALE`) → `OriginePianificazione`.
- `sedi_ditte` + `latitudine numeric(9,6)`, `longitudine numeric(9,6)`, `coordinate_origine origine_coordinate`, `coordinate_aggiornate_il timestamptz(3)`, `coordinate_indirizzo_hash varchar(32)`, `coordinate_da_confermare boolean NOT NULL DEFAULT false`. CHECK `sedi_ditte_coordinate_coerenti`: lat e lon entrambe NULL o entrambe valorizzate; `coordinate_origine` NULL ⇔ lat NULL; lat in [-90, 90], lon in [-180, 180].
- Funzione SQL `indirizzo_sede_hash(via text, civico text, cap text, comune text, provincia text) RETURNS varchar(32) IMMUTABLE` = `md5` di `lower(btrim(x))` uniti con `|` (NULL come stringa vuota).
- `automezzi` + `portata_kg numeric(10,2)` NULL con CHECK `> 0`, `adr boolean NOT NULL DEFAULT false`.
- `ritiri` + `pianificazione_origine origine_pianificazione` NULL.
- `trasportatori` + `deposito_sede_id uuid` NULL, FK `trasportatori_deposito_fkey (deposito_sede_id, ditta_id, tenant_id) → sedi_ditte(id, ditta_id, tenant_id)`.
- Tabella `zone_giro` (`id`, `tenant_id`, `nome varchar(100)`, `giorni_settimana smallint NOT NULL DEFAULT 127` con CHECK 1..127, bit 0 = lunedì … bit 6 = domenica, `versione int DEFAULT 1`, `created_at`, `updated_at`); unico `(tenant_id, lower(nome))`.
- Tabella `zone_giro_comuni` (`zona_id`, `tenant_id`, `codice_istat varchar(6)`); PK `(zona_id, codice_istat)`; unico `(tenant_id, codice_istat)` (un comune sta in al più una zona); FK `(zona_id, tenant_id)` ON DELETE CASCADE.
- Tabella `zone_giro_automezzi` (`zona_id`, `tenant_id`, `automezzo_id`); PK `(zona_id, automezzo_id)`; FK composte verso zona (CASCADE) e automezzo.
- Tabella globale `coordinate_comuni` (`codice_istat varchar(6)` PK, `latitudine numeric(9,6) NOT NULL`, `longitudine numeric(9,6) NOT NULL`, `fonte varchar(30) NOT NULL`, `updated_at`).
- Tabella globale `cache_geocodifica` (`indirizzo_hash varchar(32)` PK, `latitudine`/`longitudine` numeric(9,6) NULL = non trovato, `created_at`).
- Moduli Nest vuoti: `GiriCoordinateModule`, `GiriZoneModule`, `GiriPianificazioneModule`, `GiriModule`.

- [ ] **Step 1: linea di base.** `npm run test:postgres -w apps/backend -- rls-catalogo` verde a 125 (dopo la fusione di pila 14 e fatture passive); `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url $SHADOW` vuoto.
- [ ] **Step 2: test che fallisce** `giri.schema.postgres.spec.ts`, come `continuita.schema.postgres.spec.ts`:
  - `wasteflow_app` senza tenant e con altro tenant legge 0 righe da `zone_giro`, `zone_giro_comuni`, `zone_giro_automezzi`;
  - stesso `codice_istat` in due zone della stessa azienda → `23505`; in due aziende diverse → ammesso;
  - `portata_kg = 0` → `23514`; sede con sola latitudine → `23514`; sede con lat e senza origine → `23514`;
  - `deposito_sede_id` di una sede di un'altra ditta → `23503`;
  - `indirizzo_sede_hash(' Via Roma ','1','00100','ROMA','rm') = indirizzo_sede_hash('via roma','1','00100','roma','RM')`;
  - catalogo: `zone_giro*` hanno `tenant_id`, `coordinate_comuni` e `cache_geocodifica` no;
  - elenco scritto delle tabelle esistenti toccate: solo `sedi_ditte`, `automezzi`, `ritiri`, `trasportatori`, e solo con colonne nuove (confronto delle colonne prima/dopo da `information_schema`).
- [ ] **Step 3:** verifica che fallisca (tabelle assenti).
- [ ] **Step 4:** scrivi migration e `schema.prisma` (commenti `///` come i modelli vicini: CHECK e funzione «solo in migration»), estensione RLS, catalogo 128, moduli vuoti. `ruoli-db.sql`: nessuna voce nuova (le tre tabelle hanno GRANT standard, cancellazione ammessa); verificalo leggendo il ciclo dei GRANT.
- [ ] **Step 5:** `npm run test:postgres -w apps/backend -- giri.schema rls-catalogo` verde; `migrate diff` vuoto; `npm run build -w apps/backend` verde.
- [ ] **Step 6: commit** `feat(giri): modello dati della pianificazione dei giri`.

---

### Task 2: Dominio dei giri (onda 0, senza Postgres)

**Files:**
- Create: `apps/backend/src/domain/giri/{tipi,distanze,quantita,pianifica-giri,valuta-giri,ordina-tappe,index}.ts`
- Test: `apps/backend/src/domain/giri/{distanze,quantita,ordina-tappe,pianifica-giri,valuta-giri}.spec.ts`

**Interfaces — Produces:**

```ts
export interface Punto { lat: number; lon: number }
export type Fascia = 'MATTINA' | 'POMERIGGIO' | null
export interface CalcoloDistanze { km(a: Punto, b: Punto): number }          // porta (OSRM in futuro)
export const distanzeInLineaDAria: CalcoloDistanze                             // haversine, R = 6371.0088 km
export function quantitaInKg(quantita: number, unita: string): number | null  // KG ×1, T ×1000, altro null
export function eRitiroAdr(cerCode: string): boolean                           // termina con '*'
export interface MezzoPianificabile { id: string; targa: string; trasportatoreId: string; portataKg: number | null; adr: boolean; zonePreferite: string[] }
export interface AutistaPianificabile { id: string; etichetta: string; trasportatoreId: string; adrValido: boolean }
export interface BloccoRitiro { motivo: 'MANUALE' | 'FIR'; automezzoId: string | null; autistaId: string | null; ordineGiro: number | null }
export interface RitiroPianificabile { id: string; trasportatoreId: string; punto: Punto | null; kg: number | null; adr: boolean; fascia: Fascia; zonaId: string | null; fuoriGiornoZona: boolean; blocco: BloccoRitiro | null }
export interface InputPianificazione { trasportatori: Array<{ id: string; deposito: Punto | null }>; mezzi: MezzoPianificabile[]; autisti: AutistaPianificabile[]; ritiri: RitiroPianificabile[] }
export type MotivoNonAssegnato = 'COORDINATE_MANCANTI' | 'PORTATA' | 'ADR' | 'NESSUN_MEZZO_O_AUTISTA' | 'BLOCCATO_SENZA_MEZZO'
export type AvvisoTappa = 'FUORI_GIORNO_ZONA' | 'QUANTITA_IGNOTA' | 'MEZZO_NON_PREFERITO_PER_ZONA' | 'ORDINE_BLOCCATO_SPOSTATO'
export type AvvisoGiro = 'PORTATA_SCONOSCIUTA' | 'PORTATA_SUPERATA' | 'DEPOSITO_SENZA_COORDINATE' | 'AUTISTI_DIVERSI_NEI_BLOCCATI' | 'SENZA_AUTISTA'
export interface Tappa { ritiroId: string; ordine: number; bloccata: boolean; avvisi: AvvisoTappa[] }
export interface Giro { automezzoId: string; autistaId: string | null; trasportatoreId: string; tappe: Tappa[]; caricoKg: number; km: number; avvisi: AvvisoGiro[] }
export interface PropostaGiri { giri: Giro[]; nonAssegnati: Array<{ ritiroId: string; motivo: MotivoNonAssegnato }>; kmTotali: number }
export function pianificaGiri(input: InputPianificazione, distanze: CalcoloDistanze): PropostaGiri
export interface Assegnazione { giri: Array<{ automezzoId: string; autistaId: string | null; ritiroIds: string[] }> }   // ordine = ordine dell'array
export type CodiceErroreAssegnazione = 'ADR_MEZZO' | 'ADR_AUTISTA' | 'TRASPORTATORE_DIVERSO' | 'MEZZO_DUPLICATO' | 'AUTISTA_DUPLICATO' | 'RITIRO_DUPLICATO' | 'RITIRO_SCONOSCIUTO' | 'MEZZO_SCONOSCIUTO' | 'AUTISTA_SCONOSCIUTO' | 'AUTISTA_MANCANTE'
export interface ErroreAssegnazione { codice: CodiceErroreAssegnazione; ritiroId?: string; automezzoId?: string; autistaId?: string }
export function valutaGiri(input: InputPianificazione, assegnazione: Assegnazione, distanze: CalcoloDistanze): { proposta: PropostaGiri; errori: ErroreAssegnazione[] }
```

**Algoritmo di `pianificaGiri`** (le scelte che i test non determinano):
1. Ordina ogni elenco in ingresso per `id` (determinismo). Lavora per trasportatore, in ordine di `id`.
2. Ritiri senza `punto` → `COORDINATE_MANCANTI`. Ritiri con `blocco` e `automezzoId` NULL → `BLOCCATO_SENZA_MEZZO`. Ritiri con `blocco` e mezzo → giro di quel mezzo (aperto subito, autista = quello del bloccato con `ordineGiro` minore, poi `id`; se i bloccati hanno autisti diversi, avviso `AUTISTI_DIVERSI_NEI_BLOCCATI`; se nessun bloccato ha autista, prende un autista libero con le regole del punto 4, altrimenti `SENZA_AUTISTA`).
3. Ritiri liberi in ordine: zona (`nome` della zona non serve qui: `zonaId` crescente, senza zona per ultimi), poi ADR prima, poi `kg` decrescente (`null` = 0), poi `id`. Per ciascuno, fra i giri aperti compatibili (mezzo ADR e autista `adrValido` se il ritiro è ADR; `caricoKg + kg ≤ portataKg` o portata NULL) scegli la chiave minima `(giro senza tappe della stessa zona ? 1 : 0, km di inserimento = distanza dal punto più vicino fra deposito e tappe del giro, targa, id)`.
4. Se nessun giro aperto è compatibile, apri un mezzo libero del trasportatore: chiave minima `(mezzo preferito per la zona del ritiro ? 0 : 1, ritiro non ADR e mezzo ADR ? 1 : 0, portata nota ? 0 : 1, -portata, targa, id)`, scartando i mezzi incompatibili; l'autista: libero, `adrValido` se il ritiro è ADR, altrimenti preferisci quelli non ADR; chiave `(adr inutile ? 1 : 0, etichetta, id)`. Senza mezzo compatibile per portata (anche vuoto) → `PORTATA`; senza mezzo o autista ADR → `ADR`; senza mezzo o autista libero → `NESSUN_MEZZO_O_AUTISTA`.
5. Riduzione dei mezzi: ripeti finché cambia qualcosa — prendi i giri senza bloccati in ordine `(numero tappe, targa)` e prova a reinserire **tutte** le tappe di uno negli altri giri col criterio del punto 3; se tutte entrano, il giro sparisce e il mezzo e l'autista tornano liberi.
6. Ordine delle tappe (`ordina-tappe.ts`): segmenti MATTINA, senza fascia, POMERIGGIO; ogni segmento nearest-neighbour dal punto finale del segmento precedente (il primo dal deposito; parità per `id`), poi 2-opt sul segmento con estremi fissi finché un'inversione migliora di più di `1e-9` km (scansione `i < j` crescente, prima miglioria applicata). Senza deposito: avviso `DEPOSITO_SENZA_COORDINATE` e partenza dalla tappa con `(lat, lon, id)` minimo.
7. Bloccati con `ordineGiro`: dopo l'ordinamento si inseriscono alla posizione `ordineGiro` (crescente, parità per `id`), limitata alla lunghezza del giro; se limitata, avviso `ORDINE_BLOCCATO_SPOSTATO`. Le tappe si numerano 1..n.
8. `km` = deposito → tappe → deposito (senza deposito: solo fra tappe); `kmTotali` = somma, arrotondamenti solo in uscita (1 decimale). Avvisi: `QUANTITA_IGNOTA` se `kg` NULL; `FUORI_GIORNO_ZONA` se `fuoriGiornoZona`; `MEZZO_NON_PREFERITO_PER_ZONA` se il mezzo ha preferenze e la zona del ritiro non c'è; `PORTATA_SCONOSCIUTA` se il mezzo non ha portata; `PORTATA_SUPERATA` se il carico supera la portata (succede solo coi bloccati o in `valutaGiri`).

**`valutaGiri`**: non riordina; calcola carico, km e avvisi dell'assegnazione così com'è; restituisce `errori` per ADR (bloccanti), mezzo o autista ripetuto, ritiro ripetuto o sconosciuto, trasportatore diverso, giro con tappe non bloccate senza autista (`AUTISTA_MANCANTE`); i ritiri pianificabili assenti dall'assegnazione finiscono fra i non assegnati con il motivo che `pianificaGiri` darebbe, oppure `NESSUN_MEZZO_O_AUTISTA`. La portata superata è un avviso, mai un errore.

- [ ] **Step 1: test che falliscono** (`describe` per file; valori esatti):
  - `distanze.spec`: Roma (41.9028, 12.4964) – Milano (45.4642, 9.19) = 477 ± 1 km; stessa coppia simmetrica; punto con sé stesso = 0.
  - `quantita.spec`: `quantitaInKg(2,'T') === 2000`, `('kg')` e `('KG')` → stesso valore, `('LITRI')` → `null`, `('M3')` → `null`; `eRitiroAdr('13 02 05*') === true`, `('20 03 01') === false`.
  - `ordina-tappe.spec`: quattro punti su una retta in ordine casuale → visitati in ordine di distanza dal deposito; percorso con incrocio → 2-opt lo scioglie (km minore del solo nearest-neighbour); una MATTINA lontana viene prima di una POMERIGGIO vicina.
  - `pianifica-giri.spec`:
    - `portata`: due ritiri da 800 kg, mezzi da 1000 kg → due giri; ritiro da 1500 kg con soli mezzi da 1000 → non assegnato `PORTATA`; mezzo senza portata → accetta, avviso `PORTATA_SCONOSCIUTA`.
    - `adr`: ritiro `*` con mezzo ADR e autista con `adrValido=false` → `ADR`; con autista valido → assegnato al mezzo ADR; ritiro non ADR con un mezzo ADR e uno no, entrambi liberi → va sul mezzo non ADR.
    - `meno mezzi prima`: tre ritiri leggeri vicini, tre mezzi e tre autisti → un solo giro.
    - `zone`: due zone, un mezzo preferito per ciascuna, due ritiri per zona che non stanno su un solo mezzo → ogni mezzo prende la sua zona; `fuoriGiornoZona=true` → avviso, ritiro comunque assegnato.
    - `bloccati`: ritiro MANUALE sul mezzo B con `ordineGiro=2` → resta su B in posizione 2; MANUALE senza mezzo → `BLOCCATO_SENZA_MEZZO`; blocco `FIR` trattato uguale.
    - `non assegnati`: nessun autista → tutti `NESSUN_MEZZO_O_AUTISTA` (Review Focus 4); `punto` NULL → `COORDINATE_MANCANTI`; somma `giri.tappe + nonAssegnati` = numero dei ritiri in ingresso (proprietà su 50 input generati con seme fisso).
    - `quantità ignota`: `kg=null` → assegnato con `QUANTITA_IGNOTA`, carico invariato (Review Focus 2).
    - `trasportatori`: un ritiro non va mai su un mezzo di un altro trasportatore.
    - `determinismo`: stesso input mescolato 20 volte (seme fisso) → `JSON.stringify` identico.
  - `valuta-giri.spec`: ritiro ADR spostato su mezzo non ADR → errore `ADR_MEZZO`; carico oltre portata → nessun errore, avviso `PORTATA_SUPERATA`; stesso ritiro in due giri → `RITIRO_DUPLICATO`; ritiro omesso → fra i non assegnati.
- [ ] **Step 2:** `npx jest -w apps/backend src/domain/giri` → FAIL (moduli assenti).
- [ ] **Step 3:** implementa i file (funzioni pure, nessun import da Nest o Prisma).
- [ ] **Step 4:** stesso comando → PASS; `npm run lint -w apps/backend` pulito.
- [ ] **Step 5: commit** `feat(giri): dominio della pianificazione (assegnazione, ordine, valutazione)`.

---

### Task 3: Seed delle coordinate dei comuni (onda 1)

**Files:**
- Create: `apps/backend/prisma/build-coordinate-comuni.js` (script una tantum, come `build-ateco.js`), `apps/backend/prisma/reference-data/coordinate-comuni.csv` (`code;lat;lon`, intestazione, 6 decimali), `apps/backend/prisma/reference-data/LICENZE.md` solo se non esiste già un file di licenze dei dati (altrimenti aggiungi la riga lì)
- Modify: `apps/backend/src/application/reference-data/reference-data.config.ts` (dataset `coordinateComuni: src('REFDATA_COORDINATE_COMUNI_URL', 'coordinate-comuni.csv')`), `reference-data-seeder.service.ts` (`seedCoordinateComuni()`, nel `seedIfEmpty` **dopo** i comuni, in `counts()`), `reference-data.service.ts` se espone i conteggi
- Test: `reference-data-seeder.service.spec.ts` (casi nuovi), `apps/backend/src/application/reference-data/coordinate-comuni.csv.spec.ts`

**Interfaces — Produces:** righe in `coordinate_comuni` con `fonte = 'wikidata-cc0'`; `ReferenceDataSeederService.seedCoordinateComuni(): Promise<number>`.

- [ ] **Step 1: test che falliscono.** `coordinate-comuni.csv.spec.ts` legge i due CSV del repo: ogni `code` delle coordinate esiste in `comuni.csv`; nessun codice ripetuto; lat in [35.4, 47.1] e lon in [6.6, 18.6]; copertura ≥ 99% dei codici di `comuni.csv`. Nello spec del seeder: tabella vuota → upsert di tutte le righe con `fonte='wikidata-cc0'`; tabella piena → nessuna scrittura; riga con lat non numerica → scartata e contata nel log, le altre caricate.
- [ ] **Step 2:** verifica FAIL.
- [ ] **Step 3:** script: query SPARQL a `query.wikidata.org` (`?item wdt:P635 ?istat; wdt:P625 ?coord`), codici a 6 cifre, per i codici con più coordinate la prima in ordine di `item`; stampa i codici di `comuni.csv` mancanti. In testa allo script e nel file licenze: fonte, data di estrazione, licenza CC0 1.0. Esegui lo script, committa il CSV. Se la copertura è sotto il 99%, fermati e segnalalo (non inventare coordinate).
- [ ] **Step 4:** seeder; `npx jest -w apps/backend reference-data coordinate-comuni` → PASS.
- [ ] **Step 5: commit** `feat(giri): coordinate dei comuni da Wikidata (CC0) come dato di riferimento`.

---

### Task 4: Mappa Leaflet (onda 0, solo frontend)

**Files:**
- Modify: `apps/frontend/package.json` (`"leaflet": "1.9.4"`, dev `"@types/leaflet": "1.9.21"`), lockfile della radice
- Modify: `apps/frontend/angular.json` (`"../../node_modules/leaflet/dist/leaflet.css"` negli `styles` di build e test)
- Modify: `apps/frontend/nginx.conf` (solo `location /`)
- Create: `apps/frontend/src/app/features/giri/mappa-giri.tipi.ts`, `mappa-giri.component.ts`, `leaflet.token.ts`
- Test: `apps/frontend/src/app/features/giri/mappa-giri.component.spec.ts`

**Interfaces — Produces:**

```ts
export interface PuntoMappa { id: string; lat: number; lon: number; etichetta: string; numero?: number }
export interface LineaMappa { id: string; colore: string; punti: PuntoMappa[]; deposito: PuntoMappa | null }
export const LEAFLET = new InjectionToken<typeof import('leaflet')>('LEAFLET')   // default: il modulo reale; nei test un finto
// <app-mappa-giri [linee]="LineaMappa[]" [puntiSciolti]="PuntoMappa[]" [spostabile]="boolean" [altezza]="'420px'"
//   (puntoSelezionato)="string /* id */" (puntoSpostato)="{ id: string; lat: number; lon: number }">
export const COLORI_GIRI: readonly string[]   // 8 colori distinguibili, contrasto ≥ 3:1 sul fondo chiaro e scuro
```

- [ ] **Step 1: test che fallisce** con Leaflet simulato via `LEAFLET` (spy su `map`, `tileLayer`, `circleMarker`, `marker`, `divIcon`, `polyline`): `tileLayer` chiamato con `https://tile.openstreetmap.org/{z}/{x}/{y}.png` e `attribution` contenente `© OpenStreetMap contributors`; una linea con 3 punti → 3 marker numerati 1..3 col colore della linea e una `polyline` deposito→1→2→3→deposito; deposito disegnato con stile distinto; clic su un marker emette `puntoSelezionato` con l'id; con `spostabile=true` il `dragend` emette `puntoSpostato`; `ngOnDestroy` chiama `remove()`; nessun URL di immagine esterna passato a Leaflet.
- [ ] **Step 2:** `npm run test -w apps/frontend -- --include='**/mappa-giri.component.spec.ts'` → FAIL.
- [ ] **Step 3:** installa le due versioni esatte (`npm install -w apps/frontend leaflet@1.9.4 && npm install -D -w apps/frontend @types/leaflet@1.9.21`), componente standalone `OnPush`, mappa creata in `ngAfterViewInit`, ridisegno su `ngOnChanges`, `fitBounds` su tutti i punti.
- [ ] **Step 4: CSP.** In `location /` sostituisci `img-src 'self' data: https:` con `img-src 'self' data: https://tile.openstreetmap.org` **solo se** `grep -rn "https://" apps/frontend/src --include=*.html --include=*.ts` non trova altre immagini esterne; altrimenti lascia `https:` e aggiungi comunque il dominio esplicito (scrivilo nel commit). `/campo/` e il worker non cambiano. Verifica: `docker run --rm -v $PWD/apps/frontend/nginx.conf:/etc/nginx/conf.d/default.conf:ro nginx:1.27-alpine nginx -t` (o il controllo già usato in CI per questo file).
- [ ] **Step 5:** test → PASS; `npm run build -w apps/frontend` verde, aumento del bundle iniziale nullo (Leaflet solo nel chunk lazy della pagina: verifica nel report di build).
- [ ] **Step 6: commit** `feat(giri): componente mappa con Leaflet 1.9.4 e tessere OpenStreetMap`.

---

### Task 5: Coordinate delle sedi (onda 1)

**Files:**
- Create: `apps/backend/src/application/giri/coordinate/{geocodifica.porta,comune-normalizzato,coordinate-sedi.repository,calcolo-coordinate.service,coordinate-sedi.service,coordinate.tipi}.ts`
- Create: `apps/backend/src/infrastructure/geocodifica/nominatim.adapter.ts`, `limitatore-un-secondo.ts`
- Create: `apps/backend/src/api/giri/coordinate.controller.ts`, `apps/backend/src/api/giri/dto/coordinate.dto.ts`
- Modify: `apps/backend/src/giri/giri-coordinate.module.ts`
- Test: `comune-normalizzato.spec.ts`, `limitatore-un-secondo.spec.ts`, `nominatim.adapter.spec.ts`, `calcolo-coordinate.postgres.spec.ts`, `coordinate.controller.http.spec.ts`

**Interfaces — Produces:**

```ts
export const GEOCODIFICA = Symbol('GEOCODIFICA')
export interface IndirizzoAzienda { via: string; civico: string; cap: string; comune: string; provincia: string }
export interface GeocodificaPorta { geocodifica(i: IndirizzoAzienda): Promise<Punto | null> }   // null = non trovato; eccezione = errore di rete
export function normalizzaComune(nome: string): string   // minuscole, NFD senza diacritici, ’ ` ' tolti, trattini come spazi, spazi singoli e trim
export function geocodificaEsternaAttiva(env: NodeJS.ProcessEnv): boolean
// CalcoloCoordinateService
calcolaPendenti(limite = 30): Promise<{ elaborate: number; geocodificate: number; centroComune: number; mancanti: number; daConfermare: number }>  // @Cron ogni minuto, mai due giri sovrapposti
// API (tutte @RichiedeModulo('ritiri'); scrittura con RUOLI_SCRITTURA_RITIRI)
GET  /giri/coordinate?filtro=da-sistemare|tutte  → { sedi: Array<{ sedeId, dittaId, ragioneSociale, denominazione, indirizzo, comune, provincia, latitudine: number|null, longitudine: number|null, origine: 'GEOCODIFICA'|'CENTRO_COMUNE'|'MANUALE'|null, daConfermare: boolean, personaFisica: boolean }> }
PUT  /giri/coordinate/:sedeId  { latitudine: number, longitudine: number } → sede (origine MANUALE, hash dell'indirizzo attuale, daConfermare=false)
POST /giri/coordinate/:sedeId/ricalcola → sede (azzera origine, lat, lon e hash: il prossimo giro del job la ricalcola)
```

`da-sistemare` = origine `CENTRO_COMUNE`, coordinate mancanti, o `daConfermare`. Solo sedi attive di ditte usate come produttore.

Regole del job (client `PrismaSistemaService`, una transazione per sede, contesto azienda per la scrittura): seleziona le sedi attive dove `coordinate_indirizzo_hash IS DISTINCT FROM indirizzo_sede_hash(...)`, ordine `(updated_at, id)`, `limite`.
- origine `MANUALE` → solo `coordinate_da_confermare = true` (il punto non cambia);
- persona fisica (P.IVA NULL o vuota) o kill switch spento → centro del comune;
- azienda e kill switch acceso → `cache_geocodifica` per hash; se assente, porta `GEOCODIFICA` e scrittura in cache anche del «non trovato»; non trovato o errore → centro del comune (l'errore non va in cache);
- centro del comune: `istat_comuni` con `normalizzaComune(name) = normalizzaComune(sede.comune)` e `provincia_sigla = upper(sede.provincia)`, poi `coordinate_comuni`; nessuna corrispondenza → lat/lon/origine NULL (coordinate mancanti);
- sempre: `coordinate_indirizzo_hash` = hash attuale, `coordinate_aggiornate_il = now()`.

Adapter Nominatim: `GET {NOMINATIM_URL}?format=jsonv2&limit=1&countrycodes=it&street={civico} {via}&postalcode&city&county={provincia}`; header `User-Agent: WasteFlow-geocodifica/1.0`, nessun altro header identificativo; `AbortSignal.timeout(10000)`; ogni chiamata passa dal limitatore (catena di promise, ≥ 1000 ms fra l'inizio di due richieste).

- [ ] **Step 1: test che falliscono.**
  - `comune-normalizzato.spec`: `"Sant’Agata  di Puglia"`, `"SANT'AGATA DI PUGLIA"` → uguali; `"Citta' di Castello"` e `"Città di Castello"` → uguali (Review Focus 5).
  - `limitatore-un-secondo.spec` (timer finti): tre chiamate subito → partono a 0, 1000, 2000 ms.
  - `nominatim.adapter.spec` (`fetch` simulato): URL e parametri esatti; `User-Agent` esatto; risposta `[]` → `null`; 500 → eccezione.
  - `calcolo-coordinate.postgres.spec` (Postgres reale, porta finta che conta le chiamate):
    - ditta senza P.IVA, kill switch acceso → porta **mai** chiamata, origine `CENTRO_COMUNE`;
    - kill switch assente → porta mai chiamata;
    - azienda, kill switch `true` → `GEOCODIFICA`; seconda sede con stesso indirizzo in un'altra azienda → cache, porta chiamata una volta sola; `cache_geocodifica` non ha colonne di testo oltre all'hash;
    - porta che lancia → `CENTRO_COMUNE`, nessuna riga in cache;
    - comune assente da `istat_comuni` → coordinate mancanti, e un secondo `calcolaPendenti` non la rielabora;
    - sede `MANUALE`, cambio di via → punto invariato, `daConfermare=true` (Review Focus 3); `ricalcola` → al giro dopo torna `CENTRO_COMUNE`/`GEOCODIFICA`;
    - salvare una sede (`DitteService.aggiornaSede`) non attende né chiama il job.
  - `coordinate.controller.http.spec`: VIEWER → 403 su PUT; OPERATOR → 200; lat fuori da [-90, 90] → 400; sede di un'altra azienda → 404; modulo `ritiri` spento → 403.
- [ ] **Step 2:** verifica FAIL.
- [ ] **Step 3:** implementa; registra provider e controller solo in `giri-coordinate.module.ts` (`ScheduleModule.forRoot()` è già in `app.module.ts`: non modificarlo).
- [ ] **Step 4:** `npx jest -w apps/backend src/application/giri/coordinate src/infrastructure/geocodifica src/api/giri/coordinate` e `npm run test:postgres -w apps/backend -- calcolo-coordinate` → PASS.
- [ ] **Step 5: commit** `feat(giri): coordinate delle unità locali (centro del comune, Nominatim con kill switch, punto manuale)`.

---

### Task 6: Origine della pianificazione e dati dei mezzi (onda 1)

**Files:**
- Modify: `apps/backend/src/application/ritiri/ritiri.service.ts` (`crea`, `modifica`, `riprogramma`), `ritiri.tipi.ts` (`RitiroVista.pianificazioneOrigine`), `apps/backend/src/infrastructure/persistence/ritiri.repository.ts` (`SELECT_VISTA`, `comeVista`, `aggiornaDati`/`inserisci`/`impostaStato` con il nuovo campo)
- Modify: `apps/backend/src/application/pese/automezzi.service.ts` (+ tipi/DTO di automezzi in `api/pese/dto`): `portataKg: number | null`, `adr: boolean`
- Test: `ritiri.service.postgres.spec.ts` (casi nuovi), `automezzi` spec esistente (casi nuovi)

**Interfaces — Produces:** `RitiroVista.pianificazioneOrigine: 'PROPOSTA' | 'MANUALE' | null`; `AutomezzoVista.portataKg: number | null`, `AutomezzoVista.adr: boolean`; `DatiAutomezzo.portataKg?: number | null` (> 0, max 2 decimali), `DatiAutomezzo.adr?: boolean` (default `false`).

Regole: `crea` scrive `MANUALE` se almeno uno fra `automezzoId`, `autistaId`, `ordineGiro` è valorizzato, altrimenti NULL; `modifica` scrive `MANUALE` se uno dei tre cambia rispetto alla vista letta sotto lock, altrimenti lascia il valore; `riprogramma` scrive `MANUALE` se uno dei tre è valorizzato sul ritiro. Nessun altro flusso cambia la colonna (la conferma della proposta è del Task 8).

- [ ] **Step 1: test che falliscono** (Postgres): crea senza mezzo → NULL; crea con `ordineGiro` → `MANUALE`; ritiro `PROPOSTA` modificato solo nelle note interne → resta `PROPOSTA`; stesso ritiro con autista cambiato → `MANUALE`; riprogramma di un non eseguito con mezzo → `MANUALE`; la vista espone il campo. Automezzi: portata `0` → 400 col messaggio «La portata deve essere maggiore di zero.»; `adr` assente → `false`; il valore torna nella vista.
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** `npm run test:postgres -w apps/backend -- ritiri.service automezzi` → PASS, e gli spec esistenti di ritiri e pese restano verdi.
- [ ] **Step 5: commit** `feat(giri): origine della pianificazione sui ritiri, portata e ADR sui mezzi`.

---

### Task 7: Zone e depositi (onda 1)

**Files:**
- Create: `apps/backend/src/application/giri/zone/{zone.service,zone.input,depositi.service,zone.tipi}.ts`, `apps/backend/src/api/giri/{zone.controller.ts,dto/zone.dto.ts}`
- Modify: `apps/backend/src/giri/giri-zone.module.ts`
- Test: `zone.input.spec.ts`, `zone.service.postgres.spec.ts`, `depositi.service.postgres.spec.ts`, `zone.controller.http.spec.ts`

**Interfaces — Produces (HTTP, consumati dai Task 8 e 10):**

```ts
interface ZonaVista { id: string; nome: string; giorni: number[] /* 1=lun … 7=dom */; comuni: Array<{ codiceIstat: string; nome: string; provincia: string }>; automezziPreferiti: Array<{ id: string; targa: string }>; versione: number }
GET    /giri/zone → { zone: ZonaVista[] }                      // ordine per nome
POST   /giri/zone { nome, giorni, codiciIstat, automezziIds } → ZonaVista
PUT    /giri/zone/:id { ...come POST, versione } → ZonaVista  // 409 ZONA_MODIFICATA se versione diversa
DELETE /giri/zone/:id → 204
interface DepositoVista { trasportatoreId: string; ragioneSociale: string; sedeId: string; indirizzo: string; predefinito: boolean /* true = nessuna scelta, si usa la sede principale */; sediDisponibili: Array<{ id: string; etichetta: string }> }
GET /giri/depositi → { depositi: DepositoVista[] }            // solo trasportatori dell'azienda (vedi sotto)
PUT /giri/depositi/:trasportatoreId { sedeId: string | null } → DepositoVista
// funzione condivisa, usata anche dal Task 8:
export async function trasportatoriDellAzienda(tx: Tx, tenantId: string): Promise<Array<{ id: string; principale: boolean; depositoSedeId: string }>>
```

«Trasportatori dell'azienda» = trasportatori con almeno un automezzo attivo, più il **principale** = il trasportatore la cui ditta ha `partita_iva` uguale a quella del tenant (se più d'uno, `id` minore), a cui vanno mezzi e autisti senza trasportatore. Deposito = `deposito_sede_id`, altrimenti la sede principale della ditta del trasportatore. La funzione sta in `application/giri/zone/trasportatori-azienda.ts` (file del Task 7, importato dal Task 8).

- [ ] **Step 1: test che falliscono.** Input: nome vuoto → «Indica il nome della zona.»; `giorni` vuoto o fuori 1..7 → 400; codice ISTAT inesistente → 400; comune già in un'altra zona → 409 con il nome della zona che lo contiene; mezzo di un'altra azienda → 400. Postgres: RLS (un'azienda non vede le zone dell'altra); `giorni [1,3,5]` ↔ `giorni_settimana = 21`; versione vecchia → 409; DELETE cancella comuni e mezzi preferiti. Depositi: sede di un'altra ditta → 400; `null` → torna alla sede principale con `predefinito=true`; trasportatore senza mezzi e non principale → non compare. HTTP: VIEWER legge, non scrive.
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** test → PASS.
- [ ] **Step 5: commit** `feat(giri): zone con giorni e mezzi preferiti, deposito per trasportatore`.

---

### Task 8: Proposta, valutazione e conferma (onda 2, dopo Task 2 e 7)

**Files:**
- Create: `apps/backend/src/application/giri/pianificazione/{carica-input.repository,pianificazione-giri.service,conferma-giri.service,pianificazione.tipi,errori-pianificazione}.ts`
- Create: `apps/backend/src/api/giri/{pianificazione.controller.ts,dto/pianificazione.dto.ts}`
- Modify: `apps/backend/src/giri/giri-pianificazione.module.ts` (importa `GiriZoneModule` per `trasportatori-azienda`, `CampoModule` per `NOTIFICA_GIRO` come fa `RitiriModule`)
- Test: `carica-input.postgres.spec.ts`, `conferma-giri.postgres.spec.ts`, `pianificazione.controller.http.spec.ts`

**Interfaces — Consumes:** Task 2 (`pianificaGiri`, `valutaGiri`, `distanzeInLineaDAria`, `quantitaInKg`, `eRitiroAdr`); Task 7 (`trasportatoriDellAzienda`); colonne del Task 1.

**Interfaces — Produces (HTTP, consumati dal Task 9):**

```ts
interface RichiestaProposta { data: string /* YYYY-MM-DD */; sbloccati?: string[]; autistiEsclusi?: string[] }
interface TappaVista { ritiroId: string; versione: number; ordine: number; bloccata: boolean; motivoBlocco: 'MANUALE' | 'FIR' | null; avvisi: AvvisoTappa[];
  produttore: string; sede: string /* denominazione o via e civico */; comune: string; cerCode: string; descrizione: string; quantita: number; unita: string; kg: number | null; adr: boolean; fascia: Fascia;
  latitudine: number; longitudine: number }
interface GiroVista { automezzo: { id: string; targa: string; portataKg: number | null; adr: boolean }; autista: { id: string; etichetta: string } | null; trasportatoreId: string; tappe: TappaVista[]; caricoKg: number; km: number; avvisi: AvvisoGiro[] }
interface PropostaGiriVista { data: string; giri: GiroVista[];
  nonAssegnati: Array<Omit<TappaVista, 'ordine' | 'latitudine' | 'longitudine'> & { motivo: MotivoNonAssegnato; latitudine: number | null; longitudine: number | null }>;
  ritiriTerzi: Array<{ ritiroId: string; trasportatore: string; produttore: string; comune: string }>;
  depositi: Array<{ trasportatoreId: string; etichetta: string; latitudine: number | null; longitudine: number | null }>;
  mezziDisponibili: Array<{ id: string; targa: string; trasportatoreId: string; portataKg: number | null; adr: boolean }>;
  autistiDisponibili: Array<{ id: string; etichetta: string; trasportatoreId: string; adrValido: boolean }>;
  kmTotali: number; errori: ErroreAssegnazione[] /* sempre [] in proposta */ }
POST /giri/proposta  RichiestaProposta → PropostaGiriVista
POST /giri/valuta    RichiestaProposta & { giri: Array<{ automezzoId: string; autistaId: string | null; ritiroIds: string[] }> } → PropostaGiriVista
POST /giri/conferma  { data: string; sbloccati?: string[]; giri: Array<{ automezzoId: string; autistaId: string | null; tappe: Array<{ ritiroId: string; versione: number }> }>; nonAssegnati: Array<{ ritiroId: string; versione: number }> } → { aggiornati: number }
```

Caricamento (`carica-input.repository`, dentro `nelContestoTenant`): ritiri `PROGRAMMATO` con `data_prevista = data`; trasportatore dell'azienda → pianificabili, altrimenti `ritiriTerzi`; punto dalla sede del produttore; `zonaId` dal comune della sede (stessa normalizzazione del Task 5) in `zone_giro_comuni`; `fuoriGiornoZona` col giorno ISO della data calcolato sulla stringa (UTC, mai l'ora locale); blocco `FIR` se c'è un FIR non annullato, `MANUALE` se `pianificazione_origine = 'MANUALE'` e il ritiro non è in `sbloccati`; mezzi attivi (senza trasportatore → del principale); autisti attivi, non in `autistiEsclusi`, `patente_scadenza` NULL o ≥ data, `adrValido = adr_scadenza > data`.

Conferma (`conferma-giri.service`), una sola transazione:
1. ricarica l'input e chiama `valutaGiri` sull'assegnazione inviata; errori → 400 `PIANIFICAZIONE_NON_VALIDA` con i messaggi italiani (nessuna scrittura);
2. `SELECT … FOR UPDATE` di tutti i ritiri inviati **in ordine di id**; ogni `versione` diversa, stato non `PROGRAMMATO`, data diversa o FIR attivo → 409 `RITIRO_MODIFICATO` (o `RITIRO_CON_FIR`) e rollback di tutto;
3. ritiri in `giri`: `automezzo_id`, `autista_id`, `ordine_giro` = posizione 1..n, `pianificazione_origine = 'PROPOSTA'`, `versione + 1`; i bloccati non sbloccati presenti nel payload si saltano (non si riscrivono);
4. ritiri in `nonAssegnati` con origine NULL o `PROPOSTA` o sbloccati: `automezzo_id`, `autista_id`, `ordine_giro` a NULL, origine NULL, `versione + 1`; i `MANUALE` non sbloccati restano intatti;
5. dopo il commit, avviso push agli autisti vecchi e nuovi dei ritiri cambiati, solo se la data è nella finestra del giro (`dataNellaFinestraGiro`, come `RitiriService.avvisaGiro`).

- [ ] **Step 1: test che falliscono.**
  - `carica-input.postgres.spec`: ritiro di trasportatore terzo → in `ritiriTerzi`, non nel dominio; mezzo senza trasportatore → del principale; autista con patente scaduta il giorno prima → escluso, scadenza uguale alla data → incluso; ADR in scadenza il giorno stesso → `adrValido=false`; ritiro `MANUALE` in `sbloccati` → senza blocco; ritiro con FIR attivo → blocco `FIR`; zona con `giorni_settimana` solo lunedì e data domenica 2026-12-20 → `fuoriGiornoZona=true`; RLS: dati di un'altra azienda mai caricati.
  - `conferma-giri.postgres.spec`: conferma valida → colonne scritte, `PROPOSTA`, versione +1; versione vecchia su **un** ritiro → 409 e **nessuno** dei ritiri cambiato (Review Focus 1); FIR generato fra proposta e conferma → 409 `RITIRO_CON_FIR`; ritiro ADR su mezzo non ADR → 400, nulla scritto; ritiro `MANUALE` non sbloccato fra i non assegnati → intatto; sbloccato → azzerato; due conferme concorrenti sugli stessi ritiri → una 200 e una 409; dopo la conferma la distinta (`StampaRitiriService`) riporta l'ordine confermato.
  - `pianificazione.controller.http.spec`: VIEWER → 403 su tutte e tre; OPERATOR → 200; `data` non valida → 400; id non UUID in `ritiroIds` → 400; modulo `ritiri` spento → 403.
- [ ] **Step 2:** FAIL. **Step 3:** implementa (errori mappati come `api/ritiri/errori-http.ts`). **Step 4:** `npm run test:postgres -w apps/backend -- carica-input conferma-giri` e `npx jest -w apps/backend src/api/giri/pianificazione` → PASS.
- [ ] **Step 5: commit** `feat(giri): proposta, valutazione e conferma dei giri con lock ottimistico`.

---

### Task 9: Pagina «Pianifica giri» (onda 1, frontend, dopo Task 4)

**Files:**
- Create: `apps/frontend/src/app/features/giri/{giri.model,giri.service,pianificazione-giri.component}.ts`
- Test: `giri.service.spec.ts`, `pianificazione-giri.component.spec.ts`

**Interfaces — Consumes:** contratti HTTP del Task 8 (tipi ricopiati in `giri.model.ts`), `MappaGiriComponent`, `LEAFLET`, `COLORI_GIRI` (Task 4). **Produces:** `PianificazioneGiriComponent` (standalone, selettore `app-pianificazione-giri`) per la rotta `ritiri/giri` del Task 11.

Comportamento (stile «Libro mastro» delle pagine ritiri, `ritiri-stili.ts`): selettore della data (default domani), pulsante «Proponi giri»; colonne una per giro (targa, autista con select fra `autistiDisponibili` dello stesso trasportatore, carico/portata, km, avvisi) con le tappe numerate; colonna «Non assegnati» con il motivo in chiaro; riquadro «Ritiri di altri trasportatori»; mappa accanto (un colore per giro, `COLORI_GIRI[i % 8]`). Correzioni: trascinare una tappa fra colonne (CDK `cdkDropListGroup`, già dipendenza) o, da tastiera, menu «Sposta in…» e frecce su/giù; «Sblocca» su una tappa bloccata (rilancia la proposta con l'id in `sbloccati`); «Escludi autista»; ogni correzione chiama `/giri/valuta` e ridisegna. «Conferma giri» disabilitato se `errori` non è vuoto; su 409 messaggio «Alcuni ritiri sono cambiati nel frattempo: ripropongo i giri.» e nuova proposta. Clic su un punto della mappa → evidenzia la tappa e apre il dettaglio del ritiro (riusa `RitiroDialogComponent` in sola lettura se lo consente, altrimenti un pannello con i campi della tappa). Testi dei motivi: `COORDINATE_MANCANTI` «Unità locale senza coordinate», `PORTATA` «Supera la portata di ogni mezzo», `ADR` «Nessun mezzo o autista ADR disponibile», `NESSUN_MEZZO_O_AUTISTA` «Nessun mezzo o autista libero», `BLOCCATO_SENZA_MEZZO` «Bloccato a mano senza mezzo».

- [ ] **Step 1: test che falliscono** (HttpTestingController, Leaflet finto via `LEAFLET`): «Proponi» invia `POST /api/giri/proposta` con la data; rende N colonne e N linee sulla mappa; spostare una tappa (chiamata al metodo pubblico `sposta(ritiroId, automezzoId, indice)`) invia `/giri/valuta` con l'assegnazione aggiornata; errore `ADR_MEZZO` nella risposta → pulsante di conferma disabilitato e messaggio sulla tappa; conferma invia le `versione` delle tappe; risposta 409 → nuova `POST /giri/proposta`; avviso `PORTATA_SUPERATA` visibile sulla colonna; non assegnati con testo del motivo; colonna navigabile da tastiera (menu «Sposta in…» presente con `aria-label`).
- [ ] **Step 2:** `npm run test -w apps/frontend -- --include='**/features/giri/{giri.service,pianificazione-giri.component}.spec.ts'` → FAIL. **Step 3:** implementa. **Step 4:** → PASS; `npm run lint -w apps/frontend` pulito.
- [ ] **Step 5: commit** `feat(giri): pagina Pianifica giri con anteprima modificabile e mappa`.

---

### Task 10: Pagine coordinate e impostazioni dei giri (onda 1, frontend, dopo Task 4)

**Files:**
- Create: `apps/frontend/src/app/features/giri/{impostazioni-giri.service,coordinate-sedi.component,impostazioni-giri.component}.ts`
- Test: i rispettivi `.spec.ts`

**Interfaces — Consumes:** HTTP dei Task 5 e 7; `MappaGiriComponent` con `spostabile=true`. **Produces:** `CoordinateSediComponent` (`ritiri/coordinate`), `ImpostazioniGiriComponent` (`ritiri/impostazioni-giri`).

- Coordinate: tabella delle sedi `da-sistemare` (filtro «tutte»), etichetta dell'origine («Centro del comune», «Geocodificata», «Manuale», «Mancante», «Indirizzo cambiato: conferma il punto»); selezionata una riga, la mappa mostra il punto (o il centro dell'Italia 41.9, 12.5 se manca) trascinabile; «Salva punto» → `PUT`; «Ricalcola dall'indirizzo» → `POST …/ricalcola`. Le sedi di persone fisiche mostrano la nota «Persona fisica: l'indirizzo non viene mai inviato a servizi esterni».
- Impostazioni: zone (nome, giorni con sette checkbox, comuni con autocomplete su `GET /api/reference-data/comuni` esistente, mezzi preferiti) e depositi per trasportatore (select fra `sediDisponibili`, opzione «Sede principale»).

- [ ] **Step 1: test che falliscono:** trascinamento simulato (`puntoSpostato`) + «Salva punto» → `PUT` con lat/lon a 6 decimali; 409 su zona → messaggio «La zona è stata modificata da un altro utente: ricarico.» e nuova `GET`; giorni selezionati → `[1,3,5]` nel body; deposito «Sede principale» → `sedeId: null`; la nota per le persone fisiche compare solo con `personaFisica=true`.
- [ ] **Step 2:** FAIL. **Step 3:** implementa. **Step 4:** PASS.
- [ ] **Step 5: commit** `feat(giri): pagine coordinate delle unità locali e impostazioni dei giri`.

---

### Task 11: Mezzi, elenco ritiri, rotte e menu (onda 2, frontend, dopo Task 9 e 10)

**Files:**
- Modify: `apps/frontend/src/app/features/pese/{automezzi.component,pese.service}.ts` (+ spec): campi «Portata (kg)» e «Abilitato ADR»
- Modify: `apps/frontend/src/app/features/ritiri/{ritiri.component,ritiri.model}.ts` (+ spec): icona lucchetto con `title="Assegnazione fatta a mano: la proposta dei giri non la cambia"` quando `pianificazioneOrigine === 'MANUALE'`; pulsante «Pianifica giri» → `/ritiri/giri?data=<giorno filtrato>`
- Modify: `apps/frontend/src/app/app.routes.ts` (rotte `ritiri/giri`, `ritiri/coordinate`, `ritiri/impostazioni-giri`, `canActivate: [moduloGuard]`, `data: { modulo: 'ritiri' }`, **prima** di eventuali rotte con parametri sotto `ritiri/`), `apps/frontend/src/app/shared/components/layout.component.ts` (voci «Pianifica giri», e sotto impostazioni «Coordinate unità locali» e «Zone e depositi», `feature: 'ritiri'`)
- Test: spec esistenti di automezzi, ritiri, rotte e layout

- [ ] **Step 1: test che falliscono:** il form dei mezzi invia `portataKg` e `adr`; portata `0` → errore di validazione nel form; lucchetto presente solo per `MANUALE`; le tre rotte caricano il componente giusto (lazy) e hanno il `moduloGuard`; le voci di menu spariscono con il modulo `ritiri` spento.
- [ ] **Step 2:** FAIL. **Step 3:** implementa (i componenti dei Task 9 e 10 si importano con `loadComponent`). **Step 4:** PASS e `npm run build -w apps/frontend` verde.
- [ ] **Step 5: commit** `feat(giri): portata e ADR dei mezzi, ritiri bloccati, rotte e menu`.

---

### Task 12: E2E e documentazione (onda 3)

**Files:**
- Create: `e2e/tests/ritiri/giri.spec.ts` (+ fixture di dati nel modo usato da `e2e/tests/ritiri/ritiri.spec.ts`)
- Modify: `docs/FEATURES.md` §4.8
- Modify: `apps/backend/.env.example` e `.env.example` della radice: `GEOCODIFICA_ESTERNA_ATTIVA=` (vuoto = spento) e `NOMINATIM_URL=` con commento

- [ ] **Step 1: E2E** «proponi → correggi → conferma → distinta»: azienda con due mezzi (uno ADR), due autisti, quattro ritiri di domani su sedi con coordinate impostate dai fixture (nessuna geocodifica: kill switch spento); le richieste a `tile.openstreetmap.org` intercettate con `page.route` e risposte con un PNG trasparente; proponi → due giri al massimo; sposta una tappa non ADR nell'altro giro con il menu «Sposta in…»; conferma; apri la distinta del giorno e verifica mezzo, autista e numero d'ordine della tappa spostata; ricarica la pagina dei ritiri: lucchetto assente (origine `PROPOSTA`). Secondo caso: modifica a mano il mezzo di un ritiro dalla pagina ritiri → nella nuova proposta compare bloccato sullo stesso mezzo.
- [ ] **Step 2:** `npx playwright test e2e/tests/ritiri/giri.spec.ts` → PASS (due volte di fila, per escludere instabilità).
- [ ] **Step 3: FEATURES.md §4.8** riscritto come «4.8 Pianificazione dei giri»: proposta per data con vincoli (vicinanza in linea d'aria, portata, ADR, fasce, zone), obiettivo meno mezzi poi meno km, anteprima con elenco e mappa, conferma con lock ottimistico, ritiri bloccati a mano, non assegnati con motivo, coordinate delle unità locali (centro del comune, geocodifica solo per aziende con kill switch, punto manuale). Togli GPS, IndexedDB, auto-refresh, riassegnazione automatica e load balancing, che non esistono. Aggiungi «Non ancora: distanze stradali (OSRM), finestre orarie, più giri per mezzo, pianificazione su più giorni».
- [ ] **Step 4:** controllo finale: `git diff origin/master --stat`; `git diff origin/master | grep '^+' | grep -ci 'win''waste'` stampa `0`; CI completa verde (backend unit + Postgres, frontend Karma, E2E, build).
- [ ] **Step 5: commit** `test(giri): e2e proponi-correggi-conferma-distinta; docs: FEATURES 4.8 riallineata`.

---

## Copertura della spec

| Spec | Task |
|---|---|
| Proponi giri, distribuzione, autista, ordine, km | 2, 8, 9 |
| Vicinanza, portata, ADR, fasce, zone | 2 (algoritmo), 7 (zone), 6 (portata/ADR mezzi) |
| Anteprima modificabile, solo la conferma scrive, 409 | 8, 9 |
| Mappa (colore per mezzo, punti numerati, linea, deposito, clic, trascinamento dall'elenco) | 4, 9 |
| Tappe = unità locali, coordinate, origine, job asincrono, MANUALE protetto | 1, 5 |
| Nominatim con policy, kill switch spento, persone fisiche mai fuori | 5 |
| Centro del comune da seed aperto | 1, 3 |
| Deposito per trasportatore, trasportatori terzi a parte, mezzi senza trasportatore | 7, 8 |
| Autisti: un autista per mezzo, patente, ADR, esclusione dall'anteprima | 2, 8, 9 |
| `pianificazione_origine`, bloccati, sblocca | 1, 6, 8, 9 |
| Non assegnati con motivo, ogni ritiro in un giro o fra i non assegnati | 2, 8 |
| Pagina coordinate | 5, 10 |
| Permessi | 5, 7, 8 (test HTTP) |
| CSP solo tessere OSM | 4 |
| FEATURES.md §4.8 | 12 |
| Test richiesti (unit, Postgres RLS e lock, Karma con Leaflet simulato, E2E) | 2, 1/5/7/8, 4/9/10, 12 |
