import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_MODALITA_LEGAME: GuidaPagina = {
  rotta: '/rentri/modalita-legame',
  titolo: 'Modalità di legame RENTRI',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Certificato RENTRI** dal menu e premi **Modalità di legame RENTRI**.',
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe:
    'Qui scegli come i formulari emessi vengono inviati a RENTRI e legati ai formulari ufficiali.',
  cosaVedi: [
    { nome: 'Automatica', testo: 'I formulari emessi vengono trasmessi senza altri passaggi.' },
    {
      nome: 'Ibrida',
      testo: 'La trasmissione parte da sola, ma l’aggancio va confermato da te.',
    },
    {
      nome: 'Manuale',
      testo:
        'È la scelta iniziale. Nessun invio parte da solo: trasmetti e colleghi tu il formulario ufficiale.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per cambiare modalità',
      passi: ['Scegli una delle tre opzioni.', 'Premi **Salva**.'],
      risultato:
        'Il cambio vale solo per il futuro, non per i formulari già trasmessi o agganciati.',
    },
  ],
  attenzione: [
    '**Automatica** e **Ibrida** richiedono un certificato RENTRI già caricato.',
    'Con **Automatica** o **Ibrida**, senza numeri vidimati il formulario non si emette.',
    'Il salvataggio è rifiutato mentre la continuità RENTRI è attiva.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Modalità di legame',
      testo: 'Qui scegli quanto l’invio a RENTRI è automatico.',
    },
    {
      ancora: 'rentri-legame.opzioni',
      titolo: 'Opzioni',
      testo: 'Leggi la descrizione prima di scegliere.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-legame.salva',
      titolo: 'Salva',
      testo: 'Il pulsante si accende quando scegli una modalità diversa da quella attuale.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/certificato', '/rentri/formulari', '/rentri/continuita'],
  versione: 1,
}
