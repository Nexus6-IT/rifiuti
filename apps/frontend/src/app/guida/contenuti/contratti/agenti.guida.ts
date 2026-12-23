import { GuidaPagina } from '../../modello'

export const GUIDA_AGENTI: GuidaPagina = {
  rotta: '/clienti/agenti',
  titolo: 'Agenti',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Clienti** nel menu e premi **Agenti**.',
  modulo: 'contratti',
  aCosaServe: 'Qui tieni gli agenti che puoi indicare sui clienti e sui contratti.',
  cosaVedi: [
    { nome: 'Ricerca', testo: 'Cerca per nome, partita IVA o codice.' },
    {
      nome: 'Tabella',
      testo: 'Ragione sociale, partita IVA o codice fiscale, numero di clienti e di contratti.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per inserire un agente',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo agente**.',
        "Scrivi la **Ragione sociale**, l'identificativo fiscale e l'indirizzo.",
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per modificare o disattivare un agente',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi la matita per modificare la riga.',
        'Apri il menu con i tre puntini e scegli **Disattiva** se non lavora più con te.',
        'Conferma con **Disattiva**.',
      ],
    },
    {
      titolo: 'Per trovare un agente',
      passi: [
        'Scrivi nel campo di ricerca il nome, la partita IVA o il codice.',
        'Controlla la tabella.',
      ],
    },
  ],
  attenzione: [
    'Un agente disattivato resta sui clienti e sui contratti che lo usano.',
    'Chi può scrivere trova **Elimina** solo sugli agenti che il programma lascia eliminare.',
  ],
  tour: [
    { titolo: 'Gli agenti', testo: 'Qui inserisci e controlli gli agenti.' },
    {
      ancora: 'agenti.cerca',
      titolo: 'Ricerca',
      testo: 'Trova un agente per nome, partita IVA o codice.',
      lato: 'bottom',
    },
    {
      ancora: 'agenti.nuovo',
      titolo: 'Nuovo agente',
      testo: 'Apre la finestra per inserire un agente.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'agenti.elenco',
      titolo: 'Elenco',
      testo: "Ogni riga mostra quanti clienti e contratti ha l'agente.",
      lato: 'top',
    },
  ],
  collegate: ['/clienti'],
  versione: 1,
}
