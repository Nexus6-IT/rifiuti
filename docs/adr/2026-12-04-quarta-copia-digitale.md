# Quarta copia digitale del FIR: restituzione e conferma per ruolo (FIR in viaggio, P10)

Data: 2026-12-04. Stato: accettata.

## Contesto

Chiuso il ciclo di un FIR digitale, il destinatario restituisce all'ente la «quarta copia» (l'xFIR del formulario
`Accettato` o `RespintoAccettatoParzialmente`); l'ente la rende disponibile a produttore, trasportatori e intermediari, che
confermano la presa visione. Il client `RentriCopieClient` c'era ma nessun caso d'uso lo chiamava. L'xFIR e' gia' in
archivio (P9).

## Decisioni

1. **Registro locale `fir_copie_rentri`**: una riga per FIR e per ruolo in cui la NOSTRA azienda compare
   (`DESTINATARIO`/`CARICATA`; `PRODUTTORE`, `TRASPORTATORE`, `INTERMEDIARIO` in `DA_CONFERMARE`/`CONFERMATA`). Unico su
   `(fir, tenant, ruolo)`; coerenza ruolo/stato e stato/data di conferma imposte con CHECK. Niente cancellazioni; la
   presa visione data non si ritira da una riletura.
2. **Restituzione** (`CaricaQuartaCopiaUseCase`): precondizioni locali prima della rete (modulo, FIR non bloccato, stato
   finale, l'azienda e' il destinatario, unita' locale configurata). L'xFIR e' l'ultimo archiviato; si riscarica se lo stato
   del formulario e' cambiato. Idempotente: copia gia' registrata = nessuna chiamata; **400 dell'ente = si cerca la copia
   fra quelle gia' caricate dall'unita' locale e, se c'e', la si registra senza errore** (come il gestionale precedente);
   se non c'e', 409 col motivo dell'ente. Non si deduce «gia' caricata» dal testo dell'errore: e' la ricerca a decidere.
3. **Conferma sempre dell'utente**, per UN ruolo alla volta (`ConfermaCopiaRicevutaUseCase`): chi e' produttore e
   trasportatore dello stesso FIR conferma due volte. **Nessun job conferma.** Se la copia non e' ancora «da confermare» in
   locale si rilegge prima dall'ente (puo' essere stata confermata dal portale).
4. **Riconciliazione**: `AggiornaCopieRentriUseCase`, chiamato dal job di riconciliazione periodica (ogni 6 ore, per
   azienda, best effort e isolato) e dall'azione «aggiorna» del FIR, legge le copie disponibili e le segnala
   (`DA_CONFERMARE`); registra `CONFERMATA` solo cio' che l'ente mostra gia' con la data di presa visione. Le copie di
   formulari senza FIR locale si riferiscono nell'esito ma non si registrano (la FK lo impedisce).
5. **Rotte** (`RentriCopieController`, ruolo effettivo come le altre scritture): `GET fir/:id/copie` (locale, con
   `puoRestituire` e `ruoliDaConfermare`), `POST fir/:id/copie/aggiorna`, `POST fir/:id/copia-digitale`,
   `POST fir/:id/copia-digitale/conferma {ruolo}`, `GET copie/da-confermare`.

## Conseguenze

- Catalogo RLS 107 -> 108. Nessun interruttore nuovo, nessuna chiamata al RENTRI reale: tutto sulla fake.
- Destinatario successivo (P8): il destinatario corrente si legge dall'ente (`dati_destinazioni_successive` del dettaglio, col PROPRIO tenant: l'ultima voce, altrimenti quello di partenza), perche' un successivo puo' essere un altro tenant senza righe locali. Se l'ente non risponde o la voce non ha identita' si ricade sul dato locale; la decisione finale e' dell'ente. Costo: una lettura del dettaglio a ogni apertura del FIR chiuso.
- Errori dell'ente nell'aggiornamento: si assorbono solo 400/403/404 per richiesta; 5xx, timeout, 423/429 fermano il giro (503 con messaggio chiaro dalle rotte).
- Le copie cartacee (P11) restano fuori.
