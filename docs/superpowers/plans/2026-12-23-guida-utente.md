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
| cruscotto | `/dashboard`, `/registro`, `/archivio-anni`, `/anomalie`, `/notifications`, `/esg` | da fare |
| fir | `/fir`, `/fir/:id`, `/mud` | da fare |
| rentri | `/rentri/*` | da fare |
| magazzino | `/giacenze*`, `/pese`, `/ritiri*`, `/autisti`, `/esiti-campo`, `/ricevute-campo` | da fare |
| contratti | `/contratti*`, `/clienti*`, `/contratti-clienti*`, `/legami/da-collegare` | da fare |
| fatturazione | `/fatturazione/*`, `/sdi/configurazione`, `/conservazione/*` | da fare |
| anagrafiche | `/produttori`, `/trasportatori`, `/destinatari`, `/comunicazioni*` | da fare |
| amministrazione | `/admin/*`, `/abbonamento`, `/permissions/*`, `/impostazioni/*`, `/reference-data` | da fare |
| chiusura | lint, Karma completa, build di produzione, E2E Playwright | da fare |

## Possibili seguiti

- Contatore d'uso della guida lato backend (in Neat c'è; qui non fatto).
