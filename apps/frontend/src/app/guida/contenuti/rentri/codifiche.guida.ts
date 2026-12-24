import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_CODIFICHE: GuidaPagina = {
  rotta: '/rentri/codifiche',
  titolo: 'Codifiche RENTRI',
  vociDiMenu: ['Codifiche RENTRI'],
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe:
    'Qui controlli l’ultimo allineamento delle codifiche con RENTRI e i codici che l’ente non conferma più.',
  cosaVedi: [
    {
      nome: 'Ultimo allineamento',
      testo: 'Data e numero di codifiche aggiornate, se disponibili.',
    },
    { nome: 'Allinea ora', testo: 'Avvia subito la lettura delle codifiche dall’ente.' },
    {
      nome: 'Codici non più presenti in RENTRI',
      testo: 'I codici CER che l’ente non conferma più, con la data.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per allineare le codifiche',
      passi: ['Premi **Allinea ora**.', 'Aspetta il messaggio di completamento.'],
    },
  ],
  parole: [{ termine: 'CER', significato: 'Il codice di sei cifre che identifica il rifiuto.' }],
  attenzione: [
    'Dopo un riavvio del servizio la data può mancare, anche se un allineamento era già avvenuto.',
    'Se un allineamento è già in corso, riprova dopo qualche minuto.',
    'Un codice non più confermato resta sui FIR già emessi e non si propone per i nuovi. Controlla i FIR in bozza che lo usano.',
  ],
  tour: [
    {
      titolo: 'Codifiche RENTRI',
      testo: 'Qui controlli che gli elenchi dei codici siano aggiornati.',
    },
    {
      ancora: 'rentri-codifiche.allinea',
      titolo: 'Allinea ora',
      testo: 'Avvia l’aggiornamento dall’ente.',
      lato: 'left',
    },
    {
      ancora: 'rentri-codifiche.ultimo',
      titolo: 'Ultimo allineamento',
      testo: 'Qui leggi data e risultato, oppure i codici non più presenti.',
      lato: 'bottom',
    },
  ],
  versione: 1,
}
