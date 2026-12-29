import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_CONTINUITA: GuidaPagina = {
  rotta: '/rentri/continuita',
  titolo: 'Continuità RENTRI',
  vociDiMenu: ['Continuità RENTRI'],
  modulo: 'rentri',
  aCosaServe:
    'Qui controlli lo stato dell’ente secondo WasteFlow e segui il lavoro su carta durante un disservizio.',
  cosaVedi: [
    { nome: 'Stato dell’ente', testo: 'Stato di ogni servizio, da quando, e le note.' },
    { nome: 'Storico delle transizioni', testo: 'Come è cambiato lo stato nel tempo.' },
    { nome: 'Periodi di continuità', testo: 'Quando è stata attivata e chiusa, con i motivi.' },
    {
      nome: 'Riallineamento dopo la continuità',
      testo: 'Le cose da recuperare quando il servizio torna.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per attivare la continuità',
      ruoli: ['ADMIN'],
      passi: [
        'Premi **Attiva la continuità**.',
        'Scrivi il motivo, oppure correggi quello proposto.',
        'Premi **Conferma**.',
      ],
      risultato:
        'I FIR si emettono su carta, con i numeri vidimati già in scorta. Senza numeri non si emette.',
    },
    {
      titolo: 'Per chiudere la continuità',
      ruoli: ['ADMIN'],
      passi: ['Premi **Chiudi la continuità**.', 'Premi **Conferma**.'],
      risultato: 'WasteFlow prepara l’elenco di riallineamento.',
    },
    {
      titolo: 'Per dichiarare l’ente non disponibile',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Scegli la voce in **Dichiaro**.',
        'Scrivi un motivo di almeno 10 caratteri.',
        'Premi **Registra la dichiarazione**.',
      ],
      risultato:
        'La dichiarazione vale per tutte le aziende e non attiva la continuità. Resta finché non registri **Revoca**.',
    },
    {
      titolo: 'Per caricare una scansione salvata',
      ruoli: ['ADMIN', 'OPERATOR'],
      passi: [
        'Chiudi prima la continuità, se è ancora attiva.',
        'Premi **Carica la scansione salvata** sulla voce.',
      ],
    },
    {
      titolo: 'Per riprovare una voce in errore',
      ruoli: ['ADMIN', 'OPERATOR'],
      passi: ['Leggi l’errore sotto la voce.', 'Premi **Riprova**.'],
    },
    {
      titolo: 'Per segnare una voce come non dovuta',
      ruoli: ['ADMIN'],
      passi: ['Premi **Segna come non dovuta**.', 'Scrivi il motivo.', 'Premi **Conferma**.'],
    },
    {
      titolo: 'Per vedere il riallineamento di un periodo',
      passi: ['Premi **Mostra il riallineamento** sul periodo.'],
    },
  ],
  attenzione: [
    'Con la continuità attiva, le operazioni che chiamano l’ente vengono rifiutate.',
    'Le operazioni rifiutate sui FIR digitali vanno ripetute dal dettaglio del FIR.',
    'Per i FIR emessi su carta segui il riallineamento.',
    'Il motivo di attivazione è facoltativo solo se il servizio risulta già non disponibile.',
    'Prima che serva, controlla la scorta in **Blocchi e vidimazione RENTRI**.',
    'Le scansioni salvate non si caricano da sole: serve il pulsante.',
    'Una scansione che non serve più resta salvata con un avviso. La elimini dalla pagina **Copie cartacee dei FIR**.',
    'Le scadenze del riallineamento sono solo indicative.',
  ],
  tour: [
    {
      titolo: 'Continuità',
      testo: 'Questa pagina serve quando RENTRI non risponde.',
    },
    {
      ancora: 'rentri-continuita.stato',
      titolo: 'Stato dell’ente',
      testo: 'Controlla quali servizi risultano disponibili.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-continuita.storico',
      titolo: 'Storico',
      testo: 'Qui vedi i cambi di stato.',
      lato: 'top',
    },
    {
      ancora: 'rentri-continuita.periodi',
      titolo: 'Periodi',
      testo: 'Elenco dei periodi di continuità.',
      lato: 'top',
    },
    {
      ancora: 'rentri-continuita.riallineamento',
      titolo: 'Riallineamento',
      testo: 'Qui trovi le voci da recuperare.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/copie-cartacee'],
  versione: 1,
}
