import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_CERTIFICATO: GuidaPagina = {
  rotta: '/rentri/certificato',
  titolo: 'Certificato RENTRI',
  vociDiMenu: ['Certificato RENTRI'],
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe:
    "Qui carichi, sostituisci o togli il certificato che l'azienda usa per collegarsi a RENTRI.",
  cosaVedi: [
    {
      nome: 'Stato',
      testo:
        'Dice se il certificato è **Configurato** e mostra **Client ID**, **Ambiente** e il numero dell’operatore.',
    },
    {
      nome: 'Carica certificato',
      testo: 'Il modulo per caricare un file .p12 o .pfx, oppure per incollare il testo PEM.',
    },
    {
      nome: 'Collegamenti in alto',
      testo:
        'Portano a **Sedi RENTRI**, **Credenziali di firma personali**, **Modalità di legame RENTRI** e **Formulari da agganciare**.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per caricare un certificato da file',
      passi: [
        'Scrivi il codice in **Client ID (identificativo operatore)**.',
        'Scegli **Demo** o **Produzione** in **Ambiente**.',
        'Scegli **File PKCS#12 (.p12/.pfx)** in **Modalità**.',
        'Carica il file e scrivi la **Passphrase**.',
        'Premi **Salva certificato**.',
      ],
      risultato: 'La sezione **Stato** mostra **Configurato**.',
    },
    {
      titolo: 'Per caricare un certificato in formato testo',
      passi: [
        'Scrivi il codice in **Client ID (identificativo operatore)**.',
        'Scegli **Demo** o **Produzione** in **Ambiente**.',
        'Scegli **PEM (incolla)** in **Modalità**.',
        'Copia il testo in **Certificato (PEM)** e in **Chiave privata (PEM)**.',
        'Premi **Salva certificato**.',
      ],
    },
    {
      titolo: 'Per leggere le unità locali da RENTRI',
      passi: [
        'Scrivi il numero in **Numero di iscrizione dell’operatore**.',
        'Carica il certificato come sopra, anche se è lo stesso di prima.',
        'Premi **Salva certificato**.',
      ],
      risultato: 'La pagina delle unità locali può leggere i dati dall’ente.',
    },
    {
      titolo: 'Per togliere il certificato',
      passi: ['Premi **Rimuovi certificato**.', 'Conferma la rimozione nella finestra.'],
      risultato:
        'Senza certificato le trasmissioni a RENTRI non funzionano, finché non ne carichi uno nuovo.',
    },
  ],
  parole: [
    {
      termine: 'Passphrase',
      significato: 'La parola segreta che protegge il file del certificato.',
    },
    { termine: 'PEM', significato: 'Il certificato e la chiave scritti come testo.' },
  ],
  attenzione: [
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
    "La scelta in **Ambiente** viene salvata, ma da sola non cambia il server dell'ente usato da WasteFlow.",
    'Un certificato scaduto, o che non corrisponde alla chiave, viene rifiutato.',
    'La chiave privata non viene più mostrata dopo il salvataggio.',
    'Sostituendo il certificato restano i numeri di iscrizione di operatore e unità locale, e la credenziale di firma.',
    'Se cambi **Ambiente** su un certificato già salvato, WasteFlow chiede conferma: i numeri di iscrizione e la credenziale di firma dell’altro ambiente si cancellano.',
    'Rimuovendo il certificato perdi anche quei due numeri di iscrizione e la credenziale di firma.',
    'Con la modalità Automatica o Ibrida, i formulari fermi per certificato mancante vengono rimessi in invio.',
  ],
  tour: [
    {
      titolo: 'Certificato RENTRI',
      testo: 'Qui gestisci il certificato con cui l’azienda si collega a RENTRI.',
    },
    {
      ancora: 'rentri-certificato.collegamenti',
      titolo: 'Altre pagine RENTRI',
      testo: 'Da qui apri sedi, credenziali, modalità di legame e formulari.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-certificato.stato',
      titolo: 'Stato',
      testo: 'Controlla se il certificato è già configurato.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-certificato.modulo',
      titolo: 'Caricamento',
      testo: 'Qui carichi un certificato nuovo o sostituisci quello presente.',
      lato: 'top',
    },
    {
      ancora: 'rentri-certificato.salva',
      titolo: 'Salva',
      testo: 'Il pulsante si accende quando i campi necessari sono compilati.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/sedi', '/rentri/modalita-legame', '/rentri/credenziali-persona'],
  versione: 1,
}
