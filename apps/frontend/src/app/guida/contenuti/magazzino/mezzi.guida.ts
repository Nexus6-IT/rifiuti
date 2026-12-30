import { GuidaPagina } from '../../modello'

export const GUIDA_MEZZI: GuidaPagina = {
  rotta: '/ritiri/mezzi',
  titolo: 'Mezzi',
  vociDiMenu: ['Mezzi'],
  modulo: 'ritiri',
  aCosaServe: 'Qui tieni i mezzi dei ritiri, con portata e abilitazione ADR.',
  cosaVedi: [
    {
      nome: 'Targa e trasportatore',
      testo: 'Un mezzo porta solo i ritiri del suo trasportatore.',
    },
    { nome: 'Portata', testo: 'Quanto può caricare. **ADR** compare sui mezzi abilitati.' },
    { nome: 'Tara', testo: 'Il peso a vuoto, usato dalle pese.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere o cambiare un mezzo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo automezzo**, oppure **Modifica** sulla riga.',
        'Scrivi la **Targa** e scegli il **Trasportatore**.',
        'Scrivi la **Portata (kg)** e segna **Abilitato ADR** se serve.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per togliere un mezzo dai giri',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Modifica** sulla riga.',
        'Togli la spunta da **Automezzo attivo**.',
        'Premi **Salva**.',
      ],
    },
  ],
  parole: [
    { termine: 'ADR', significato: 'Le regole per trasportare merci pericolose su strada.' },
  ],
  attenzione: [
    'Senza portata il mezzo accetta qualsiasi carico, con un avviso nel giro.',
    'Un mezzo senza trasportatore è della tua azienda, se fra i trasportatori ce n’è uno con la tua partita IVA. Se no resta fuori dai giri.',
    'La tara si imposta con il modulo Pese.',
  ],
  tour: [
    {
      ancora: 'mezzi.elenco',
      titolo: 'I mezzi',
      testo: 'Controlla che ognuno abbia trasportatore e portata.',
      lato: 'top',
    },
  ],
  collegate: ['/ritiri/giri', '/autisti'],
  versione: 1,
}
