import { GuidaPagina } from '../../modello'

export const GUIDA_ACCESSO_NEGATO: GuidaPagina = {
  rotta: '/permissions/denied',
  titolo: 'Accesso non consentito',
  vociDiMenu: [],
  comeSiArriva: 'Compare quando apri una pagina riservata al super amministratore.',
  aCosaServe: 'Dice quale pagina non puoi aprire e qual è il tuo ruolo.',
  cosaVedi: [
    { nome: 'Avviso', testo: 'Il nome della pagina negata e il tuo ruolo attuale.' },
    { nome: 'Cosa puoi fare', testo: 'Come chiedere l’accesso o tornare indietro.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per continuare a lavorare',
      passi: ['Premi **Torna indietro** oppure **Vai alla dashboard**.'],
    },
    {
      titolo: 'Per chiedere l’accesso',
      passi: [
        'Scrivi all’amministratore della tua azienda.',
        'Premi in alternativa **contatta il supporto** per inviare una email.',
      ],
    },
  ],
  tour: [
    {
      ancora: 'negato.avviso',
      titolo: 'Perché sei qui',
      testo: 'Leggi quale pagina non puoi aprire.',
      lato: 'bottom',
    },
    {
      ancora: 'negato.passi',
      titolo: 'Cosa puoi fare',
      testo: 'Trova qui come chiedere l’accesso.',
      lato: 'top',
    },
    {
      ancora: 'negato.dashboard',
      titolo: 'Torna al lavoro',
      testo: 'Ti riporta alla dashboard.',
      lato: 'top',
    },
  ],
  versione: 1,
}
