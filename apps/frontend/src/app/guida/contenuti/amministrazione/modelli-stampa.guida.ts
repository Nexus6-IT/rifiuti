import { GuidaPagina } from '../../modello'

export const GUIDA_MODELLI_STAMPA: GuidaPagina = {
  rotta: '/impostazioni/modelli-stampa',
  titolo: 'Modelli di stampa',
  vociDiMenu: ['Modelli di stampa'],
  modulo: ['fir', 'ritiri'],
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe: 'Qui prepari logo, testi e colori per i FIR e la distinta dei ritiri.',
  cosaVedi: [
    { nome: 'Elenco', testo: 'Nome, ambito, numero di copie e modello predefinito.' },
    { nome: 'Ambito', testo: '**Generale**, **FIR** o **Distinta dei ritiri**.' },
    {
      nome: 'Predefinito',
      testo: 'Il modello usato per il suo ambito quando non ne scegli un altro.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un modello',
      passi: [
        'Premi **Nuovo modello**.',
        'Scrivi il **Nome** e scegli l’**Ambito**.',
        'Scrivi i testi di intestazione e piè di pagina, se servono.',
        'Carica il logo, PNG o JPEG di massimo 256 KB.',
        'Controlla l’anteprima e premi **Salva**.',
      ],
      risultato: 'Il modello nuovo non è ancora predefinito.',
    },
    {
      titolo: 'Per rendere un modello predefinito',
      passi: ['Premi il pulsante con i tre puntini sulla riga.', 'Scegli **Rendi predefinito**.'],
    },
    {
      titolo: 'Per eliminare un modello',
      passi: ['Premi il pulsante con i tre puntini sulla riga.', 'Scegli **Elimina** e conferma.'],
    },
  ],
  attenzione: [
    'Senza un predefinito **FIR**, il FIR usa il predefinito **Generale**.',
    'Se cambi l’ambito di un modello, non è più predefinito.',
    'Senza alcun modello i documenti si stampano con l’impaginazione standard.',
    'Le copie vanno da 1 a 4 e riguardano il FIR.',
  ],
  tour: [
    { titolo: 'Modelli di stampa', testo: 'Qui decidi l’aspetto dei documenti stampati.' },
    {
      ancora: 'stampa.nuovo',
      titolo: 'Nuovo modello',
      testo: 'Apre la finestra con l’anteprima.',
      lato: 'bottom',
    },
    {
      ancora: 'stampa.elenco',
      titolo: 'Elenco',
      testo: 'Controlla quale modello è predefinito.',
      lato: 'top',
    },
  ],
  collegate: ['/fir', '/ritiri'],
  versione: 1,
}
