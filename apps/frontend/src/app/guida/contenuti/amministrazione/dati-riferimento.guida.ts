import { GuidaPagina } from '../../modello'

export const GUIDA_DATI_RIFERIMENTO: GuidaPagina = {
  rotta: '/reference-data',
  titolo: 'Dati di riferimento',
  vociDiMenu: ['Dati di riferimento'],
  modulo: 'reference_data',
  ruoli: ['SUPER_ADMIN'],
  aCosaServe:
    'Qui controlli e aggiorni le tabelle comuni a tutte le aziende: ATECO, nazioni, province e comuni.',
  cosaVedi: [
    { nome: 'Conteggi', testo: 'Quante voci ha ogni tabella, con **Popolato** o **Vuoto**.' },
    { nome: 'Ricerca', testo: 'Cerca un comune oppure un codice ATECO.' },
    { nome: 'Aggiorna dati', testo: 'Ricarica le tabelle dalle loro sorgenti.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per cercare un comune o un codice ATECO',
      passi: [
        'Scegli **Comuni** o **ATECO**.',
        'Scrivi il testo nel campo **Cerca**.',
        'Premi **Cerca** e leggi i risultati.',
      ],
    },
    {
      titolo: 'Per aggiornare le tabelle',
      passi: [
        'Scegli il **Dataset**, oppure **Tutti i dataset**.',
        'Premi **Aggiorna dati** e poi **Aggiorna** nella finestra di conferma.',
        'Premi più tardi **Aggiorna stato** per vedere i nuovi conteggi.',
      ],
    },
  ],
  attenzione: [
    'L’aggiornamento sovrascrive i dati esistenti.',
    'Il lavoro continua in sottofondo e può richiedere alcuni minuti.',
  ],
  tour: [
    { titolo: 'Dati di riferimento', testo: 'Qui curi le tabelle comuni.' },
    {
      ancora: 'riferimento.stato',
      titolo: 'Aggiorna stato',
      testo: 'Rilegge i conteggi delle tabelle.',
      lato: 'bottom',
    },
    {
      ancora: 'riferimento.ricerca',
      titolo: 'Ricerca',
      testo: 'Cerca un comune o un codice ATECO.',
      lato: 'bottom',
    },
    {
      ancora: 'riferimento.aggiorna',
      titolo: 'Aggiorna dati',
      testo: 'Ricarica una tabella o tutte.',
      lato: 'top',
    },
  ],
  versione: 1,
}
