import { GuidaPagina, RuoloGuida } from '../../modello'

const GESTORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_PRODUTTORI: GuidaPagina = {
  rotta: '/produttori',
  titolo: 'Produttori',
  vociDiMenu: ['Produttori'],
  modulo: 'anagrafiche',
  aCosaServe: 'Qui tieni le ditte e le persone che producono i rifiuti.',
  cosaVedi: [
    {
      nome: 'Ricerca',
      testo:
        'Cerca solo nella pagina mostrata, per nome, partita IVA, codice fiscale, PEC o indirizzo.',
    },
    {
      nome: 'Elenco',
      testo:
        'Mostra ragione sociale, partita IVA o codice fiscale, sede legale e, se presente, PEC.',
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
      testo: 'Compare se arrivi da un FIR e salvi un nuovo produttore.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere un produttore',
      ruoli: GESTORI,
      passi: [
        'Premi **Nuovo produttore**.',
        'Scrivi la **Ragione sociale**.',
        'Scrivi la **Partita IVA** o il **Codice fiscale**.',
        'Scrivi **Via**, **Civico**, **CAP**, **Comune** e **Provincia**.',
        'Premi **Salva**.',
      ],
      risultato: 'Il produttore compare in elenco.',
    },
    {
      titolo: 'Per modificare un produttore',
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
      titolo: 'Per eliminare un produttore',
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
  ],
  attenzione: [
    'La ricerca non guarda le altre pagine. Per cercare di più, aumenta le righe per pagina.',
    'Serve almeno partita IVA o codice fiscale. Un privato può avere solo il codice fiscale.',
    'Se la ditta è già registrata con un altro ruolo, la pagina lo segnala e fa scegliere la sede.',
    'In modifica non cambi partita IVA e codice fiscale già salvati, salvo una partita IVA **Da verificare**.',
    'Le sedi sono della ditta: una modifica vale per tutti i suoi ruoli.',
  ],
  tour: [
    { titolo: 'Produttori', testo: 'Qui tieni le ditte e le persone che producono i rifiuti.' },
    {
      ancora: 'produttori.nuovo',
      titolo: 'Nuovo produttore',
      testo: 'Premi qui per registrare un nuovo produttore.',
      ruoli: GESTORI,
      lato: 'bottom',
    },
    {
      ancora: 'produttori.cerca',
      titolo: 'Ricerca',
      testo:
        'Scrivi un nome, una partita IVA o un codice fiscale. Cerca solo nella pagina mostrata.',
      lato: 'bottom',
    },
    {
      ancora: 'produttori.conteggio',
      titolo: 'Quanti sono',
      testo: 'Qui leggi il numero di produttori registrati.',
      lato: 'bottom',
    },
    {
      ancora: 'produttori.elenco',
      titolo: 'Elenco',
      testo: 'Ogni riga è una ditta con le sue azioni.',
      lato: 'top',
    },
  ],
  collegate: ['/trasportatori', '/destinatari'],
  versione: 1,
}
