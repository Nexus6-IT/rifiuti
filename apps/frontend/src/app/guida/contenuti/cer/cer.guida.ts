import { GuidaPagina } from '../../modello'

export const GUIDA_CER: GuidaPagina = {
  rotta: '/cer',
  titolo: 'Ricerca codici CER',
  vociDiMenu: ['Catalogo CER'],
  modulo: 'cer',
  aCosaServe:
    'Qui consulti il Catalogo Europeo dei Rifiuti: codici, descrizioni e rifiuti pericolosi.',
  cosaVedi: [
    {
      nome: 'Cerca per codice o descrizione',
      testo: 'Scrivendo almeno due caratteri compare un elenco di suggerimenti.',
    },
    {
      nome: 'Categoria',
      testo: 'Mostra nella tabella solo i codici di un capitolo, per esempio 15.',
    },
    { nome: 'Solo pericolosi', testo: 'Mostra nella tabella solo i rifiuti pericolosi.' },
    {
      nome: 'Tabella',
      testo:
        "Codice, descrizione e categoria. I pericolosi hanno l'asterisco e la scritta Pericoloso.",
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per trovare un codice da una parola',
      passi: [
        'Scrivi nel campo di ricerca almeno due caratteri del codice o della descrizione.',
        'Leggi i suggerimenti che compaiono sotto il campo.',
      ],
    },
    {
      titolo: 'Per vedere i codici di un capitolo',
      passi: [
        'Togli la spunta da **Solo pericolosi**.',
        'Scegli il capitolo in **Categoria**.',
        'Controlla la tabella.',
      ],
    },
    {
      titolo: 'Per vedere solo i rifiuti pericolosi',
      passi: ['Scegli **Solo pericolosi**.', 'Controlla la tabella.'],
    },
  ],
  parole: [
    { termine: 'CER', significato: 'Il codice di sei cifre che identifica il tipo di rifiuto.' },
    { termine: 'Capitolo', significato: 'Le prime due cifre del codice.' },
  ],
  attenzione: [
    'La scelta di un suggerimento riempie il campo, ma non filtra la tabella.',
    'Con **Solo pericolosi** acceso la categoria scelta non viene applicata.',
  ],
  tour: [
    {
      ancora: 'cer.cerca',
      titolo: 'Cerca',
      testo: 'Scrivi un codice o una parola e leggi i suggerimenti.',
      lato: 'bottom',
    },
    {
      ancora: 'cer.categoria',
      titolo: 'Categoria',
      testo: 'Restringe la tabella a un capitolo.',
      lato: 'bottom',
    },
    {
      ancora: 'cer.pericolosi',
      titolo: 'Solo pericolosi',
      testo: 'Restringe la tabella ai rifiuti pericolosi.',
      lato: 'bottom',
    },
    {
      ancora: 'cer.tabella',
      titolo: 'Elenco',
      testo: 'Qui leggi codice, descrizione e categoria.',
      lato: 'top',
    },
  ],
  versione: 1,
}
