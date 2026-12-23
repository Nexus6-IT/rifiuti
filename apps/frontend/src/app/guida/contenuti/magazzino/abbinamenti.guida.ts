import { GuidaPagina } from '../../modello'

export const GUIDA_ABBINAMENTI: GuidaPagina = {
  rotta: '/giacenze/abbinamenti',
  titolo: 'Abbinamenti carichi-scarichi R13/D15',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Giacenze** e premi **Abbinamenti R13/D15**.',
  modulo: 'giacenze',
  aCosaServe: 'Qui controlli, per i rifiuti in stoccaggio, da quali carichi proviene ogni scarico.',
  cosaVedi: [
    {
      nome: 'Sede',
      testo: 'Compare con più registri e sceglie di quale sede vedere gli abbinamenti.',
    },
    {
      nome: 'Carichi in stoccaggio',
      testo: 'Per ogni codice CER: quantità, abbinato, residuo, età in giorni e stato.',
    },
    { nome: 'Scarichi', testo: 'Per ogni scarico: stato e carichi usati, a mano o automatici.' },
    { nome: 'Solo da completare', testo: 'Nasconde scarichi abbinati e carichi esauriti.' },
    {
      nome: 'Differenze dal FIFO',
      testo: 'Confronta le scelte salvate con il calcolo automatico rifatto da capo.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per abbinare gli scarichi ancora liberi',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Scegli la **Sede**, se richiesta.',
        'Premi **Abbina con FIFO i non abbinati**: parte subito, senza conferma.',
        'Controlla gli avvisi e lo stato degli scarichi.',
      ],
    },
    {
      titolo: 'Per correggere uno scarico a mano',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Modifica** sulla riga dello scarico.',
        'Scrivi quanto prendere da ogni carico, oppure premi **Usa la proposta FIFO**.',
        'Controlla il **Totale abbinato**: non può superare lo scarico.',
        'Premi **Salva**.',
        'Per togliere tutti gli abbinamenti, premi invece **Scollega lo scarico** e conferma.',
      ],
    },
    {
      titolo: 'Per ricalcolare gli abbinamenti automatici',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: ['Premi **Ricalcola gli automatici**.', 'Premi **Sì, ricalcola**.'],
      risultato: 'Le righe automatiche vengono ricalcolate. Quelle inserite a mano restano.',
    },
  ],
  parole: [
    {
      termine: 'FIFO',
      significato: 'Il calcolo automatico che usa per primi i carichi più vecchi.',
    },
    {
      termine: 'R13/D15',
      significato: 'Le operazioni di stoccaggio che fanno comparire un carico in questa pagina.',
    },
  ],
  attenzione: [
    'Se togli tutti gli abbinamenti di uno scarico, il prossimo ricalcolo lo riabbina.',
    'Se uno scarico ha abbinamenti non modificabili, salvando vengono tolti: la finestra li elenca.',
  ],
  tour: [
    {
      titolo: 'Abbinamenti',
      testo: 'La pagina lega ogni scarico ai carichi in stoccaggio da cui proviene.',
    },
    {
      ancora: 'abbinamenti.fifo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Abbina',
      testo: 'Abbina in automatico gli scarichi ancora liberi.',
      lato: 'bottom',
    },
    {
      ancora: 'abbinamenti.ambito',
      titolo: 'Carichi e scarichi',
      testo: 'Ogni codice CER ha le sue due tabelle.',
      lato: 'top',
    },
    {
      ancora: 'abbinamenti.differenze',
      titolo: 'Differenze',
      testo: 'Apri il confronto con il calcolo automatico.',
      lato: 'top',
    },
  ],
  collegate: ['/giacenze'],
  versione: 1,
}
