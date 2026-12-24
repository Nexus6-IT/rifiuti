import { GuidaPagina } from '../../modello'

export const GUIDA_TABELLE_FATTURAZIONE: GuidaPagina = {
  rotta: '/clienti/tabelle',
  titolo: 'Tabelle di fatturazione',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Clienti** nel menu e premi **Tabelle di fatturazione**.',
  modulo: 'contratti',
  aCosaServe: 'Qui prepari le voci che poi scegli su clienti, contratti e addebiti.',
  cosaVedi: [
    {
      nome: 'Condizioni di pagamento, Conti correnti',
      testo: 'Come si paga e su quale conto.',
    },
    {
      nome: 'Spese e bollo, Registri IVA, Codici IVA',
      testo: 'Voci usate quando si compongono le fatture.',
    },
    { nome: 'Testi di fatturazione', testo: 'Testi pronti da riusare.' },
    {
      nome: 'Categorie e tipi, Motivi di annullo',
      testo: 'Voci per classificare e annullare i contratti dei clienti.',
    },
    {
      nome: 'Gruppi e categorie di addebito',
      testo: "Voci per ordinare l'archivio degli addebiti.",
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere una condizione di pagamento',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri la linguetta **Condizioni di pagamento**.',
        'Premi **Nuova condizione**.',
        'Scrivi i dati nella finestra e salva.',
      ],
    },
    {
      titolo: 'Per modificare o disattivare una voce',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri la linguetta che contiene la voce.',
        'Premi la matita per modificare la riga.',
        'Apri il menu con i tre puntini e scegli **Disattiva** per non usarla più.',
      ],
    },
    {
      titolo: 'Per controllare le voci esistenti',
      passi: ['Scegli la linguetta.', 'Controlla la tabella e la colonna **Stato**.'],
    },
  ],
  attenzione: [
    'Una voce disattivata resta dove è già usata, ma non si sceglie per i nuovi inserimenti.',
    'Chi può scrivere trova **Elimina** solo sulle voci che il programma lascia eliminare.',
  ],
  tour: [
    { titolo: 'Le tabelle', testo: 'Ogni linguetta raccoglie un tipo di voce.' },
    {
      ancora: 'tabelle.schede',
      titolo: 'Linguette',
      testo: "Passa da una tabella all'altra.",
      lato: 'bottom',
    },
    {
      ancora: 'tabelle.nuova',
      titolo: 'Nuova condizione',
      testo: 'Aggiunge una condizione di pagamento.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'tabelle.elenco',
      titolo: 'Elenco',
      testo: 'Qui leggi codice, descrizione e stato delle condizioni.',
      lato: 'top',
    },
  ],
  collegate: ['/clienti', '/clienti/addebiti'],
  versione: 1,
}
