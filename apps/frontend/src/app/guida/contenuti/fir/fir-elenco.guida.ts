import { GuidaPagina } from '../../modello'

export const GUIDA_FIR_ELENCO: GuidaPagina = {
  rotta: '/fir',
  titolo: 'Gestione FIR',
  vociDiMenu: ['FIR'],
  modulo: 'fir',
  aCosaServe: 'Qui vedi i formulari dei rifiuti, ne crei di nuovi e ne segui lo stato.',
  cosaVedi: [
    {
      nome: 'Cerca',
      testo:
        'Mostra solo i formulari con ciò che scrivi nel numero, anche di RENTRI, nel produttore, nel destinatario o nel CER.',
    },
    {
      nome: 'Filtra per stato',
      testo: 'Mostra solo i formulari in Bozza, Emesso, In transito, Consegnato o Annullato.',
    },
    {
      nome: 'Tabella',
      testo: 'Numero, codice CER, quantità, stato, data di creazione e pulsanti delle azioni.',
    },
    {
      nome: 'RENTRI',
      testo:
        'Con il modulo RENTRI mostra lo stato dell’invio o il numero del formulario su RENTRI.',
    },
    { nome: 'Esporta', testo: 'Crea un file PDF o Excel di tutto l’elenco, su tutte le pagine.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per aprire un formulario',
      passi: ['Premi il suo numero nella prima colonna.'],
      risultato: 'Si apre il dettaglio del formulario.',
    },
    {
      titolo: 'Per creare un formulario in bozza',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo FIR**.',
        'Scegli **Produttore**, **Trasportatore** e **Destinatario**.',
        'Scegli il **Codice CER** e scrivi la **Quantità dichiarata**.',
        'Scegli **Provenienza del rifiuto** e **Modalità di trasporto**.',
        'Premi **Crea FIR**.',
      ],
      risultato: 'Il formulario compare nell’elenco come Bozza.',
    },
    {
      titolo: 'Per modificare una bozza',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Modifica** sulla riga della bozza.',
        'Cambia i dati da correggere.',
        'Premi **Salva modifiche**.',
      ],
    },
    {
      titolo: 'Per emettere un formulario',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Emetti** sulla riga della bozza.', 'Conferma con **Emetti**.'],
      risultato: 'Il formulario riceve il numero progressivo e passa a Emesso.',
    },
    {
      titolo: 'Per segnare la presa in carico',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Presa in carico** sulla riga del formulario emesso.',
        'Conferma con **Presa in carico**.',
      ],
      risultato:
        'Il formulario passa a In transito. Se ha un numero RENTRI, il pulsante avvia la firma di partenza.',
    },
    {
      titolo: 'Per confermare la consegna',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Conferma consegna** sulla riga del formulario in transito.',
        'Scrivi la **Quantità verificata a destino**.',
        'Premi **Conferma**.',
      ],
      risultato: 'Il formulario passa a Consegnato.',
    },
    {
      titolo: 'Per prendere il peso dalla pesa',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'pese',
      passi: [
        'Premi **Conferma consegna** sulla riga del formulario.',
        'Segna **Prendi il peso da un accesso di pesa**.',
        'Scegli un accesso tra gli **Accessi chiusi in carico**.',
        'Premi **Conferma**.',
      ],
    },
    {
      titolo: 'Per annullare un formulario',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Controlla che il formulario non abbia un numero RENTRI.',
        'Premi **Annulla** sulla riga del formulario.',
        'Conferma con **Annulla FIR**.',
      ],
      risultato: 'Il formulario passa ad Annullato. L’operazione non si può disfare.',
    },
    {
      titolo: 'Per esportare l’elenco',
      passi: ['Premi **Esporta**.', 'Scegli **Esporta PDF** oppure **Esporta Excel**.'],
    },
  ],
  parole: [
    { termine: 'FIR', significato: 'Formulario di identificazione dei rifiuti.' },
    { termine: 'Bozza', significato: 'Formulario creato ma non ancora emesso.' },
    { termine: 'CER', significato: 'Il codice che identifica il tipo di rifiuto.' },
    {
      termine: 'RENTRI',
      significato: 'Il registro elettronico nazionale per la tracciabilità dei rifiuti.',
    },
  ],
  attenzione: [
    '**Esporta** tiene conto di **Cerca** e **Filtra per stato** e contiene tutte le pagine.',
    'Il campo **Cerca** guarda tutti i formulari, non solo la pagina a schermo.',
    'Un formulario emesso non si modifica: va annullato e rifatto.',
    'Se il formulario ha un numero RENTRI, premi il suo numero. Poi usa **Annulla il formulario**.',
    'Per annullarlo serve il motivo. L’annullo presso l’ente non si può disfare.',
    'Con il modulo RENTRI e la modalità Automatica o Ibrida, l’emissione avvia subito l’invio. Senza numeri vidimati il formulario non si emette.',
    'La conferma della consegna da qui non compare sui formulari con numero RENTRI.',
  ],
  tour: [
    {
      titolo: 'I formulari',
      testo: 'In questa pagina gestisci i formulari dei rifiuti.',
    },
    {
      ancora: 'fir.filtri',
      titolo: 'Filtro',
      testo: 'Con **Filtra per stato** restringi l’elenco.',
      lato: 'bottom',
    },
    {
      ancora: 'fir.nuovo',
      titolo: 'Nuovo FIR',
      testo: 'Da qui crei un formulario in bozza.',
      lato: 'bottom',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'fir.tabella',
      titolo: 'Elenco',
      testo: 'Qui leggi i formulari e il loro stato.',
      lato: 'top',
    },
    {
      ancora: 'fir.esporta',
      titolo: 'Esporta',
      testo: 'Salva l’elenco in PDF o Excel.',
      lato: 'bottom',
    },
  ],
  collegate: ['/mud'],
  versione: 1,
}
