import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_UNITA_LOCALI: GuidaPagina = {
  rotta: '/rentri/unita-locali',
  titolo: 'Unità locali RENTRI',
  vociDiMenu: ['Unità locali RENTRI'],
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe: 'Qui leggi le unità locali dell’azienda così come le restituisce RENTRI.',
  cosaVedi: [
    { nome: 'Elenco', testo: 'Numero di iscrizione, nome, stato e ultimo aggiornamento.' },
    { nome: "Aggiorna dall'ente", testo: 'Rilegge subito le unità locali da RENTRI.' },
    { nome: 'Gestisci sedi manualmente', testo: 'Apre la pagina **Sedi RENTRI**.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per rileggere le unità locali',
      passi: ["Premi **Aggiorna dall'ente**.", 'Controlla l’elenco.'],
    },
  ],
  attenzione: [
    'Se compare **Numero di iscrizione RENTRI non configurato**, la pagina non legge nulla.',
    'Il numero si scrive nella pagina **Certificato RENTRI**, in **Numero di iscrizione dell’operatore**, caricando di nuovo il certificato.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Unità locali',
      testo: 'Qui vedi cosa risulta a RENTRI per la tua azienda.',
    },
    {
      ancora: 'rentri-unita.sedi',
      titolo: 'Sedi scritte a mano',
      testo: 'Da qui passi alla pagina dove scrivi le sedi.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-unita.aggiorna',
      titolo: 'Aggiorna',
      testo: 'Chiede all’ente le unità locali aggiornate.',
      lato: 'left',
    },
    {
      ancora: 'rentri-unita.tabella',
      titolo: 'Elenco',
      testo: 'Controlla stato e data di ogni unità.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/sedi', '/rentri/certificato'],
  versione: 1,
}
