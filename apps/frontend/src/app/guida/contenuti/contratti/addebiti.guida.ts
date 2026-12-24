import { GuidaPagina } from '../../modello'

export const GUIDA_ADDEBITI: GuidaPagina = {
  rotta: '/clienti/addebiti',
  titolo: 'Archivio addebiti',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Clienti** nel menu e premi **Archivio addebiti**.',
  modulo: 'contratti',
  aCosaServe: 'Qui tieni le voci da addebitare, con i loro prezzi nei sei listini.',
  cosaVedi: [
    { nome: 'Ricerca', testo: 'Cerca per codice o descrizione.' },
    { nome: 'Solo attivi', testo: 'Nasconde gli addebiti disattivati.' },
    { nome: 'Prezzo listino 1', testo: 'Il prezzo di base mostrato in elenco.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un addebito',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo addebito**.',
        'Scrivi **Descrizione** e **Unità di misura**, poi scegli il **Tipo di addebito**.',
        'Scrivi i prezzi nella sezione **Listini**.',
        'Premi **Salva**.',
      ],
      risultato: 'Se lasci vuoto il codice, viene assegnato in automatico.',
    },
    {
      titolo: "Per variare i prezzi dell'archivio",
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Variazione prezzi**.',
        'Scegli il **Tipo di variazione** e compila i campi richiesti.',
        'Premi **Anteprima** e controlla il risultato.',
        'Premi **Applica**, poi **Conferma la variazione**.',
      ],
      risultato: 'La variazione non si annulla e non tocca i contratti.',
    },
    {
      titolo: 'Per disattivare un addebito',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Apri il menu con i tre puntini sulla riga.', 'Scegli **Disattiva** e conferma.'],
    },
    {
      titolo: 'Per trovare un addebito',
      passi: [
        'Scrivi nel campo di ricerca il codice o la descrizione.',
        'Scegli **Solo attivi** per nascondere quelli disattivati.',
      ],
    },
  ],
  attenzione: [
    'Chi può scrivere trova **Elimina** solo sugli addebiti che il programma lascia eliminare.',
  ],
  tour: [
    {
      titolo: "L'archivio",
      testo: 'Qui raccogli le voci da addebitare e i loro prezzi.',
    },
    {
      ancora: 'addebiti.cerca',
      titolo: 'Ricerca',
      testo: 'Trova un addebito per codice o descrizione.',
      lato: 'bottom',
    },
    {
      ancora: 'addebiti.solo-attivi',
      titolo: 'Solo attivi',
      testo: 'Nasconde le voci disattivate.',
      lato: 'bottom',
    },
    {
      ancora: 'addebiti.variazione',
      titolo: 'Variazione prezzi',
      testo: "Cambia insieme i prezzi dell'archivio, con anteprima.",
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
    },
    {
      ancora: 'addebiti.nuovo',
      titolo: 'Nuovo addebito',
      testo: 'Apre la finestra per creare una voce.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'addebiti.elenco',
      titolo: 'Elenco',
      testo: 'Qui leggi codice, descrizione e prezzo di base.',
      lato: 'top',
    },
  ],
  collegate: ['/clienti', '/clienti/tabelle'],
  versione: 1,
}
