import { GuidaPagina, RuoloGuida } from '../../modello'

const GESTORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_TRASPORTATORI: GuidaPagina = {
  rotta: '/trasportatori',
  titolo: 'Trasportatori',
  vociDiMenu: ['Trasportatori'],
  modulo: 'anagrafiche',
  aCosaServe: "Qui tieni i trasportatori iscritti all'Albo Gestori Ambientali.",
  cosaVedi: [
    {
      nome: 'Ricerca',
      testo:
        "Cerca solo nella pagina mostrata, per nome, partita IVA, codice fiscale, iscrizione all'Albo, PEC o indirizzo.",
    },
    {
      nome: 'Elenco',
      testo:
        'Mostra ragione sociale, partita IVA o codice fiscale e sede legale. Iscrizione e PEC compaiono se presenti.',
    },
    {
      nome: 'Da verificare',
      testo: 'La partita IVA della riga non supera il controllo di validità.',
    },
    {
      nome: 'Sedi (n)',
      testo: 'Apre le sedi della ditta. Il numero conta le sedi attive.',
    },
    {
      nome: 'Torna al FIR',
      testo: 'Compare se arrivi da un FIR e salvi un nuovo trasportatore.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere un trasportatore',
      ruoli: GESTORI,
      passi: [
        'Premi **Nuovo trasportatore**.',
        'Scrivi la **Ragione sociale**.',
        'Scrivi la **Partita IVA** o il **Codice fiscale**.',
        'Scrivi il **N. iscrizione Albo Gestori**.',
        'Scrivi la **Scadenza iscrizione Albo**, se la conosci.',
        'Scrivi **Via**, **Civico**, **CAP**, **Comune** e **Provincia**.',
        'Premi **Salva**.',
      ],
      risultato: 'Il trasportatore compare in elenco.',
    },
    {
      titolo: 'Per modificare un trasportatore',
      ruoli: GESTORI,
      passi: [
        "Premi l'icona a matita sulla riga.",
        'Cambia i dati che servono.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per aggiungere una sede',
      ruoli: GESTORI,
      passi: [
        'Premi i tre puntini sulla riga.',
        'Scegli **Sedi (n)**.',
        'Premi **Aggiungi sede**.',
        'Scrivi via, civico, CAP, comune e provincia.',
        'Premi **Salva sede**.',
      ],
    },
    {
      titolo: 'Per scegliere la sede principale o disattivarne una',
      ruoli: GESTORI,
      passi: [
        'Apri le sedi della ditta da **Sedi (n)**.',
        'Premi **Rendi principale** sulla sede da usare.',
        'Premi **Disattiva** su una sede non principale che non usi più.',
      ],
    },
    {
      titolo: 'Per completare i dati di una sede per i consorzi',
      ruoli: GESTORI,
      modulo: 'comunicazioni',
      passi: [
        'Apri le sedi della ditta da **Sedi (n)**.',
        'Premi **Modifica** sulla sede.',
        'Scrivi i dati in **Dati per le comunicazioni ai consorzi**.',
        'Premi **Salva dati comunicazioni**.',
      ],
    },
    {
      titolo: 'Per eliminare un trasportatore',
      ruoli: GESTORI,
      passi: [
        'Premi i tre puntini sulla riga.',
        'Scegli **Elimina**.',
        'Conferma con **Elimina**.',
      ],
      risultato: 'Si toglie solo questo ruolo: la ditta e le sue sedi restano.',
    },
    {
      titolo: 'Per vedere le sedi di una ditta',
      ruoli: ['VIEWER'],
      passi: ['Premi **Sedi (n)** sulla riga.', 'Leggi le sedi della ditta.'],
    },
  ],
  parole: [
    {
      termine: 'Ditta',
      significato:
        "L'azienda o la persona con la sua identità fiscale. Può avere più ruoli e più sedi.",
    },
    {
      termine: 'Albo Gestori',
      significato: "L'Albo Gestori Ambientali, a cui il trasportatore è iscritto.",
    },
  ],
  attenzione: [
    'La ricerca non guarda le altre pagine. Per cercare di più, aumenta le righe per pagina.',
    'Serve almeno partita IVA o codice fiscale. Un privato senza partita IVA non può essere trasportatore.',
    'Se la ditta è già registrata con un altro ruolo, la pagina lo segnala e fa scegliere la sede.',
    'In modifica non cambi partita IVA e codice fiscale già salvati, salvo una partita IVA **Da verificare**.',
    'Le sedi sono della ditta: una modifica vale per tutti i suoi ruoli.',
  ],
  tour: [
    {
      titolo: 'Trasportatori',
      testo: "Qui tieni i trasportatori iscritti all'Albo Gestori Ambientali.",
    },
    {
      ancora: 'trasportatori.nuovo',
      titolo: 'Nuovo trasportatore',
      testo: 'Premi qui per registrare un nuovo trasportatore.',
      ruoli: GESTORI,
      lato: 'bottom',
    },
    {
      ancora: 'trasportatori.cerca',
      titolo: 'Ricerca',
      testo:
        'Scrivi un nome, una partita IVA o un codice fiscale. Cerca solo nella pagina mostrata.',
      lato: 'bottom',
    },
    {
      ancora: 'trasportatori.conteggio',
      titolo: 'Quanti sono',
      testo: 'Qui leggi il numero di trasportatori registrati.',
      lato: 'bottom',
    },
    {
      ancora: 'trasportatori.elenco',
      titolo: 'Elenco',
      testo: 'Ogni riga è una ditta con le sue azioni.',
      lato: 'top',
    },
  ],
  collegate: ['/produttori', '/destinatari'],
  versione: 1,
}
