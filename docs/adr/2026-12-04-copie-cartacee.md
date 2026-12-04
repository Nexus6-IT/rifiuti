# Copie cartacee del FIR: caricamento del trasportatore, conferma o respingimento (FIR in viaggio, P11)

Data: 2026-12-04. Stato: accettata.

## Contesto

Per un formulario cartaceo il trasportatore restituisce all'ente la scansione (`POST /copia-cartacea/caricamento`,
asincrono); l'ente la rende disponibile a produttore, trasportatori e intermediari, che la confermano o la respingono
(`PUT /copia-cartacea/conferma/{cf}`). La copia cartacea puo' riguardare un FIR che in WasteFlow non c'e': per questo
vive nella pagina RENTRI e non nel dettaglio del FIR. Il client `RentriCopieClient` c'era; mancavano casi d'uso, rotte e
interfaccia.

## Decisioni

1. **Tabella `fir_copie_cartacee_rentri`**, separata da `fir_copie_rentri` (P10): `fir_id` e' NULLABLE (FK composta
   `(fir_id, tenant_id)`, che con `fir_id` nullo non si applica), una riga per identificativo dell'ente, verso
   (`CARICATA`/`RICEVUTA`) e ruolo. Stati `CARICATA`, `DA_CONFERMARE`, `CONFERMATA`, `RESPINTA`, con CHECK su verso/ruolo/
   stato, sulla coerenza stato/data di conferma, sul tipo (PDF/JPG/PNG) e sulla dimensione (1 byte - 5 MB). Niente
   cancellazioni. **Il documento non si conserva**: solo nome, tipo, dimensione e impronta SHA-256; si scarica
   dall'ente a ogni richiesta. Una tabella a parte perche' i CHECK di P10 legano ruolo e stato in modo diverso (il
   destinatario non c'e' qui, e il respingimento e' uno stato in piu').
2. **Caricamento** (`CaricaCopiaCartaceaUseCase`): le condizioni del contratto si controllano PRIMA di ogni chiamata:
   formato dai magic bytes (mai dal nome; il tipo dichiarato deve coincidere), 5 MB, numero FIR nel pattern del contratto,
   data di emissione non futura, codici fiscali validi, note entro 500 caratteri, modulo attivo, unita' locale presente.
   Se il FIR e' in WasteFlow: guardia dei FIR importati, l'azienda fra i trasportatori (solo se i trasportatori hanno
   un'identita' da confrontare) e niente cartacea quando c'e' una copia digitale caricata e il FIR e' `Accettato`.
   Che la vidimazione non sia annullata lo sa solo l'ente. Idempotenza: la stessa scansione (impronta) per lo stesso
   numero FIR non si ricarica.
3. **Il file non va nei log**: nessun log contiene file, nome o codici fiscali; un errore di rete di axios (che porta
   con se' la richiesta, cioe' il file in base64) si riduce a messaggio, codice e stato prima di risalire.
4. **Conferma o respingimento** (`ConfermaCopiaCartaceaUseCase`): sempre un gesto dell'utente, una riga (ruolo) per volta.
   `respingi` per il contratto annulla una conferma precedente; localmente porta a `RESPINTA`. Una lettura dell'ente che
   mostra la copia «da confermare» non cancella una decisione dell'utente (l'ente non distingue una copia respinta da una
   mai vista); una lettura che mostra la presa visione prevale.
5. **Aggiornamento** (`AggiornaCopieCartaceeRentriUseCase`): solo su richiesta dell'utente («Controlla le copie»); nessun
   job e nessuna chiamata all'apertura della pagina. Verso l'ente solo il codice fiscale; si assorbono solo 400/403/404,
   il resto (423/429, 5xx, timeout) risale e le rotte rispondono 503. Le copie caricate da noi non si rileggono come
   ricevute.
6. **Documento** (`ScaricaCopiaCartaceaUseCase`): dall'ente a ogni richiesta; si controllano dimensione e tipo del
   contenuto (non quello dichiarato dall'ente) e si consegna `attachment` con `nosniff`.
7. **Rotte** (`RentriCopieCartaceeController`, `rentri/copie-cartacee`): `GET` (locale), `POST aggiorna`, `POST`
   (multipart: file `copia` + campo `dati`), `POST :id/conferma {respingi?}`, `GET :id/documento`.

## Conseguenze

- Catalogo RLS 108 -> 109 (da riallineare al merge se P12 aggiunge `fir_trasmissioni_rentri` nello stesso giro).
- Nessun interruttore nuovo, nessuna chiamata al RENTRI reale: tutto sulla fake.
- Punti da provare sulla demo: vedi `docs/contracts/rentri/FEDELTA.md` §8.10.
