import { GuidaPagina } from '../../modello'

export const GUIDA_CLIENTI: GuidaPagina = {
  rotta: '/clienti',
  titolo: 'Clienti',
  vociDiMenu: ['Clienti'],
  modulo: 'contratti',
  aCosaServe: 'Qui tieni i clienti a cui fatturi e le loro condizioni di pagamento.',
  cosaVedi: [
    { nome: 'Ricerca', testo: 'Cerca per nome, partita IVA o codice.' },
    {
      nome: 'Agenti, Tabelle di fatturazione, Archivio addebiti',
      testo: 'Tre pulsanti che aprono le pagine di supporto ai clienti.',
    },
    {
      nome: 'Tabella',
      testo:
        'Ragione sociale, partita IVA o codice fiscale, numero di contratti e se il cliente è attivo.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per inserire un cliente',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo cliente**.',
        "Scrivi la **Ragione sociale**, l'identificativo fiscale e l'indirizzo.",
        'Scrivi **Nome** e **Cognome** se la finestra li chiede per una persona senza partita IVA.',
        'Scegli le condizioni nelle sezioni **Pagamento** e **Fiscale**.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per modificare un cliente',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi la matita sulla riga.',
        'Cambia i campi e premi **Salva**.',
        'Per cambiare gli indirizzi, premi **Sedi**.',
      ],
    },
    {
      titolo: 'Per disattivare o eliminare un cliente',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri il menu con i tre puntini sulla riga.',
        'Scegli **Disattiva** oppure **Elimina**.',
        'Conferma nella finestra.',
      ],
    },
    {
      titolo: 'Per trovare un cliente',
      passi: [
        'Scrivi nel campo di ricerca il nome, la partita IVA o il codice.',
        'Controlla la tabella.',
      ],
    },
  ],
  parole: [
    {
      termine: 'Codice destinatario SDI',
      significato: 'Il codice di sette caratteri usato per la fattura elettronica.',
    },
  ],
  attenzione: [
    '**Elimina** compare solo se nessun contratto usa il cliente.',
    'La **PEC per la fattura elettronica** si scrive solo senza codice destinatario o con 0000000.',
    'Un cliente disattivato resta sui contratti che lo usano, ma non si sceglie per quelli nuovi.',
    'In modifica la partita IVA e il codice fiscale non si cambiano.',
  ],
  tour: [
    { titolo: 'I clienti', testo: 'Qui inserisci e controlli i clienti a cui fatturi.' },
    {
      ancora: 'clienti.cerca',
      titolo: 'Ricerca',
      testo: 'Trova un cliente per nome, partita IVA o codice.',
      lato: 'bottom',
    },
    {
      ancora: 'clienti.collegamenti',
      titolo: 'Pagine collegate',
      testo: 'Da qui apri agenti, tabelle di fatturazione e archivio addebiti.',
      lato: 'bottom',
    },
    {
      ancora: 'clienti.nuovo',
      titolo: 'Nuovo cliente',
      testo: 'Apre la finestra per inserire un cliente.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'clienti.elenco',
      titolo: 'Elenco',
      testo: 'Ogni riga è un cliente, con il numero dei suoi contratti.',
      lato: 'top',
    },
  ],
  collegate: ['/clienti/tabelle', '/clienti/agenti', '/clienti/addebiti', '/contratti-clienti'],
  versione: 1,
}
