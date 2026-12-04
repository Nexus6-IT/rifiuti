# Trasmissione dei dati dei FIR con rifiuti pericolosi (FIR in viaggio, P12)

Data: 2026-12-04. Stato: accettata.

## Contesto

Per i formulari digitali dei rifiuti pericolosi i soggetti coinvolti trasmettono all'ente i dati estratti dall'xFIR
(`/trasmissioni/operatore/...`). Il client `RentriTrasmissioniClient` c'era dal ciclo R, ma nessun caso d'uso lo chiamava
(un'audit del 2026-09-10 lo segnalava come «falso positivo»: il codice conteneva `trasmissioni` ma mai la rotta
dell'ente). L'xFIR e' in archivio da P9.

## Decisioni

1. **Registro locale `fir_trasmissioni_rentri`**: una riga per tentativo (`ESTRATTA`, `TRASMESSA`, `ANNULLATA`,
   `ERRORE`), con `sostituita_da_id` per la sostituzione. **Indice unico parziale: al piu' una `TRASMESSA` per FIR e
   unita' locale.** Niente cancellazioni; FK composta `(fir, tenant)` e FK composta su se' stessa.
2. **Trasmissione sempre MANUALE (D7)**: `TrasmettiFirPericolosoUseCase` si lancia solo da un gesto dell'utente. Nessun
   job la lancia, nessun interruttore e' toccato. I dati si inviano **cosi' come l'ente li ha estratti** dall'xFIR (non si
   ricostruiscono in locale: un mappatore a mano e' esattamente la fonte di divergenze che il contratto evita).
3. **Precondizioni locali prima della rete**: modulo attivo, FIR legato e non bloccato, rifiuto pericolosi (codice EER con
   asterisco **o** HP indicate), formulario `Accettato`/`RespintoAccettatoParzialmente`, l'azienda compare fra i soggetti
   del FIR, unita' locale configurata. Un FIR gia' trasmesso richiede `sostituisci: true` (409 `TRASMISSIONE_GIA_PRESENTE`
   altrimenti): niente doppio invio per distrazione.
4. **«Per conto del produttore»**: solo il primo trasportatore e solo se il numero FIR risulta dalla scorta vidimata
   dell'azienda (`rentri_numeri_vidimati`, r. 5149 del contratto). Il numero di iscrizione dell'unita' locale del produttore
   lo indica l'utente (non e' un dato che abbiamo).
5. **Sostituzione**: la nuova trasmissione annulla e sostituisce la precedente SENZA chiamare `annulla` (lo fa l'ente
   stesso, r. 5302): in locale la riga precedente passa a `ANNULLATA` con `sostituita_da_id`, nella stessa transazione che
   promuove la nuova. Un invio fallito lascia intatta quella in vigore.
6. **Annullamento** (`DELETE rentri/trasmissioni/:id`): non reversibile presso l'ente. Il 400 dell'ente si legge come
   «gia' annullata» (unica condizione di Bad Request lasciata intendere dal contratto) e allinea il registro.
7. **Avviso nello scadenzario, senza job**: una voce del cruscotto («FIR con rifiuti pericolosi da trasmettere»,
   `RaccogliIndicatoriAzioneUseCase`) con il conteggio e il piu' vecchio. Informativa; avviso se qualcuno e' oltre il
   termine indicativo. Nessuna email, nessuna notifica.

## Termine: NON CONFERMATO

Il termine entro cui trasmettere non compare nel contratto API, in `docs/` ne' nei piani; le fonti trovate sono
secondarie e discordanti (date e termini cambiati piu' volte; sanzioni segnalate come sospese). Si usa quindi un
**default prudente di 5 giorni dall'accettazione**, configurabile con `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`
(`GIORNI_AVVISO_TRASMISSIONE_PERICOLOSI_DEFAULT`). L'interfaccia lo chiama «termine indicativo» e nessun testo parla di
scadenza di legge o di sanzioni. **Da sostituire con il termine del D.M. 59/2023 e dei decreti direttoriali dopo averli
riletti sul testo ufficiale.** La data di accettazione non e' un campo del FIR: si usa il primo xFIR finale archiviato e,
senza, `updated_at` (stima per difetto del ritardo).

## Conseguenze

- Catalogo RLS 108 -> 109. Nuova variabile d'ambiente facoltativa `RENTRI_TRASMISSIONE_PERICOLOSI_GIORNI`.
- Non si legge l'elenco delle trasmissioni dall'ente: l'elenco della pagina e' il registro locale (le trasmissioni fatte
  dal portale non compaiono). Da decidere con la demo se serve una riconciliazione.
- Le varianti `soggetto-delegato` e i path deprecati restano fuori.
