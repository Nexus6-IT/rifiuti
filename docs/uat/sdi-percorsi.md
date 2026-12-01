# UAT — Percorsi dell'invio allo SDI (4.5f T3)

- **Data**: 2026-12-01
- **Ambito**: il flusso documento definitivo → invio → ricevute → stato fiscale, sul provider `fake`
  in-process. Non copre le chiamate al provider reale (4.5e T2/T3).
- **Automazione**: `e2e/tests/sdi/percorsi-completi.spec.ts` (tre percorsi, una azienda ENTERPRISE per
  percorso) più `e2e/tests/sdi/invio-sdi.spec.ts` (UI dell'invio, permessi, secondo invio, webhook con
  firma errata e consegna ripetuta). Preparazione e webhook firmato: `e2e/utils/sdi-percorsi.ts`.
- **Ambiente**: backend con `SDI_INVII_ATTIVI=true` e `SDI_CREDENTIAL_ENC_KEY` valorizzata (solo
  collaudo, vedi `.gitea/workflows/ci.yml`); in produzione l'interruttore è spento.
- **Pulizia**: documenti e movimenti sono immutabili e restano, riconoscibili dall'azienda col prefisso
  della run; anagrafiche e listino si ripuliscono per id esatti in `afterAll`; `definitive_attive`
  torna a `false`. Il residuo lo verifica `e2e/scripts/verifica-residuo.ts` a fine suite.

La partita IVA del cliente decide l'esito del fake (ultima cifra, piano §4.1): 0 e 9 accettato,
1 scarto, 7 ricevuta con esito committente EC01. Nei percorsi le ricevute arrivano dal webhook
firmato (come le consegnerebbe il provider), non dal polling.

## UAT-SDI-01 — Definitiva, invio, ricevuta di consegna
Precondizioni: azienda con modulo SDI configurato (`fake`, verificata, invio attivo); documento DEFINITIVO.
Passi: 1. dalla lista documenti selezionare il documento e «Invia allo SDI», confermare. 2. attendere il
job d'invio. 3. consegnare la ricevuta di consegna (RC) sul webhook.
Risultato atteso: il documento diventa emesso al momento dell'accodamento; il badge passa a «Inviata»,
poi a «Consegnata»; nel dettaglio la cronologia mostra «Ricevuta di consegna» ed esito fiscale
«Fattura emessa». Una trasmissione sola (contata sul database), `id_provider` del fake.
Pulizia: vedi sopra.
Automazione: `percorsi-completi.spec.ts` › «1. definitiva -> invio -> ricevuta di consegna».

## UAT-SDI-02 — Fattura alla PA (FPA12) con esito del committente EC01
Precondizioni: cliente con codice univoco ufficio di 6 caratteri; configurazione con firma dal provider.
Passi: 1. verificare che il documento sia FPA12. 2. inviarlo dalla lista. 3. consegnare RC e poi NE EC01.
Risultato atteso: stato finale «Accettata» (l'esito del committente vince sulla consegna), esito
fiscale «Fattura emessa», cronologia con «Ricevuta di consegna» e «Esito del committente — Accettata»; sul database le notifiche sono RC e NE con esito EC01.
Senza la firma dal provider l'invio di una FPA12 è saltato con `FIRMA_NON_DISPONIBILE` (coperto dai
test Postgres di `invio-sdi.service`).
Automazione: `percorsi-completi.spec.ts` › «2. fattura alla PA (FPA12) -> RC + esito committente EC01».

## UAT-SDI-03 — Scarto, annullo e rifattura
Precondizioni: configurazione in ambiente PRODUZIONE (uno scarto di sandbox non rende annullabile il
documento, migration `20261122130000_sdi_scarto_produzione`); cliente con partita IVA che il fake scarta.
Passi: 1. inviare il documento. 2. consegnare la notifica di scarto (codice 00305). 3. dal dettaglio
«Annulla e rifattura» con il motivo proposto. 4. correggere la partita IVA del cliente, rilanciare
anteprima e definitiva. 5. inviare la nuova fattura e consegnare la RC.
Risultato atteso: trasmissione «Scartata», fattura non emessa; il documento diventa ANNULLATO e
conserva il suo numero (consumato); la nuova definitiva ha un numero diverso (successivo); nuova
trasmissione distinta, «Consegnata», «Fattura emessa».
Automazione: `percorsi-completi.spec.ts` › «3. scarto NS -> annullo e rifattura».

## Casi non automatizzati qui (già coperti altrove)
- Permessi (OPERATOR senza «Invia allo SDI»), secondo invio saltato, webhook con firma errata e doppia
  consegna: `invio-sdi.spec.ts`.
- Transitorio/incerto/rifiutato, due istanze del job, interruttore globale, gara annullo contro invio,
  isolamento fra aziende: test Postgres di `application/sdi/` e `application/fatturazione/`.
- Provider reale in errore o timeout: pezzo 4.5e T2 (contratto) e T3 (sandbox manuale).
