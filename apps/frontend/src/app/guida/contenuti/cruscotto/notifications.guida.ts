import { GuidaPagina } from '../../modello'

export const GUIDA_NOTIFICHE: GuidaPagina = {
  rotta: '/notifications',
  titolo: 'Notifiche',
  vociDiMenu: [],
  comeSiArriva:
    "Nessun pulsante dell'app porta qui: scrivi /notifications nella barra degli indirizzi del browser.",
  aCosaServe: 'Qui leggi le tue notifiche e le segni come lette.',
  cosaVedi: [
    {
      nome: 'Elenco',
      testo: 'Le 50 notifiche più recenti. Quelle non lette hanno la scritta **Nuova**.',
    },
    { nome: 'Apri', testo: 'Compare quando la notifica porta a una pagina.' },
    {
      nome: 'Avvisi sul telefono',
      testo:
        'Il riquadro, visibile al ruolo ADMIN, attiva gli avvisi sul dispositivo che stai usando.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aprire una notifica',
      passi: ['Trova la notifica.', 'Premi **Apri**.'],
      risultato: 'La notifica diventa letta e si apre la pagina collegata.',
    },
    {
      titolo: 'Per segnare le notifiche come lette',
      passi: [
        'Premi **Segna come letta** sulla singola notifica.',
        'Per segnarle tutte, premi **Segna tutte come lette**.',
      ],
    },
    {
      titolo: 'Per attivare gli avvisi sul telefono',
      ruoli: ['ADMIN'],
      passi: [
        'Apri questa pagina dal telefono.',
        'Premi **Attiva avvisi**, se compare.',
        'Controlla che il testo dica **Questo telefono riceve gli avvisi.**',
      ],
      risultato: 'Ricevi avvisi per gli esiti dal campo da riconciliare e le voci critiche.',
    },
    {
      titolo: 'Per spegnere gli avvisi sul telefono',
      ruoli: ['ADMIN'],
      passi: ['Premi **Disattiva su questo telefono**.'],
    },
  ],
  attenzione: [
    'Se il riquadro degli avvisi non mostra **Attiva avvisi**, leggi il testo: spiega perché.',
  ],
  tour: [
    { titolo: 'Notifiche', testo: 'Qui ritrovi gli avvisi ricevuti.' },
    {
      ancora: 'notifiche.avvisi-telefono',
      titolo: 'Avvisi sul telefono',
      testo: 'Attiva o togli gli avvisi su questo dispositivo.',
      ruoli: ['ADMIN'],
      lato: 'bottom',
    },
    {
      ancora: 'notifiche.elenco',
      titolo: 'Elenco',
      testo: 'Leggi e apri le notifiche.',
      lato: 'top',
    },
    {
      ancora: 'notifiche.tutte-lette',
      titolo: 'Segna tutte',
      testo: 'Segna come lette tutte le notifiche.',
      lato: 'bottom',
    },
  ],
  collegate: ['/dashboard'],
  versione: 1,
}
