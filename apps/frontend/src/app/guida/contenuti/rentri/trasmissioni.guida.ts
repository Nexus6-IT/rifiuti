import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_TRASMISSIONI: GuidaPagina = {
  rotta: '/rentri/trasmissioni',
  titolo: 'Trasmissioni pericolosi',
  vociDiMenu: ['Trasmissioni pericolosi'],
  modulo: 'rentri',
  aCosaServe: 'Qui segui l’invio all’ente dei dati dei FIR con rifiuti pericolosi già accettati.',
  cosaVedi: [
    {
      nome: 'FIR da trasmettere',
      testo: 'FIR accettati ancora senza trasmissione, con i giorni passati.',
    },
    {
      nome: 'Trasmissioni effettuate',
      testo: 'Stato, date ed eventuale errore di ogni trasmissione, con filtri per numero e stato.',
    },
    {
      nome: 'Oltre il termine indicativo',
      testo: 'Un promemoria, non un termine di legge confermato.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per trasmettere i dati di un FIR',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Trasmetti i dati** sul FIR.',
        'Scrivi il numero del produttore solo se trasmetti per lui come primo trasportatore.',
        'Premi **Trasmetti**.',
      ],
    },
    {
      titolo: 'Per ritrasmettere',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Ritrasmetti** sulla riga.', 'Premi **Trasmetti** nella finestra.'],
      risultato: 'Se era già trasmessa, la nuova annulla e sostituisce la precedente.',
    },
    {
      titolo: 'Per annullare una trasmissione',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Annulla trasmissione** sulla riga.',
        'Conferma con **Annulla la trasmissione**.',
      ],
    },
    {
      titolo: 'Per cercare una trasmissione',
      passi: ['Scrivi il **Numero FIR** o scegli lo stato.', 'Premi **Cerca**.'],
    },
  ],
  attenzione: [
    'L’annullamento presso l’ente non si può disfare.',
    'La trasmissione parte solo quando la chiedi tu.',
    'Se un tentativo è rimasto senza esito su una sede che l’ente rifiuta, **Trasmetti lo stesso** invia dalla principale. I dati possono risultare doppi.',
    '**Ritrasmetti** compare solo sulle righe Trasmessa o Interrotta.',
    'Per una trasmissione Non riuscita, riparti da **FIR da trasmettere**.',
    'Trasmettere e annullare è rifiutato mentre la continuità RENTRI è attiva.',
    'I dati si prendono dall’ultimo xFIR archiviato.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  parole: [{ termine: 'xFIR', significato: 'Il file del formulario digitale.' }],
  tour: [
    {
      titolo: 'Rifiuti pericolosi',
      testo: 'Qui trasmetti i dati dei FIR accettati e controlli cosa è già partito.',
    },
    {
      ancora: 'rentri-trasmissioni.nota',
      titolo: 'Nota',
      testo: 'Leggi come funziona il promemoria.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-trasmissioni.da-fare',
      titolo: 'Da trasmettere',
      testo: 'Controlla quali FIR aspettano.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-trasmissioni.registro',
      titolo: 'Effettuate',
      testo: 'Qui controlli stati ed errori.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/continuita'],
  versione: 1,
}
