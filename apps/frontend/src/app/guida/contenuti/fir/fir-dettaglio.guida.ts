import { GuidaPagina } from '../../modello'

export const GUIDA_FIR_DETTAGLIO: GuidaPagina = {
  rotta: '/fir/:id',
  titolo: 'Dettaglio del formulario',
  vociDiMenu: [],
  comeSiArriva:
    'Nella **Dashboard** premi il numero di un formulario recente. Ci arrivi anche dai **Ritiri**.',
  modulo: 'fir',
  aCosaServe: 'Qui leggi tutti i dati di un formulario e fai le azioni che il suo stato permette.',
  cosaVedi: [
    {
      nome: 'Dati del formulario',
      testo: 'Numero, stato, date e quantità verificata a destino.',
    },
    {
      nome: 'Parti coinvolte',
      testo: 'Produttore, trasportatore e destinatario scritti nel formulario.',
    },
    { nome: 'Dati rifiuto', testo: 'Codice CER, quantità e altri dati del rifiuto.' },
    {
      nome: 'Stato verso RENTRI',
      testo:
        'Con il modulo RENTRI, dopo l’emissione, mostra l’invio e le firme ancora da completare.',
    },
    {
      nome: 'Azioni disponibili',
      testo: 'I pulsanti cambiano secondo lo stato del formulario. Alcuni dipendono dal tuo ruolo.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per emettere e seguire il formulario',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Emetti** se il formulario è in bozza: parte subito, senza conferma.',
        'Premi **Presa in carico** quando il formulario è emesso: parte subito, senza conferma.',
        'Premi **Conferma consegna** quando è in transito e compare il pulsante.',
        'Scrivi la **Quantità verificata a destino** e premi **Conferma**.',
      ],
      risultato: 'Lo stato del formulario avanza fino a Consegnato.',
    },
    {
      titolo: 'Per correggere una bozza',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Modifica**.',
        'Cambia i dati nella finestra che si apre nell’elenco.',
        'Premi **Salva modifiche**.',
      ],
    },
    {
      titolo: 'Per collegare una parte all’anagrafica',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Collega all’anagrafica** nel riquadro della parte, se compare.',
        'Premi **Collega** accanto alla ditta giusta.',
        'Per una ditta che non c’è, premi **Censisci la ditta in anagrafica**.',
        'Per finire dopo il censimento, torna qui e collega la ditta.',
      ],
    },
    {
      titolo: 'Per inviare il formulario a RENTRI',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'rentri',
      passi: [
        'Premi **Trasmetti a RENTRI**, se il pulsante compare.',
        'Aspetta e controlla lo stato in **Stato verso RENTRI**.',
        'Premi **Conferma il legame** se il numero proposto è quello giusto.',
      ],
    },
    {
      titolo: 'Per firmare la partenza su RENTRI',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'rentri',
      passi: [
        'Premi **Firma la partenza su RENTRI**, se compare.',
        'Conferma la richiesta nell’app **RENTRI FIR Digitale**, se ti viene chiesto.',
        'Premi **Ho confermato, controlla**.',
      ],
    },
    {
      titolo: 'Per accettare o respingere il carico',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'rentri',
      passi: [
        'Premi **Accetta il carico**, se compare.',
        'Scegli **Accetta per intero**, **Accetta parzialmente** o **Respingi il carico**.',
        'Scrivi i dati richiesti, segnati con l’asterisco.',
        'Premi **Conferma**.',
        'Conferma nell’app **RENTRI FIR Digitale**, se ti viene chiesto.',
        'Premi **Ho confermato, controlla** dopo la conferma nell’app.',
      ],
    },
    {
      titolo: 'Per scaricare il PDF di RENTRI',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'rentri',
      passi: ['Premi **Scarica il PDF**, presente se il formulario ha un numero RENTRI.'],
    },
  ],
  parole: [
    {
      termine: 'Legame RENTRI',
      significato: 'Il collegamento tra il formulario di WasteFlow e il numero su RENTRI.',
    },
    { termine: 'xFIR', significato: 'Il file del formulario digitale scaricato da RENTRI.' },
  ],
  attenzione: [
    'Le azioni verso RENTRI compaiono solo con il modulo RENTRI e per alcuni stati.',
    'Se il formulario ha un numero RENTRI, usa **Firma la partenza su RENTRI**. Poi usa **Accetta il carico**.',
    'Con il modulo RENTRI e la modalità Automatica o Ibrida, l’emissione avvia subito l’invio. Senza numeri vidimati il formulario non si emette.',
    'Durante la continuità RENTRI le azioni digitali sono sospese: la pagina ne spiega il motivo.',
    'L’annullamento con **Annulla il formulario** è irreversibile presso RENTRI.',
  ],
  tour: [
    {
      ancora: 'fir-dettaglio.dati',
      titolo: 'Dati',
      testo: 'Numero, stato, date e quantità verificata.',
      lato: 'bottom',
    },
    {
      ancora: 'fir-dettaglio.parti',
      titolo: 'Parti',
      testo: 'Chi produce, trasporta e riceve il rifiuto.',
      lato: 'bottom',
    },
    {
      ancora: 'fir-dettaglio.rifiuto',
      titolo: 'Rifiuto',
      testo: 'Codice CER e quantità dichiarata.',
      lato: 'top',
    },
    {
      ancora: 'fir-dettaglio.rentri',
      titolo: 'RENTRI',
      testo: 'Stato dell’invio e firme da completare, dopo l’emissione.',
      lato: 'top',
      modulo: 'rentri',
    },
    {
      ancora: 'fir-dettaglio.azioni',
      titolo: 'Azioni',
      testo: 'Qui trovi i pulsanti disponibili per questo formulario.',
      lato: 'top',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
  ],
  collegate: ['/fir'],
  versione: 1,
}
