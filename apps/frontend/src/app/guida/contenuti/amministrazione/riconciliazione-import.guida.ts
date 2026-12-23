import { GuidaPagina } from '../../modello'

export const GUIDA_RICONCILIAZIONE_IMPORT: GuidaPagina = {
  rotta: '/admin/riconciliazione-import',
  titolo: 'Riconciliazione import',
  vociDiMenu: ['Riconciliazione import'],
  ruoli: ['SUPER_ADMIN'],
  aCosaServe:
    'Confronta i dati del vecchio gestionale con quelli caricati in WasteFlow, azienda per azienda.',
  cosaVedi: [
    {
      nome: 'Azienda (identificativo)',
      testo: 'Il campo dove scrivi l’identificativo dell’azienda da controllare.',
    },
    { nome: 'Rapporti', testo: 'Versione, stato, differenze aperte e campioni senza esito.' },
    {
      nome: 'Dettaglio del rapporto',
      testo: 'Confronti, campione a mano, verbale firmato e chiusura.',
    },
    {
      nome: 'Lotti falliti',
      testo: 'Compaiono quando ci sono caricamenti falliti: da lì si annullano.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aprire un rapporto',
      passi: [
        'Scrivi l’identificativo in **Azienda (identificativo)**.',
        'Premi **Cerca rapporti**.',
        'Premi **Apri** sul rapporto.',
      ],
    },
    {
      titolo: 'Per chiudere un rapporto',
      passi: [
        'Per ogni differenza scrivi un motivo di almeno 5 caratteri e premi **Accetta**.',
        'Segna ogni riga del campione con **Corrisponde** o **Non corrisponde**.',
        'Carica il PDF del verbale firmato.',
        'Premi **Chiudi rapporto** e poi **Conferma chiusura**.',
      ],
      risultato:
        'Il rapporto chiuso non si modifica più. Con una riga **Non corrisponde** non si chiude: correggi prima il caricamento.',
    },
    {
      titolo: 'Per sbloccare l’invio di un lotto',
      passi: [
        'Controlla che il rapporto sia chiuso, con il verbale della stessa versione.',
        'Scegli la data in **Obbligo RENTRI dal** e premi **Salva data**.',
        'Premi **Sblocca l’invio** sul lotto e leggi i conteggi.',
        'Premi **Conferma lo sblocco**.',
      ],
      risultato: 'Lo sblocco non invia nulla: le righe in coda restano ferme.',
    },
    {
      titolo: 'Per annullare un lotto sbagliato',
      passi: [
        'Premi **Annulla il lotto**.',
        'Scrivi il **Motivo dell’annullamento**, da 10 a 500 caratteri.',
        'Premi **Controlla cosa cancella**.',
        'Leggi l’elenco delle righe che verranno cancellate.',
        'Premi **Conferma l’annullamento**.',
      ],
    },
  ],
  parole: [
    { termine: 'Lotto', significato: 'Un gruppo di dati caricati insieme dal vecchio gestionale.' },
    {
      termine: 'Campione',
      significato: 'Alcune righe da confrontare a mano fra i due gestionali.',
    },
  ],
  attenzione: [
    'Lo sblocco e l’annullamento di un lotto non si possono disfare.',
    'Un lotto già sbloccato non si può annullare.',
    'Non si annulla un lotto da cui dipendono altri dati.',
    'Se annulli un lotto di un rapporto chiuso, il verbale decade e serve un nuovo rapporto.',
  ],
  tour: [
    {
      titolo: 'Riconciliazione',
      testo: 'Qui verifichi un caricamento dal vecchio gestionale.',
    },
    {
      ancora: 'riconciliazione.azienda',
      titolo: 'Azienda',
      testo: 'Scrivi qui l’identificativo dell’azienda.',
      lato: 'bottom',
    },
    {
      ancora: 'riconciliazione.cerca',
      titolo: 'Cerca',
      testo: 'Mostra i rapporti dell’azienda indicata.',
      lato: 'bottom',
    },
    {
      ancora: 'riconciliazione.rapporti',
      titolo: 'Rapporti',
      testo: 'Apri un rapporto per vedere i confronti.',
      lato: 'top',
    },
  ],
  versione: 1,
}
