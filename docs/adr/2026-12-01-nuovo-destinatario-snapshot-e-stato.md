# ADR 2026-12-01 — Nuovo destinatario di un FIR respinto (FIR in viaggio, P8)

Stato: accettata (piano `docs/superpowers/plans/2026-11-18-rentri-fir-viaggio.md`, P8).

## Contesto

Dopo `RespintoAccettatoParzialmente` il produttore, o il trasportatore che ha in carico il rifiuto, puo' indicare
un nuovo destinatario (`POST /{numero_fir}/destinatario`, contratto r. 1393). Tre punti non erano decisi dal piano
nel dettaglio e hanno una scelta di progetto.

## Decisioni

1. **Il destinatario successivo non sostituisce quello di partenza.** Il destinatario del FIR e' firmato
   all'emissione e sta nell'hash di integrita': non si tocca. I successivi stanno in una tabella nuova,
   `fir_destinatari_successivi`, con `ordine`, snapshot (denominazione, CF, indirizzo), il corpo inviato e
   l'id dell'evento di invio. Il FIR ne conserva piu' di uno.
2. **Nessuno snapshot prima dell'esito positivo dell'ente** (come la tratta del trasbordo totale, P6). L'invio e'
   non idempotente (aggiunge una voce): niente ritentativo cieco, esito incerto = «Verifica con l'ente», che crea
   lo snapshot una sola volta. La chiave di idempotenza e' la riga INVIATA dello storico (`evento_invio_id`,
   unica per FIR), non il contenuto: lo stesso destinatario puo' legittimamente tornare piu' volte.
3. **Riconciliazione per conteggio e identita'.** Un invio senza esito e' «presente» se l'ente mostra PIU'
   destinatari successivi di quelli registrati qui (non annullati) e l'ULTIMO ha lo stesso CF (o sito iscritto)
   dell'inviato. Se ne mostra di piu' ma l'ultimo e' diverso, non si adotta nulla.
4. **Un reset non cancella.** Il reset presso l'ente di un destinatario non ancora firmato (stato prima:
   `FirmaDestinatarioSuccessivo`) segna `annullato_il` sull'ultimo destinatario non annullato: resta come traccia e
   il prossimo invio prende l'ordine dopo. Per questo la tabella non ha DELETE per i ruoli applicativi.
5. **Stato del FIR.** `RespintoAccettatoParzialmente` resta CONSEGNATO, ma `FIR.applyRentriStato` riapre il FIR a
   IN_TRANSITO quando l'ente passa a `FirmaDestinatarioSuccessivo` o `FirmaAccettazioneSuccessiva`, o a
   `InserimentoAccettazione` subito dopo un respingimento noto. Sono stati che esistono solo dopo un
   respingimento: una lettura obsoleta di un qualunque altro stato non riapre mai un FIR CONSEGNATO. Un esito
   finale (`Accettato`, o un nuovo respingimento) lo richiude.
6. **Firma e accettazione.** La firma dei dati la chiede solo chi ha `AcquisizioneFirmaDestinatarioSuccessivo` in
   `/azioni` per il proprio CF: chi puo' firmare lo decide l'ente, non una deduzione locale. L'accettazione del nuovo
   destinatario e' quella esistente (`AccettaORespingiFIRUseCase`): `/azioni` la propone da `InserimentoAccettazione`
   e la firma e' generica (`acquisizione-firma`), qualunque sia lo stato di firma.

## Conseguenze

- La forma «sito iscritto» del contratto non e' usata: il registro non ha il numero di iscrizione dell'unita'
  locale del destinatario. Si usa sempre la forma completa dal registro.
- Le macchine a stati della fake sono ipotesi dedotte dai nomi (FEDELTA.md §8.7): da verificare sulla demo.
- Rollback della migration: `DROP TABLE fir_destinatari_successivi` (solo prima dell'uso).
