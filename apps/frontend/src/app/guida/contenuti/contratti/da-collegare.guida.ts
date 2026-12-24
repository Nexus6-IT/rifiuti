import { GuidaPagina } from '../../modello'

export const GUIDA_DA_COLLEGARE: GuidaPagina = {
  rotta: '/legami/da-collegare',
  titolo: 'Da collegare',
  vociDiMenu: ['Da collegare'],
  modulo: 'contratti',
  aCosaServe:
    'Qui colleghi i movimenti del registro a un cliente e al suo listino, per poterli fatturare.',
  cosaVedi: [
    { nome: 'Filtri', testo: 'Per date, cliente, registro, stato e motivo.' },
    { nome: 'Esclusi', testo: 'Mostra solo i movimenti che hai escluso.' },
    { nome: 'Stato', testo: 'Indica a che punto è il collegamento del movimento.' },
    {
      nome: 'Da sistemare',
      testo: 'Spiega che cosa manca, per esempio il prezzo o il cliente.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare e confermare un movimento',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Apri** sulla riga.',
        'Controlla **Cliente da fatturare**, **Contratto**, **Elenco di addebiti** e le righe.',
        'Premi **Conferma**.',
      ],
      risultato: 'Se **Conferma** è spento, sistema prima quello che la finestra elenca.',
    },
    {
      titolo: 'Per confermare più movimenti insieme',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Segna le righe nella prima colonna.',
        'Premi il pulsante **Conferma** con il numero dei legami.',
        'Leggi il riepilogo dei confermati e dei saltati.',
      ],
      risultato: 'Puoi agire su al massimo 500 righe alla volta.',
    },
    {
      titolo: 'Per escludere dei movimenti',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Segna le righe nella prima colonna.',
        'Premi **Escludi**.',
        "Scrivi il **Motivo dell'esclusione (obbligatorio)**.",
        'Premi **Conferma esclusione**.',
      ],
    },
    {
      titolo: 'Per riammettere un movimento escluso',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Scegli **Esclusi**.', 'Premi **Riammetti** sulla riga.'],
    },
    {
      titolo: 'Per aggiornare i prezzi non ancora fatturati',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Aggiorna prezzi**.',
        'Scegli il **Contratto** e premi **Mostra anteprima**.',
        'Controlla le differenze.',
        "Segna **Ho controllato l'anteprima e voglio aggiornare i prezzi** e conferma.",
      ],
      risultato: 'I legami fatturati, a prezzo speciale o con prezzo scritto a mano non cambiano.',
    },
    {
      titolo: 'Per leggere il dettaglio di un movimento',
      ruoli: ['VIEWER'],
      passi: ['Premi **Dettaglio** sulla riga.', 'Leggi cliente, contratto e righe.'],
      risultato: '**Dettaglio** è spento per i movimenti senza legame.',
    },
  ],
  parole: [
    {
      termine: 'Legame',
      significato:
        'Il collegamento tra un movimento, il cliente e le righe di prezzo del suo contratto.',
    },
  ],
  attenzione: [
    "Se l'elenco dice **Fatturazione non attiva**, manca la data in **Fatturazione da**.",
    'Cambiando cliente, contratto o elenco le righe si rigenerano e i prezzi scritti a mano si perdono.',
  ],
  tour: [
    {
      titolo: 'Movimenti in attesa',
      testo: 'Qui trovi i movimenti che aspettano un collegamento col cliente.',
    },
    {
      ancora: 'collegare.filtri',
      titolo: 'Filtri',
      testo: "Restringi l'elenco per date, cliente, registro, stato o motivo.",
      lato: 'bottom',
    },
    {
      ancora: 'collegare.esclusi',
      titolo: 'Esclusi',
      testo: 'Mostra i movimenti esclusi, per riammetterli.',
      lato: 'bottom',
    },
    {
      ancora: 'collegare.prezzi',
      titolo: 'Aggiorna prezzi',
      testo: 'Porta i prezzi non fatturati a quelli del listino.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
    },
    {
      ancora: 'collegare.elenco',
      titolo: 'Elenco',
      testo: 'Ogni riga è un movimento, con il suo stato e cosa manca.',
      lato: 'top',
    },
  ],
  collegate: ['/contratti-clienti', '/clienti/fatturazione'],
  versione: 1,
}
