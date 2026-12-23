import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_PACCHETTO: GuidaPagina = {
  rotta: '/conservazione/pacchetti/:id',
  titolo: 'Pacchetto di conservazione',
  vociDiMenu: [],
  comeSiArriva: 'Vai a **Pacchetti di conservazione** e premi **Apri** sulla riga del pacchetto.',
  modulo: 'conservazione',
  aCosaServe: 'Qui controlli stato, documenti e cronologia di un pacchetto.',
  cosaVedi: [
    {
      nome: 'Riepilogo',
      testo: 'Stato, tipo, versione, ambiente, periodo, conservatore e ultimo errore.',
    },
    { nome: 'Documenti', testo: 'I file del pacchetto con dimensione e impronta.' },
    { nome: 'Cronologia', testo: 'Che cosa è successo al pacchetto, con data e ora.' },
    { nome: 'Scarica l’indice', testo: 'Scarica il file indice del pacchetto.' },
    { nome: 'Scarica il rapporto', testo: 'Compare quando c’è il rapporto del conservatore.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per scaricare indice e rapporto',
      passi: ['Premi **Scarica l’indice**.', 'Premi **Scarica il rapporto**, se presente.'],
    },
    {
      titolo: 'Per riprovare un pacchetto rifiutato o in errore',
      ruoli: AMMINISTRATORI,
      passi: ['Leggi l’ultimo errore.', 'Premi **Riprova**, se presente.'],
      risultato: 'Nasce una nuova versione del pacchetto, che si apre subito.',
    },
    {
      titolo: 'Per annullare un pacchetto',
      ruoli: AMMINISTRATORI,
      passi: [
        'Scrivi, se vuoi, la **Nota di annullamento (facoltativa)**, senza dati personali.',
        'Premi **Annulla il pacchetto** e conferma.',
      ],
      risultato:
        'I documenti non sono esclusi: alla prossima preparazione nasce una nuova versione.',
    },
    {
      titolo: 'Per riscaricare un xFIR alterato',
      ruoli: AMMINISTRATORI,
      passi: ['Premi **Riscarica xFIR da RENTRI**, se presente.', 'Conferma con **Riscarica**.'],
      risultato: 'La prossima preparazione rifà il pacchetto.',
    },
  ],
  parole: [
    {
      termine: 'Impronta',
      significato: 'Un codice calcolato sul file, che cambia se il file cambia.',
    },
    { termine: 'Indice', significato: 'Il file che elenca il contenuto del pacchetto.' },
  ],
  attenzione: [
    'Con **Bloccato: sorgente alterata** il documento è cambiato: il pacchetto non si può riprovare.',
    'Con la sorgente alterata puoi annullare il pacchetto. Per un FIR riscarica anche l’xFIR.',
    'Si annulla solo un pacchetto **Da versare**, oppure rifiutato o in errore con sorgente alterata.',
    'L’annullamento non si può disfare.',
    'Lo scarico dall’ente dipende da RENTRI, che può non essere attivo o non rispondere.',
  ],
  tour: [
    {
      ancora: 'cons-dett.riepilogo',
      titolo: 'Stato',
      testo: 'Controlla stato, ambiente ed eventuali errori.',
      lato: 'bottom',
    },
    {
      ancora: 'cons-dett.documenti',
      titolo: 'Documenti',
      testo: 'Controlla i file contenuti nel pacchetto.',
      lato: 'top',
    },
    {
      ancora: 'cons-dett.cronologia',
      titolo: 'Cronologia',
      testo: 'Leggi la storia del pacchetto.',
      lato: 'top',
    },
  ],
  collegate: ['/conservazione/pacchetti'],
  versione: 1,
}
