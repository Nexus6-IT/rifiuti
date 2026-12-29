import { GuidaPagina } from '../../modello'

export const GUIDA_RITIRI_GIORNO: GuidaPagina = {
  rotta: '/ritiri/giorno',
  titolo: 'Ritiri del giorno',
  vociDiMenu: [],
  comeSiArriva:
    'La pagina non ha un collegamento nel menu: scrivi nel browser l’indirizzo che finisce con /ritiri/giorno.',
  modulo: 'ritiri',
  aCosaServe: 'Qui vedi, anche da telefono, i ritiri di un giorno in ordine di giro.',
  cosaVedi: [
    { nome: 'Data e Mezzo', testo: 'Scelgono il giorno e, se vuoi, un solo mezzo.' },
    {
      nome: 'Schede dei ritiri',
      testo:
        'Numero nel giro (– se manca), produttore, mezzo, stato, indirizzo, CER, descrizione e quantità. Gli annullati non compaiono.',
    },
    { nome: 'Indirizzo', testo: 'Premendolo si apre la mappa di Google.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per vedere il giro di un mezzo',
      passi: ['Scegli la **Data**.', 'Scegli il **Mezzo**.', 'Leggi i ritiri in ordine.'],
    },
    {
      titolo: 'Per avere il PDF del FIR',
      passi: ['Trova il ritiro.', 'Premi **PDF del FIR**, se compare.'],
    },
    {
      titolo: 'Per segnare un ritiro non eseguito',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Non eseguito** sul ritiro.',
        'Scrivi il **Motivo**.',
        'Premi **Segna non eseguito**.',
      ],
    },
  ],
  attenzione: [
    'Il pulsante **Non eseguito** compare solo sui ritiri programmati senza FIR.',
    'La pagina mostra al massimo 100 ritiri.',
  ],
  tour: [
    {
      titolo: 'Il giro del giorno',
      testo: 'Una scheda per ogni ritiro, pensata anche per lo schermo del telefono.',
    },
    {
      ancora: 'ritiri-giorno.scelta',
      titolo: 'Giorno e mezzo',
      testo: 'Scegli cosa vedere.',
      lato: 'bottom',
    },
    {
      ancora: 'ritiri-giorno.elenco',
      titolo: 'I ritiri',
      testo: 'Ogni scheda ha indirizzo, rifiuto e, se disponibili, PDF del FIR e azioni.',
      lato: 'top',
    },
  ],
  collegate: ['/ritiri'],
  versione: 1,
}
