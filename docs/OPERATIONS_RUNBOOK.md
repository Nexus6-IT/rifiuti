# Operations Runbook - WasteFlow Roles & Permissions System

**T238: Phase 10 - Operations Documentation**

For complete runbook, see deployment checklist and monitoring documentation.

## Quick Reference

### Common Commands

```bash
# Check permission for user
redis-cli GET "permissions:tenant-id:user-id"

# Clear user cache
redis-cli DEL "permissions:tenant-id:user-id"

# Check metrics
curl http://localhost:3000/metrics | grep permission

# Backup database
pg_dump $DATABASE_URL > backup_$(date +%Y%m%d).sql
```

### Emergency Procedures

1. **High Latency**: Clear cache, check database connections
2. **Permission Denial**: Check audit logs, verify role assignments
3. **Security Incident**: Revoke user access, check audit trail

### Redis non raggiungibile durante una modifica agli accessi

- **Ruoli personalizzati e permessi**: la modifica resta salvata, ma i permessi già in cache possono valere ancora
  fino a 5 minuti (la durata della cache). Per toglierli subito, a Redis tornato: `redis-cli DEL` della chiave
  `permissions:tenant-id:user-id`.
- **Disabilitazione di un utente**: la chiamata risponde con un errore anche se l'utente è già disabilitato, perché
  la revoca delle sessioni non è riuscita. I suoi token sono comunque rifiutati. Ripetere la disabilitazione quando
  Redis è tornato: non ha altri effetti.

### Stripe: prima di accendere la fatturazione

Con `STRIPE_SECRET_KEY` vuota la fatturazione è spenta. Prima di valorizzarla:

- **Tutte e quattro le variabili insieme.** Con la sola chiave il checkout può incassare, ma il webhook risponde 400 e il
  piano non si attiva. Chiave, segreto del webhook e prezzi devono essere tutti di prova o tutti reali.
- **Eventi in parallelo.** Un evento in elaborazione tiene una connessione al database mentre aspetta Stripe: di norma
  meno di un secondo, fino a 30 se Stripe è lento. Il pool predefinito è `CPU × 2 + 1`, condiviso con tutto il backend:
  tanti eventi insieme (rinnovi dello stesso giorno, rinvio in blocco dal pannello) possono rallentare le altre
  richieste. Rinviare pochi eventi per volta; con molte aziende, prima, alzare `connection_limit` o elaborarli in coda.
- **Una sola istanza del backend.** L'elenco degli eventi già elaborati è in memoria. Con più istanze il lock evita
  scritture incrociate, ma lo stesso evento può essere elaborato due volte e azzerare i moduli personalizzati.
- **Dalle chiavi di prova a quelle reali.** Azzerare prima `stripeCustomerId` e `stripeSubscriptionId` delle aziende usate
  per le prove: con le chiavi reali quegli id non esistono, quindi checkout ed eventi di quelle aziende fallirebbero.
- **Aziende gestite a mano.** Elencare quelle senza `stripeSubscriptionId` con piano o moduli concordati: se ricevono un
  abbonamento attivo, piano e limiti diventano quelli di Stripe e i moduli personalizzati si azzerano.
- **Due abbonamenti attivi per la stessa azienda.** Il secondo viene ignorato con un solo `warn` nel log e il cliente paga
  due volte. Controllare i doppioni dal pannello di Stripe, soprattutto dopo averne creato uno a mano.

### Stripe: «Prezzo Stripe non configurato» (log e Bugsink)

L'abbonamento usa un prezzo diverso da `STRIPE_PRICE_ID_PROFESSIONAL` e `STRIPE_PRICE_ID_ENTERPRISE`. Stato e scadenza
si aggiornano; piano, limiti e moduli restano quelli di prima (all'attivazione vale il piano acquistato). L'evento è
accettato: Stripe non lo rimanda da solo. La segnalazione riporta gli id di azienda, prezzo e abbonamento.

**Se è sbagliato il prezzo su Stripe**: correggerlo sull'abbonamento. Stripe manda da solo un evento nuovo e l'azienda si
allinea. Non rinviare l'evento vecchio.

**Se è sbagliata la variabile**:

1. Correggerla nel file `.env` del server.
2. Ricreare il backend con `up -d backend`: un semplice `restart` non rilegge il file.
3. Solo dopo, dal pannello di Stripe, rinviare l'evento `customer.subscription.updated` (o
   `checkout.session.completed`) di quell'abbonamento. Il backend non usa i dati dell'evento: rilegge l'abbonamento da
   Stripe e applica lo stato di adesso, quindi va bene anche un evento vecchio.

**Un evento già elaborato viene ignorato, con risposta 200**, per 25 ore o fino al riavvio del backend. Il 200 nel
pannello di Stripe quindi non prova che l'azienda sia allineata: se il log dice «già processato», manca il passo 2.

L'allineamento a un piano riconosciuto riporta limiti e moduli a quelli del piano: i moduli personalizzati vanno rimessi.

**Verifica**:

- log del backend: `Abbonamento allineato: tenant=<id> sub=<id> → ACTIVE`, senza un nuovo «Prezzo Stripe non configurato»;
- database, in sola lettura: piano, stato, scadenza e limiti devono corrispondere all'abbonamento su Stripe.

```sql
SELECT subscription_tier, subscription_status, subscription_end, fir_limit_per_month, user_limit_total,
       stripe_subscription_id
FROM tenants WHERE id = '<id azienda>';
```

Se non c'è un evento da rinviare, un SUPER_ADMIN può impostare piano, stato e limiti dalla scheda dell'azienda.

### Stripe: «Stato Stripe non applicabile» (log e Bugsink)

L'abbonamento è in pausa (`paused`) o in uno stato che il backend non conosce: l'azienda resta com'era. Controllare
l'abbonamento su Stripe; quando torna attivo o viene chiuso, Stripe manda un evento nuovo.

## Applicare i seed di permessi e ruoli in produzione (P5 Task 1)

### Contesto

Il catalogo permessi/ruoli (`apps/backend/prisma/seeds/permissions.seed.ts` e
`roles.seed.ts`) va riapplicato ogni volta che il catalogo cambia (es. la
pipeline P4 ha aggiunto i permessi `role:*`, `audit:*`, `consultant:manage`
assegnati ad ADMIN). Senza riapplicare il seed in produzione, quelle pagine
rispondono 403 anche agli ADMIN perché il permesso non esiste ancora nel DB
o non è assegnato al ruolo.

**Il vecchio comando documentato `node dist/prisma/seeds/permissions.seed.js`
NON funzionava**: `apps/backend/tsconfig.json` compila solo `src/**/*`, quindi
`dist/prisma/seeds/` non esisteva nell'immagine di produzione, e `ts-node`
non è installato nel runtime (immagine lean, solo dipendenze di produzione).

**Fix**: un tsconfig dedicato (`apps/backend/tsconfig.seeds.json`) compila
`prisma/seeds/*.ts` (+ la loro unica dipendenza in `src/`,
`system-roles.ts`) in `dist/prisma/seeds/*.js`, eseguito automaticamente
come hook `postbuild` di `npm run build` — quindi la build Docker esistente
(`npm run build` nello stage `builder`) produce già tutto il necessario,
nessuna modifica al Dockerfile.

Entrambi gli script (`permissions.seed.ts` e `roles.seed.ts`) sono
**idempotenti** (upsert su chiave naturale: `resource:action:scope` per i
permessi, `tenantId:name` per i ruoli, `roleId:permissionId` per le
assegnazioni) — eseguirli più volte non duplica righe né perde assegnazioni
esistenti.

### Procedura di applicazione

```bash
# 1. Collegarsi al container backend in produzione.
#    ATTENZIONE alla collisione di project-name Docker Compose: la dir di
#    checkout è /opt/rifiuti/site, quindi `docker compose` SENZA -p colpisce
#    il project di default "site" — che su questo host è condiviso con altri
#    stack (es. IgniCraft) e può risolvere ai container SBAGLIATI (successo
#    durante questa sessione: un comando `docker compose ps` ha risposto con
#    i container di IgniCraft invece di quelli di Rifiuti).
#    Usare SEMPRE -p rifiuti, oppure agire sul container per nome.
cd /opt/rifiuti/site
docker compose -p rifiuti exec backend npm run seed:rbac

# In alternativa, per nome container (non serve essere nella dir giusta):
docker exec rifiuti-backend-1 npm run seed:rbac
```

`seed:rbac` esegue in sequenza (l'ordine è obbligatorio: i ruoli referenziano
i permessi per chiave):

1. `seed:permissions` → `node dist/prisma/seeds/permissions.seed.js`
   (upsert del catalogo permessi)
2. `seed:roles` → `node dist/prisma/seeds/roles.seed.js`
   (upsert dei 5 ruoli di sistema per ogni tenant esistente + assegnazione
   permessi via upsert su `RolePermission`)

Verifica rapida post-seed (conta permessi/ruoli attesi):

```bash
docker exec rifiuti-backend-1 node -e "
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
p.permission.count().then(n => console.log('permessi:', n))
  .finally(() => p.\$disconnect());
"
```

### Verifica eseguita (2026-07-25)

- Build immagine `Dockerfile.prod`: **nessuna crescita significativa**
  (script di seed sono poche decine di KB di JS compilato copiati insieme a
  `dist/`, già presente nell'immagine).
- `docker run --rm <image> ls dist/prisma/seeds/` → elenca
  `permissions.seed.js` e `roles.seed.js` (verificato nell'immagine reale,
  non dedotto).
- Idempotenza: `npm run seed:rbac` eseguito due volte di seguito contro lo
  stesso database → stesso conteggio permessi/ruoli/assegnazioni dopo la
  seconda esecuzione (upsert, nessun duplicato, nessuna assegnazione persa).

**Last Updated**: 2026-07-25

## Follow-up chiuso: test frontend (Karma) nella CI (2026-12-10)

Fino al 2026-12-10 i test Angular non erano eseguiti da nessun gate: il runner non ha
un browser nell'immagine. Dalla pila 10 (J7) il job `frontend` di `ci.yml` installa il
Chromium di Playwright (`npx playwright install --with-deps chromium`, lo stesso del job
`e2e`), punta `CHROME_BIN` al suo `executablePath()` e lancia l'intera suite con il
launcher `ChromeHeadlessCI` (`--no-sandbox`, il job gira come root nel container).
Karma blocca il merge tramite la CI; **non** è nel gate di `deploy.yml` (decisione del
2026-12-10).

Comando locale (stesso della CI, con il Chromium di Playwright):

```bash
cd apps/frontend
CHROME_BIN="$(node -e "console.log(require('@playwright/test').chromium.executablePath())")" \
  npx ng test --watch=false --browsers=ChromeHeadlessCI --progress=false --reporters=dots
```

In locale si può usare anche `--browsers=ChromeHeadless` con un Chrome di sistema.
