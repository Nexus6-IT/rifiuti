# Guida utente in-app — piano

Guida come nel frontend di Neat: pulsante «?» (e F1), pannello con la scheda della schermata,
ricerca, «Mostrami dove» con driver.js, schede collegate, invito alla prima visita (memoria
locale per utente e azienda), giro del guscio al primo accesso. Testi filtrati per ruolo e
modulo. Solo frontend.

## Dove sta

- `apps/frontend/src/app/guida/`: motore, componenti, spec.
- `guida/contenuti/<area>/`: un file `*.guida.ts` per scheda, `schede.ts` (chunk dell'area),
  `indice.ts` (rotte ed esoneri dell'area).
- `guida/guida-copertura.spec.ts`: ogni rotta ha scheda o esonero; moduli, ruoli e menu
  coerenti; regole di linguaggio. `guida/guida-ancore.spec.ts`: le ancore esistono.
- `guida/testing/linguaggio.ts`: regole dei testi.

## Stato

| Area | Rotte | Stato |
|------|-------|-------|
| guscio | `@guscio`, esoneri delle pagine pubbliche | fatto |
| cer (pilota) | `/cer` | fatto |
| cruscotto | `/dashboard`, `/registro`, `/archivio-anni`, `/anomalie`, `/notifications`, `/esg` | fatto |
| fir | `/fir`, `/fir/:id`, `/mud` | fatto |
| rentri | `/rentri/*` | fatto |
| magazzino | `/giacenze*`, `/pese`, `/ritiri*`, `/autisti`, `/esiti-campo`, `/ricevute-campo` | fatto |
| contratti | `/contratti*`, `/clienti*`, `/contratti-clienti*`, `/legami/da-collegare` | fatto |
| fatturazione | `/fatturazione/*`, `/sdi/configurazione`, `/conservazione/*` | fatto |
| anagrafiche | `/produttori`, `/trasportatori`, `/destinatari`, `/comunicazioni*` | fatto |
| amministrazione | `/admin/*`, `/abbonamento`, `/permissions/*`, `/impostazioni/*`, `/reference-data` | fatto |
| chiusura | lint, Karma completa, build di produzione, E2E Playwright | fatto; E2E scritti, non eseguiti in locale |

## Possibili seguiti

- Contatore d'uso della guida lato backend (in Neat c'è; qui non fatto).
- Collegare nell'app le pagine oggi raggiungibili solo scrivendo l'indirizzo (`/notifications`,
  `/ritiri/giorno`, `/rentri/diagnostica`), poi aggiornare `comeSiArriva` nelle schede.
- Dopo ogni correzione di una pagina, rileggere la scheda e alzare `versione` se serve.
- I moduli attivati o tolti a pagina ferma non aggiornano scheda, pallino e invito fino al
  cambio di pagina (la guida non è reattiva ai moduli).
- L'invito alla prima visita compare dopo il caricamento e sposta il contenuto della pagina.
