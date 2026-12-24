import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_BLOCCHI: GuidaPagina = {
  rotta: '/rentri/blocchi',
  titolo: 'Blocchi e vidimazione RENTRI',
  vociDiMenu: ['Blocchi e vidimazione RENTRI'],
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  aCosaServe:
    'Qui controlli quanti numeri di FIR vidimati hai pronti e quali blocchi virtuali risultano all’ente.',
  cosaVedi: [
    {
      nome: "Scorta di numeri pronti all'uso",
      testo: 'Il totale dei numeri disponibili e il dettaglio per blocco.',
    },
    {
      nome: 'Blocchi attivi',
      testo: 'Descrizione, codice, FIR vidimati e ultimo utilizzo. Uno può essere **Predefinito**.',
    },
    { nome: 'Blocchi disattivati', testo: 'Restano visibili come storico.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per vidimare un lotto di numeri',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Vidima un lotto** sul blocco.',
        'Scrivi la quantità, da 1 a 100.',
        'Premi **Avvia vidimazione**.',
        'Aspetta la risposta dell’ente, poi riapri la pagina e controlla la scorta.',
      ],
      risultato: 'I numeri compaiono nella scorta quando l’ente risponde.',
    },
    {
      titolo: 'Per scegliere il blocco predefinito',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: ['Premi **Imposta come predefinito** sul blocco.'],
    },
    {
      titolo: 'Per controllare la scorta',
      passi: ["Leggi il totale in **Scorta di numeri pronti all'uso**."],
    },
  ],
  parole: [
    {
      termine: 'Vidimazione',
      significato: 'La richiesta all’ente di numeri ufficiali per i formulari.',
    },
    { termine: 'Blocco virtuale', significato: 'Il registro dell’ente da cui escono quei numeri.' },
  ],
  attenzione: [
    'I blocchi si creano solo sul portale RENTRI, non da questa pagina.',
    'Senza un blocco attivo l’ente non può vidimare numeri.',
    'Con la modalità Automatica o Ibrida, o in continuità, senza numeri il FIR non si emette.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Blocchi e numeri',
      testo: 'Controlla qui di avere numeri prima di emettere un FIR.',
    },
    {
      ancora: 'rentri-blocchi.portale',
      titolo: 'Dove si creano',
      testo: 'I blocchi nuovi si creano sul portale RENTRI.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-blocchi.scorta',
      titolo: 'Scorta',
      testo: 'Qui leggi quanti numeri sono disponibili.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-blocchi.attivi',
      titolo: 'Blocchi attivi',
      testo: 'Controlla codici e ultimo utilizzo.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/certificato', '/rentri/sedi'],
  versione: 1,
}
