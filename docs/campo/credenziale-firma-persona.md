# Credenziale di firma RENTRI per persona (app campo, C1)

Manuale breve per l'ufficio e traccia per l'informativa (da far rivedere al consulente privacy
dell'azienda cliente). Decisione e motivazioni: `docs/adr/2026-07-26-firma-fir-firma-remota-rentri.md`
(addendum del 04/12/2026).

## Per l'ufficio

1. La persona fa il **boarding** sul portale RENTRI (QR e PIN) e installa l'app **RENTRI FIR Digitale**.
   Il PIN lo conosce solo lei: WasteFlow non lo chiede e non lo vede mai.
2. Dall'app la persona legge il **codice della credenziale** (9 tra lettere e cifre).
3. Amministrazione, **RENTRI → Credenziali di firma personali → Collega credenziale**: scegli la
   persona, inserisci il codice. WasteFlow lo verifica presso l'ente: deve essere attivo e intestato
   allo stesso codice fiscale della persona.
4. Da quel momento le firme del FIR in viaggio chiedono la conferma **a quella persona** sul suo
   telefono, al posto della persona che ha fatto il boarding dell'azienda. Sul FIR, prima di firmare,
   compare «Firmerai con: la tua credenziale personale» (oppure «la credenziale dell'azienda»), e
   nell'attesa «In attesa della conferma di *Nome Cognome*».
5. **Sostituisci** per un nuovo telefono o un nuovo boarding, **Verifica ora** per rileggere lo stato
   presso l'ente, **Revoca** per scollegare la persona (torna a firmare con la credenziale
   dell'azienda). La revoca non cancella nulla presso l'ente.

Errori che si vedono: *credenziale non intestata a questa persona* (il codice fiscale non coincide),
*non attiva* (bloccata o revocata dall'ente), *già collegata a un'altra persona*, *abbinata
all'azienda* (non può essere personale), *ente non raggiungibile* (non si salva niente, riprova).
Se l'ente rifiuta la credenziale personale **al momento di firmare**, la firma si ferma con
«La tua credenziale di firma non risulta attiva»: non parte una seconda richiesta con la credenziale
dell'azienda. Serve ricollegare la persona.

Un **autista disattivato** perde la credenziale personale in automatico.

## App campo

La scheda «Firma RENTRI» è in sola lettura: «Hai una credenziale personale, verificata il …»,
«Firmi con la credenziale dell'azienda» oppure «Nessuna credenziale: chiedi all'ufficio». Si legge solo
con la rete e non si conserva sul telefono; non mostra il codice e non ha azioni di firma.

## Traccia per l'informativa (autisti e operatori)

- **Che cosa si registra.** Il codice identificativo (`credentials_id`) della credenziale di firma
  della persona, lo stato letto dall'ente, il numero di unità locali abilitate, chi l'ha collegata e
  quando. **Non si registrano** PIN, codice fiscale restituito dall'ente, nome restituito dall'ente
  ed elenco delle unità locali.
- **Perché.** Far firmare i formulari alla persona che ne risponde, e documentare con quale credenziale
  è stata chiesta ciascuna firma.
- **Chi vede i dati.** Gli amministratori dell'azienda (codice completo); gli altri utenti d'ufficio e
  la persona stessa vedono solo l'origine («personale» o «azienda») e la data di verifica.
- **Conservazione.** Nel database dell'azienda, con isolamento per azienda; la credenziale non si
  cancella dall'applicazione (si revoca), per tenere traccia delle firme già apposte.
- **Log.** Codice fiscale, nome e codice completo non finiscono nei log né negli errori; negli audit
  compaiono solo le ultime 3 cifre.
