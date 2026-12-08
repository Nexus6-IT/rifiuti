# E2E — WasteFlow (Playwright)

Suite End-to-End con [Playwright](https://playwright.dev/). Sostituisce
Cypress (configurato nel repo ma mai installato, spec ineseguibili) come
strumento E2E del progetto.

## Struttura

```
e2e/
  playwright.config.ts   # config: baseURL da env, reporter, trace/video/screenshot
  utils/
    env.ts                # risoluzione baseURL/apiUrl/credenziali per ruolo + disponibilità dev-login
    api-client.ts           # setup/teardown via API, incluso il bypass dev-login (devLoginTokens/apiLogin)
    blacklist.ts             # endpoint distruttivi + matcher (guardrail)
  fixtures/
    auth.ts                # login per ruolo: Keycloak SAML reale se ci sono credenziali,
                            # altrimenti bypass dev-login (mai in produzione) + storage state
    guardrail.ts            # route interception che blocca endpoint distruttivi
  pages/                  # Page Object Model (login, dashboard, FIR, registro, anagrafiche, admin, permessi)
  tests/
    public/               # girano SENZA credenziali, devono passare oggi
    auth/                  # ciclo di login (skip se il ruolo non è autenticabile — vedi sopra)
    rbac/                  # accesso per ruolo a rotte/API (skip se il ruolo non è autenticabile)
    fir/                   # ciclo di vita FIR (scheletro, fixme finché mancano dati)
    registro/              # registro C/S (scheletro)
    admin/                  # impersonificazione, tenant switch (richiedono superAdmin, sempre skip senza Keycloak reale)
  scripts/
    run-against-prod.js    # wrapper esplicito per l'esecuzione contro produzione
  SELECTORS-DEBT.md        # debito data-testid da aggiungere al frontend
```

## Esecuzione in locale

Prerequisiti: backend (`npm run backend:dev`, porta 3000) e frontend
(`cd apps/frontend && npm start`, porta 4200 — Angular `ng serve` di default)
in esecuzione.

```bash
npm install                 # installa @playwright/test (root package.json)
npx playwright install      # scarica i browser (chromium/firefox/webkit)

npm run e2e                 # chromium, headless
npm run e2e:headed          # chromium, con finestra browser
npm run e2e:ui               # Playwright UI mode (debug interattivo)
npm run e2e:report           # apre l'ultimo report HTML (e2e-report/)
```

Senza `E2E_BASE_URL` impostata, il target di default è
`http://localhost:4200` (frontend Angular locale) — **mai** produzione.

### Solo la suite pubblica (nessuna credenziale richiesta)

```bash
npx playwright test -c e2e/playwright.config.ts tests/public
```

## Eseguire la suite autenticata in locale SENZA credenziali (dev-login)

La suite autenticata (`tests/auth`, `tests/rbac`, `tests/fir`, `tests/admin`,
`tests/registro`, `tests/registry`, `tests/scadenze`) non richiede più
credenziali Keycloak per girare in locale: se `E2E_ADMIN_USER`/`_OPERATOR_`/
`_VIEWER_` non sono impostate e il target NON è di produzione,
`e2e/fixtures/auth.ts` fa login da sé con il bypass di sviluppo del backend
(`POST /auth/dev/login`, email-only, vedi
`apps/backend/src/auth/controllers/dev-auth.controller.ts`), scrivendo i
token esattamente dove l'app Angular li cerca (`localStorage`, chiavi
`accessToken`/`refreshToken` — stesso posto in cui li scrive
`AuthCallbackComponent` dopo il redirect SAML vero). Nessuna azione manuale
da parte tua oltre al seed: `hasRoleCredentials(role)` diventa `true` da solo
per `admin`/`operator`/`viewer` non appena il backend risponde.

Lo stesso vale per il setup/teardown via API: `apiLogin(ruolo)` (`utils/api-client.ts`)
usa l'email di `E2E_<RUOLO>_USER/PASS` se ci sono, altrimenti l'email del seed
dev-login quando `canUseDevLogin(ruolo)`; accetta quindi esattamente i ruoli che
`hasRoleCredentials` dichiara autenticabili (regola fissata da
`tests/public/api-login-email.spec.ts`). Le spec che usano `apiLogin` col
dev-login, come `tests/pulizia/pulizia-self-test.spec.ts`, stanno fuori da
`tests/public/`: la passata 1 gira col backend in modalità produzione, dove
`/auth/dev/login` non esiste.

**Unico prerequisito in più rispetto a `tests/public`: seedare gli utenti di
sviluppo nel database a cui punta il backend.**

```bash
# 1. Seed permessi/ruoli di sistema (una tantum sul DB, se non già fatto)
cd apps/backend && npm run seed:rbac

# 2. Seed degli utenti del bypass dev-login
#    (admin@test.com / operator@test.com / viewer@test.com)
npx ts-node prisma/seed-test-user.ts
cd ../..

# 3. Avvia backend e frontend (SENZA NODE_ENV=production: con quel valore
#    /auth/dev/login non è nemmeno registrato — vedi auth.module.ts)
npm run backend:dev                              # terminale 1, porta 3000
cd apps/frontend && npm start                    # terminale 2, porta 4200

# 4. Esegui la suite (esclusa tests/rentri/, che richiede la fake RENTRI
#    e i dati dell'azienda di test — vedi sezione "Fake API RENTRI" sotto)
npx playwright test -c e2e/playwright.config.ts --project=chromium \
  tests/auth tests/rbac tests/fir tests/admin tests/registro tests/registry tests/scadenze
```

**Ruolo `superAdmin`: resta sempre skippato senza credenziali Keycloak vere.**
Il seed di sviluppo (`apps/backend/prisma/seed-test-user.ts`) crea
ADMIN/OPERATOR/VIEWER per il dev-login e, dal 2026-12-06, anche
`superadmin@test.com` (SUPER_ADMIN): lo usa SOLO
`tests/admin/sblocco-import-api.spec.ts` (API reale dello sblocco degli
importati) chiamando `devLoginTokens` direttamente. NON è in
`getDevLoginSeedEmail`: `hasRoleCredentials('superAdmin')` resta falso, quindi
le spec che richiedono il ruolo con login da browser restano skippate. Eccezione: `tests/admin/impersonation` e `tests/admin/tenant-switch` usano `loginSuperAdmin` (`fixtures/auth.ts`) e `canLoginSuperAdmin` (`utils/env.ts`), che fanno dev-login con `superadmin@test.com` su un target non di produzione. I test che lo richiedono (`tests/admin/*`, parte
di `tests/scadenze/flusso-scadenze.spec.ts`) fanno skip con un messaggio che
lo dice esplicitamente (`skipReason('superAdmin')`), mai "credenziali
mancanti" generico. Per eseguirli serve `E2E_SUPERADMIN_USER`/`_PASS` puntate
a un utente Keycloak reale con quel ruolo.

**Precedenza quando sono impostate ANCHE le credenziali Keycloak**: vince
Keycloak (percorso reale, via `loginViaKeycloak` in `fixtures/auth.ts`) — il
dev-login resta un ripiego per quando non ci sono credenziali, non sostituisce
mai il flusso vero se è disponibile.

Su un target di produzione (`E2E_BASE_URL` non locale) il dev-login è
**sempre disabilitato**, credenziali o non credenziali: la rotta
`/auth/dev/login` non esiste nemmeno lato server in quell'ambiente (vedi
`auth.module.ts`, `devOnlyControllers`) — vedi anche "Eseguire contro
produzione" sotto.

## Variabili d'ambiente

| Variabile | Default | Note |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:4200` | baseURL del frontend. Impostarla a un host non-locale richiede anche `E2E_ALLOW_PROD_RUN=1` (vedi sotto) o playwright.config.ts rifiuta di partire. |
| `E2E_API_URL` | derivato (`http://localhost:3000/api/v1` in locale, `${E2E_BASE_URL}/api/v1` se `E2E_BASE_URL` è di produzione) | Solo per i test `public/` che chiamano l'API direttamente via `request` fixture. |
| `E2E_ADMIN_USER` / `E2E_ADMIN_PASS` | — | Credenziali Keycloak reali ruolo ADMIN. Se assenti e il target NON è di produzione, il ruolo resta comunque autenticabile via dev-login (vedi sopra) — lo skip scatta solo su un target di produzione senza credenziali. |
| `E2E_OPERATOR_USER` / `E2E_OPERATOR_PASS` | — | Credenziali ruolo OPERATOR. Stessa nota di sopra sul dev-login. |
| `E2E_VIEWER_USER` / `E2E_VIEWER_PASS` | — | Credenziali ruolo VIEWER. Stessa nota di sopra sul dev-login. |
| `E2E_SUPERADMIN_USER` / `E2E_SUPERADMIN_PASS` | — | Credenziali ruolo SUPER_ADMIN (impersonificazione, tenant switch, admin tenants). **Nessun dev-login per questo ruolo**: il seed di sviluppo non crea un utente SUPER_ADMIN, quindi senza questa variabile i test relativi restano sempre skip, anche in locale. |
| `E2E_ALLOW_PROD_RUN` | — | Impostata automaticamente da `npm run e2e:prod` (`e2e/scripts/run-against-prod.js`). Non impostarla manualmente. |

Nessuna di queste credenziali Keycloak è disponibile in questo ambiente al
momento della stesura di questa suite (2026-07-25). Da 2026-09-14 questo non
blocca più `admin`/`operator`/`viewer` in locale: vedi "Eseguire la suite
autenticata in locale SENZA credenziali" sopra. Resta vero solo per
`superAdmin` e per l'esecuzione contro produzione — vedi "Cosa manca" sotto.

## Eseguire contro produzione

Non esiste un modo implicito di puntare a `https://rifiuti.ignicraft.com`:
`playwright.config.ts` **rifiuta di avviarsi** se `E2E_BASE_URL` punta a un
host non-locale e `E2E_ALLOW_PROD_RUN` non è `"1"`.

```bash
npm run e2e:prod                 # esegue SOLO tests/public (read-only, sicuro)
npm run e2e:prod -- tests/auth   # esplicito, sconsigliato senza motivo forte
```

`e2e:prod` (`e2e/scripts/run-against-prod.js`) imposta lui stesso
`E2E_BASE_URL=https://rifiuti.ignicraft.com` e `E2E_ALLOW_PROD_RUN=1` — è
l'unico punto della suite che lo fa. Di default esegue solo `tests/public/`.

## Guardrail di sicurezza (endpoint distruttivi)

`e2e/utils/blacklist.ts` elenca gli endpoint distruttivi individuati
nell'audit backend (`docs/audits/uat-2026-07-25/01-api-surface.md`, sezione
"BLACKLIST distruttivi"):

- `POST /backup/restore`, `DELETE /backup/cleanup`, `POST /backup/create`
- `DELETE /registry/{produttori,trasportatori,destinatari}/:id`
- `PATCH /admin/tenants/:id/status`
- `POST /reference-data/reseed`
- `POST /fir/:id/annulla`
- `DELETE /rentri/credential`

`e2e/fixtures/guardrail.ts` espone una fixture `guardedPage` che installa
una `page.route('**/*', ...)` su Playwright: quando il target corrente è
"di produzione" (`isProductionTarget()` in `utils/env.ts` — qualunque host
diverso da `localhost`/`127.0.0.1`), ogni richiesta che matcha la blacklist
viene **abortita** (`route.abort('blockedbyclient')`) e il test **fallisce**
con un messaggio esplicito che identifica l'endpoint bloccato.

In locale il guardrail resta installato ma non blocca nulla: è lecito
esercitare i path distruttivi contro un database locale/di test con dati
throwaway (es. per testare davvero il flusso di eliminazione anagrafica).

`e2e/tests/public/guardrail-self-test.spec.ts` verifica il matcher stesso
(nessuna chiamata di rete, gira sempre) con casi positivi (i path della
blacklist) e negativi (path simili ma legittimi, per evitare falsi positivi
che romperebbero test legittimi).

**Uso nei test**: importare `test`/`expect` da `../../fixtures/guardrail`
invece che da `@playwright/test`, e usare `guardedPage` invece di `page`
nei test che possono girare contro produzione con un ruolo autenticato
(es. `tests/rbac/*`, `tests/admin/*`).

## Skip condizionale per ruolo non autenticabile

Ogni test che richiede login usa `hasRoleCredentials(role)` (da
`e2e/utils/env.ts`) e `skipReason(role)` (da `e2e/fixtures/auth.ts`):

```ts
test.describe('...', () => {
  test.skip(!hasRoleCredentials('admin'), skipReason('admin'))
  // ...
})
```

`hasRoleCredentials(role)` risponde `true` se il ruolo è autenticabile con
QUALUNQUE dei due percorsi (Keycloak reale o bypass dev-login — vedi
"Eseguire la suite autenticata in locale SENZA credenziali" sopra), non solo
se ci sono credenziali. Il nome è rimasto per non toccare ~15 file di spec
che già lo importano; il significato è "posso autenticare questo ruolo qui e
ora". `skipReason(role)` spiega il motivo VERO dello skip quando scatta
(credenziali/dev-login assenti, target di produzione, o — per `superAdmin` —
nessun utente nel seed di sviluppo), mai un messaggio generico che mente sul
perché.

Questo produce uno **skip esplicito e visibile nel report** (mai un test
verde che in realtà non ha eseguito nulla, mai un fallimento rumoroso per
mancata autenticazione).

## Cosa manca per completare la suite

1. **Credenziali Keycloak reali** per `E2E_SUPERADMIN_*` (unico ruolo che il
   dev-login non copre — vedi sopra) e, per esercitare il flusso SAML vero
   invece del bypass, anche `E2E_ADMIN_*`/`E2E_OPERATOR_*`/`E2E_VIEWER_*`, su
   un tenant di test dedicato (mai sul tenant di produzione reale con dati
   veri). `admin`/`operator`/`viewer` non le richiedono più per girare in
   locale (vedi "Eseguire la suite autenticata in locale SENZA credenziali").
2. **Verifica del flusso Keycloak reale** (`e2e/fixtures/auth.ts`,
   `e2e/pages/keycloak-login.page.ts`): gli id dei campi (`#username`,
   `#password`, `#kc-login`) sono quelli standard del tema Keycloak, ma il
   tema effettivo usato dal client `rifiuti` non è confermato (vedi TODO nel
   file) — verificare al primo run con credenziali reali.
2bis. **Conferma/smentita del bug sospetto sul `returnUrl`** dopo login SPID
   (audit frontend §5.9, `tests/auth/login-flow.spec.ts` ha un `test.fixme`
   dedicato).
3. **Dati di fixture stabili** per i test in `tests/fir/`, `tests/registro/`
   (un tenant di test con anagrafiche/CER/contratti seed, per non inventare
   ID a runtime) — attualmente sono scheletri con `test.fixme()` e commenti
   `TODO`.
4. **Comportamento UI reale sul 403** per rotte admin raggiunte da
   OPERATOR/VIEWER (nessuna route guard lato Angular — vedi audit §3): il
   test in `tests/rbac/admin-routes-access.spec.ts` verifica solo la
   risposta di rete (401/403), il feedback UI resta un `test.fixme()`.
5. **`data-testid` mancanti** sulle 13+ feature ad alto valore di business
   (FIR, Registro, CER, MUD, Giacenze, Contratti, ESG, Anomalie, Anagrafiche,
   Admin, RENTRI, Billing, Reference-data) — vedi `e2e/SELECTORS-DEBT.md`
   per l'elenco puntuale file-per-file. Finché non vengono aggiunti, i Page
   Object si appoggiano a ruoli ARIA/testo visibile (più fragili ai cambi di
   copy IT).
6. Decidere se riesercitare/rimuovere i componenti "orfani" segnalati
   nell'audit (`header.component.ts`, `tenant-selector.component.ts`,
   `verify-signatures.component.ts`) — impatta quali Page Object sono
   effettivamente utili.

## Fake API RENTRI

I test in `tests/rentri/` richiedono il servizio `rentri-fake`:

```bash
docker compose up -d rentri-fake
```

URL configurabile con `E2E_RENTRI_FAKE_URL` (default `http://localhost:4010`).

**In CI** (job `e2e`, passata 3) la fake parte da `scripts/ci/rentri-fake-job.sh`
su una porta libera, il backend la usa come `RENTRI_API_URL` e, prima della
passata, `e2e/scripts/prepara-rentri.ts` prepara i dati dell'azienda seed
(modulo `rentri`, unità locale, credenziale con il certificato EC di prova,
firma remota, un formulario in attesa di firma di partenza agganciato a un FIR).
In locale, con backend e fake già avviati e `DATABASE_URL` locale:
`npx ts-node --project e2e/tsconfig.json e2e/scripts/prepara-rentri.ts`
(idempotente), poi `npx playwright test -c e2e/playwright.config.ts --project=chromium tests/rentri`.
La fake è l'oracolo di conformità: rifiuta ciò che RENTRI rifiuterebbe. Il suo
verdetto di fedeltà è in `docs/contracts/rentri/FEDELTA.md`.

**Ente automatico e autorizzazione automatica.** In CI la fake parte con
`RENTRI_FAKE_COMPLETAMENTO_AUTOMATICO=1` (le transazioni delle operazioni su un
formulario esistente si concludono da sole) e con
`RENTRI_FAKE_AUTORIZZAZIONE_AUTOMATICA=1` (ogni richiesta di firma remota nasce già
confermata, come se l'utente toccasse subito il telefono). Senza la seconda ogni
operazione con firma restava ad aspettare per i 20 s di
`ATTESA_MASSIMA_INVOCAZIONE_MS` del backend (misurato: 20,2 s contro 2,3 s su un
annullamento). Le spec che provano proprio l'ATTESA (banner «in attesa», ripresa,
conferma a mano) la spengono per la loro durata con `senzaAutorizzazioneAutomatica()`
(`e2e/utils/rentri-fake.ts`). Entrambe sono spente di default.

**Oracolo e Redis in locale.** `bash scripts/test-oracolo-locale.sh` avvia un Redis
usa e getta, lancia `npm run test:oracolo` e `npm run test:redis` nel backend e lo
ferma in un `trap` (serve Docker; `REDIS_CI_PORT` già impostata usa quel Redis).

Nota: il test sul rifiuto di una chiamata non autenticata verifica **403**,
non 401 — il contratto ufficiale documenta 403 "Operazione non consentita"
per credenziale mancante o non valida (mai 401); la fake è stata corretta
di conseguenza dopo l'irrigidimento della verifica JWT.

## Stato di verifica (2026-07-25)

La suite `tests/public/` è stata eseguita contro `https://rifiuti.ignicraft.com`
(solo richieste read-only, coerente con i vincoli del probe
`docs/audits/uat-2026-07-25/03-prod-unauth-probe.md`) come parte della
consegna di questa infrastruttura. Vedi il messaggio di consegna dell'agente
per l'output completo; il riepilogo è mantenuto qui aggiornato ad ogni run
significativa:

- `guardrail-self-test.spec.ts`: verifica pura del matcher, nessuna rete.
- `app-reachability.spec.ts`: root + deep-link protetti + wildcard.
- `api-protected-endpoints.spec.ts`: ~40 endpoint GET protetti, generati
  dinamicamente da `docs/audits/uat-2026-07-25/01-api-surface.json`.
- `security-headers.spec.ts`: header Helmet su API; gap noto F2 documentato
  (non imposto) sulla root HTML.
- `no-file-leaks.spec.ts`: fallback SPA su path sensibili.
- `swagger-exposure.spec.ts`: gap noto F1 documentato (non imposto).
