import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_SEDI: GuidaPagina = {
  rotta: '/rentri/sedi',
  titolo: 'Sedi RENTRI',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Certificato RENTRI** dal menu e premi **Sedi RENTRI**.',
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe: 'Qui scrivi le unità locali dell’azienda iscritte a RENTRI.',
  cosaVedi: [
    {
      nome: 'Elenco delle sedi',
      testo:
        'Nome, numero di iscrizione e stato. La sede principale ha l’etichetta **Principale**.',
    },
    {
      nome: 'Indirizzo per il MUD mancante',
      testo: 'Segnala una sede non principale a cui manca un dato dell’indirizzo.',
    },
    { nome: 'Aggiungi sede', testo: 'Il modulo per inserire una nuova sede.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere una sede',
      passi: [
        'Scrivi il nome in **Denominazione**.',
        'Copia in **Numero di iscrizione** il numero del certificato di iscrizione dell’unità locale.',
        'Premi **Aggiungi sede**.',
      ],
      risultato: 'Se non hai altre sedi attive, la nuova sede diventa principale da sola.',
    },
    {
      titolo: 'Per cambiare la sede principale',
      passi: ['Premi **Rendi principale** sulla sede.'],
    },
    {
      titolo: 'Per completare i dati per il MUD',
      passi: [
        'Premi **Dati per il MUD** sulla sede.',
        'Scrivi indirizzo, civico, CAP, comune, provincia e addetti.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per chiudere una sede',
      passi: [
        'Per chiudere la sede principale, premi prima **Rendi principale** su un’altra.',
        'Premi **Segna cessata**.',
        'Per riaprirla premi **Riattiva**.',
      ],
    },
    {
      titolo: 'Per eliminare una sede',
      passi: ['Premi l’icona del cestino.', 'Conferma nella finestra.'],
    },
  ],
  attenzione: [
    'Se la sede principale è cessata o sospesa non puoi emettere nuovi formulari: premi **Rendi principale** su un’altra sede. I formulari già emessi si concludono.',
    'La sincronizzazione con RENTRI non cambia mai la sede principale che hai scelto.',
    'L’eliminazione di una sede non si può annullare.',
    'Non elimini una sede con movimenti, progressivo, giacenze iniziali o dati di pesa: usa **Segna cessata**.',
    'La sede principale non si elimina se ce ne sono altre.',
    'Il CAP ha 5 cifre e la provincia è la sigla di 2 lettere.',
  ],
  tour: [
    {
      titolo: 'Sedi RENTRI',
      testo: 'Qui tieni l’elenco delle unità locali usate per RENTRI.',
    },
    {
      ancora: 'rentri-sedi.elenco',
      titolo: 'Le tue sedi',
      testo: 'Su ogni riga trovi stato e azioni.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-sedi.aggiungi',
      titolo: 'Nuova sede',
      testo: 'Compila nome e numero di iscrizione.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/certificato', '/rentri/unita-locali'],
  versione: 1,
}
