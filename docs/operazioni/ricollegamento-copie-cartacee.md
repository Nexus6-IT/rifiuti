# Ricollegamento delle copie cartacee senza FIR

**NON si esegue mai senza l'approvazione esplicita di Graziano.** Né la verifica né l'applica: la verifica legge tutte le aziende. Chi lancia questo runbook ha prima un «sì» scritto di Graziano, con la data.

## A cosa serve

Il numero dell'ente di un FIR cartaceo emesso in continuità sta nella scorta dei numeri vidimati (`rentri_numeri_vidimati`) e non in `firs.rentri_numero_fir`. Fino al rilascio del 24/12/2026 il caricamento a mano di una copia cartacea cercava il FIR solo nel secondo posto: la copia si registrava con `fir_copie_cartacee_rentri.fir_id` nullo. Lo stesso succedeva, fino a questo rilascio, alle copie ricevute lette con «Aggiorna». Una copia scollegata non si vede dal dettaglio del FIR. Le copie nuove si collegano da sole; questo comando sistema quelle già registrate.

`fir_id` nullo **non è sempre un errore**: vale anche per i formulari che non sono in WasteFlow. Quelle copie restano come sono (esito `NESSUN_FIR`).

## Cosa fa

Per ogni copia con `fir_id` nullo cerca nella stessa azienda il FIR con quel numero dell'ente o, se non c'è, quello che ha consumato quel numero vidimato e non si è poi agganciato a un altro formulario. Se è uno solo, scrive `fir_id`.

- `--verifica` (default): connessione in sola lettura imposta dal database e controllata prima di partire. Non scrive nulla.
- `--applica --rapporto=<file>`: scrive solo `fir_id` (e `aggiornata_il`), solo se è ancora nullo. Rilanciare è sicuro. Prima della prima scrittura salva nel rapporto l'elenco dei candidati (`applicato: false`, esito `DA_RICOLLEGARE`); se il rapporto non si scrive, il database non viene toccato. Alla fine lo stesso file riporta gli esiti.

Non chiama mai l'ente, non carica e non cancella copie, non chiude scansioni salvate né voci di riallineamento (quelle le chiude il giro ordinario).

| Esito                            | Significato                                            |
| -------------------------------- | ------------------------------------------------------ |
| `DA_RICOLLEGARE` / `RICOLLEGATA` | un solo FIR corrisponde                                |
| `NESSUN_FIR`                     | il formulario non è in WasteFlow: niente da fare       |
| `PIU_FIR`                        | più di un FIR con lo stesso numero: va guardato a mano |
| `GIA_CORRETTA`                   | collegata da altri durante il giro                     |
| `ERRORE`                         | riga non scritta; nel rapporto c'è il solo codice      |

A video escono solo conteggi. Il rapporto (permessi 600) contiene id di copie, aziende e FIR: mai numeri di formulario o denominazioni.

## Ruolo e connessione

`wasteflow_sistema`: con un altro ruolo la CLI si ferma (codice 64). La password non va mai sulla riga di comando: stesso schema di `correzione-riferimenti-parti-fir.md` (file env 600 con `DATABASE_URL`, passato al container per nome).

```bash
set -a; . /opt/<stack>/correzione.env; set +a
docker compose -p <stack> run --rm -e DATABASE_URL \
  -v /opt/<stack>/correzione:/rapporti \
  backend node dist/cli/ricollega-copie-cartacee.js --verifica --rapporto=/rapporti/ricollega-verifica.json
unset DATABASE_URL
```

## Procedura

0. `install -d -m 700 -o 1001 /opt/<stack>/correzione` (il container scrive come uid 1001).
1. `--verifica`: leggere i conteggi. `ERRORE` non deve comparire.
2. Mostrare i conteggi a Graziano.
3. Con il suo sì: backup del database, poi `--applica --rapporto=/rapporti/ricollega-applica.json` (nome di file nuovo).
4. Rilanciare `--verifica`: `DA_RICOLLEGARE` non deve più comparire.
5. Cancellare `correzione.env`.

## Tornare indietro

Le righe toccate sono quelle con esito `RICOLLEGATA` nel rapporto: per annullare si riporta `fir_id` a nullo su quei soli `copiaId`. Conservare quindi il rapporto dell'applica. Se il comando si è interrotto a metà, il rapporto contiene ancora i candidati (`applicato: false`): le righe toccate sono, fra quelle, le copie che ora hanno proprio quel `fir_id`.
