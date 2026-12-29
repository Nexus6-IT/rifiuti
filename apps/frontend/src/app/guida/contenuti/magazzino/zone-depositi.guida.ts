import { GuidaPagina } from '../../modello'

export const GUIDA_ZONE_DEPOSITI: GuidaPagina = {
  rotta: '/ritiri/impostazioni-giri',
  titolo: 'Zone e depositi',
  vociDiMenu: ['Zone e depositi'],
  modulo: 'ritiri',
  aCosaServe: 'Qui indichi le zone di raccolta e il deposito da cui partono i mezzi.',
  cosaVedi: [
    { nome: 'Zone', testo: 'Nome, giorni di raccolta, comuni e mezzi preferiti.' },
    { nome: 'Depositi', testo: 'Per ogni trasportatore, la sede da cui parte e torna il giro.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere o cambiare una zona',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuova zona**, oppure **Modifica** sulla zona.',
        'Scrivi il **Nome** e segna i **Giorni di raccolta**.',
        'Scrivi il nome di un comune e sceglilo dall’elenco.',
        'Segna i **Mezzi preferiti**, se servono.',
        'Premi **Salva zona**.',
      ],
    },
    {
      titolo: 'Per eliminare una zona',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Elimina** sulla zona.', 'Premi **Elimina** nella finestra.'],
    },
    {
      titolo: 'Per cambiare un deposito',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Scegli una sede accanto al trasportatore.'],
      risultato: 'La scelta si salva subito.',
    },
    {
      titolo: 'Per controllare dov’è un deposito',
      passi: ['Premi **Punto sulla mappa** sotto il deposito.', 'Guarda il punto sulla mappa.'],
      risultato: 'Senza un punto i chilometri si contano solo fra le tappe.',
    },
  ],
  attenzione: [
    'Un ritiro fuori dai giorni della sua zona si pianifica lo stesso, con un avviso.',
    'I mezzi preferiti sono una preferenza, non un obbligo.',
  ],
  tour: [
    {
      titolo: 'Zone e depositi',
      testo: 'Con queste impostazioni la proposta dei giri segue le tue abitudini.',
    },
    {
      ancora: 'zone.nuova',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Nuova zona',
      testo: 'Raggruppa i comuni che servi negli stessi giorni.',
      lato: 'bottom',
    },
    {
      ancora: 'zone.depositi',
      titolo: 'Depositi',
      testo: 'Scegli da dove parte ogni trasportatore.',
      lato: 'top',
    },
  ],
  collegate: ['/ritiri/giri', '/ritiri/mezzi', '/ritiri/coordinate'],
  versione: 1,
}
