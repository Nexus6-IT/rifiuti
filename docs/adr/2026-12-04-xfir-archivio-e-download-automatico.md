# xFIR: archivio per versione e download automatico all'esito finale (FIR in viaggio, P9)

Data: 2026-12-04. Stato: accettata.

## Contesto

Un FIR digitale chiuso presso l'ente deve avere il suo xFIR, il contenitore ASiC-E con tutte le firme, pronto per i passi
successivi (quarta copia P10, trasmissione dei pericolosi P12, conservazione a norma quando ci sara'). Il client
`RentriXfirClient` esisteva ma non era collegato a nulla. L'xFIR cambia a ogni firma.

## Decisioni

1. **Archivio per versione, `fir_xfir_rentri`.** Una riga per contenuto distinto; unico su `(fir, tenant, sha256)`:
   lo stesso contenuto scaricato due volte non crea una riga, ne rinfresca `scaricato_il` e `stato_formulario`
   (l'«ultimo» e' l'ultimo scaricato). Lo ZIP si salva in `BYTEA` tale e quale, senza leggerne il contenuto: in locale
   solo dimensione (3 MB), firma ZIP e hash. La validazione e' solo quella dell'ente (`POST /xfir/valida`), l'esito
   sta sulla versione. Niente cancellazioni; RLS come le altre tabelle del FIR.
2. **Download automatico alla transizione, e ritentativo se manca.** `ArchiviaXfirAEsitoFinale` scatta dopo `applyRentriStato` + `save`,
   in `CompletaOperazioneConFirmaUseCase` e `GetAzioniDisponibiliUseCase`, e solo se lo stato e' PASSATO a `Accettato`
   o `RespintoAccettatoParzialmente`. Cosi' una lettura di `/azioni` su un FIR gia' chiuso non scarica nulla, e un
   respingimento seguito da un nuovo destinatario e da una nuova accettazione produce una nuova versione. Se lo stato
   e' gia' finale ma nessuna versione e' archiviata (primo tentativo fallito), la lettura successiva ritenta, al piu'
   una volta ogni 5 minuti per FIR. Il download NON si attende: parte in coda (`avvia`) e non allunga mai la firma
   ne' la lettura di `/azioni`.
3. **Best effort.** Un errore del download automatico non fa mai fallire l'operazione che ha letto lo stato (la firma
   e' gia' stata acquisita dall'ente): si logga un avviso, l'utente usa «Scarica xFIR».
4. **xFIR filtrato per destinatario = parziale, non archiviato.** `identificativo_destinatario` si passa solo su
   richiesta esplicita (query della rotta); un file parziale non entra nell'archivio del FIR intero. Non si deduce
   da soli «il tenant e' un destinatario successivo»: resta da decidere con la demo (piano §6).
5. **Rotte** (controller dedicato, stesso prefisso `rentri/fir`, ruolo effettivo come le altre scritture):
   `GET :id/xfir` (scarica dall'ente, archivia, stream), `GET :id/xfir/versioni` (locale), `POST :id/xfir/valida`
   (ultima versione; la scarica prima se manca). Sola lettura locale, ammessa anche al VIEWER e senza chiamare
   l'ente: `GET :id/xfir/versioni`, `GET :id/xfir/versioni/:xfirId/contenuto` e `.../versioni/ultima/contenuto`
   (riscarico dall'archivio con l'ente giu' o che non consente piu' il download).

## Conseguenze

- Catalogo RLS 106 -> 107.
- Volume: `BYTEA`, piu' versioni per FIR; se cresce si sposta su storage a oggetti col modulo di conservazione.
- Nessun job nuovo, nessun invio verso il RENTRI reale: tutto provato sulla fake (esteso con il download).
