# Trasbordo parziale: il FIR figlio, l'ordine delle scritture e la compensazione

Data: 2026-11-28. Stato: accettata (su fake RENTRI; da verificare sul demo prima di accendere il reale).
Piano: `FIR in viaggio P7`, decisione D6 (numero vidimato dalla scorta, ADR
`2026-11-28-numero-vidimato-e-progressivo-locale.md`).

## Decisione

Il trasbordo parziale passa una PARTE del rifiuto a un altro trasportatore e crea un secondo formulario (il figlio).

1. **Il figlio e' un FIR locale vero**: stesso rifiuto, produttore e destinatario dell'origine, quantita'
   trasbordata, trasportatore scelto dall'anagrafica. Si crea con `CreateFIRUseCase` e si emette con
   `EmettiFIRUseCase`: stesse regole, stessa firma del produttore e **stesso consumo del numero vidimato dalla
   scorta nella stessa transaction** (ADR 2026-11-28). Nessun numero doppio, nessun numero inventato.
2. **Ordine delle scritture verso l'ente**: figlio (creazione con `trasbordo_parziale_origine`, SENZA `produttore`:
   regola del contratto) e SOLO DOPO `POST /{origine}/trasbordo-parziale` col numero del figlio.
3. **Il legame figlio -> origine nasce alla creazione del figlio**, prima di qualunque chiamata all'ente
   (colonne `rentri_trasbordo_origine_*` di `firs`, FK composta `(id, tenant_id)`; nessuna tabella nuova, RLS e
   catalogo invariati). Il corpo di creazione e' quello del figlio perche' `CostruisciPayloadRentri` legge il legame.
4. **Il figlio non si trasmette da solo all'emissione**: `TrasmettiFIRSecondoModalitaUseCase` lo salta
   (`FIGLIO_TRASBORDO_PARZIALE`) e lo trasmette l'operazione, in sequenza. Una trasmissione accodata in parallelo (in
   IBRIDA in attesa di conferma) romperebbe l'ordine.
5. **Compensazione** (nessuna transazione distribuita):
   - se il figlio non nasce (creazione, emissione, trasmissione) l'origine non si tocca;
   - se il legame non si scrive il figlio appena creato si annulla (mai emesso come FIR ordinario);
   - se l'origine rifiuta, o l'esito e' incerto (409 dedicato, decisione 21/11), il figlio RESTA con l'avviso
     «trasbordo non dichiarato»; un nuovo trasbordo e' bloccato finche' non si chiude, e «Riprova» porta avanti LO
     STESSO figlio (emissione, trasmissione e dichiarazione sono idempotenti), mai un secondo.
6. **L'ente e' l'autorita'**: prima di ogni POST si legge `dati_trasbordi_parziali`; se il trasbordo del figlio c'e'
   gia' non si reinvia; un invio senza esito dentro la finestra di attesa e' «in verifica» (409).
7. **La firma e' del trasportatore che dichiara il trasbordo** (descrizione dello stato `FirmaTrasbordoParziale`),
   non del nuovo trasportatore come nel trasbordo totale: passa dal ciclo comune, controllata contro `/azioni` e
   contro lo storico locale.

## Limiti dichiarati

- **Serve la scorta vidimata**: in MANUALE, senza certificato o senza sede principale il figlio non nasce (409
  `TRASBORDO_PARZIALE_SENZA_NUMERO_VIDIMATO`, nessuna scrittura). In quei casi il numero lo assegna l'ente alla
  trasmissione manuale, e il trasbordo parziale richiederebbe un flusso diverso. Decisione da confermare.
- La quantita' residua si calcola dal FIR locale (`rifiuto.quantita`) meno i figli; non dalla copia `dichiarato`
  accettata dall'ente con `/quantita`.
- La fake non verifica che il figlio esista prima della dichiarazione, ne' che la residua sia minore della quantita'
  d'origine: ipotesi da verificare sul demo (`docs/contracts/rentri/FEDELTA.md` §8.6).
- Il conteggio dei FIR per l'abbonamento (`SubscriptionEnforcementService`, usato dal controller `fir`) non si applica
  al figlio: nasce da un'operazione RENTRI, non dalla creazione manuale.
