import { GuidaPagina } from '../../modello'

export const GUIDA_RICEVUTE_CAMPO: GuidaPagina = {
  rotta: '/ricevute-campo',
  titolo: 'Ricevute di ritiro',
  vociDiMenu: ['Ricevute di ritiro'],
  modulo: 'campo',
  aCosaServe: 'Qui scarichi le ricevute che i clienti hanno firmato sul telefono dell’autista.',
  cosaVedi: [
    { nome: 'Ricevuta', testo: 'Quando è arrivata e quando è stata firmata.' },
    { nome: 'Ritiro', testo: 'Cliente, data, CER, descrizione e autista.' },
    { nome: 'Firmata da', testo: 'Il nome di chi ha firmato.' },
    {
      nome: 'Copia al cliente',
      testo: '**Inviata**, **Invio non riuscito** o **Non inviata**, con l’indirizzo se c’è.',
    },
    { nome: 'PDF', testo: 'Il file archiviato, con la sua impronta SHA-256 abbreviata.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per scaricare una ricevuta',
      passi: ['Trova il ritiro nell’elenco.', 'Premi **Scarica**.'],
    },
  ],
  parole: [
    {
      termine: 'Impronta SHA-256',
      significato: 'Un codice che cambia se il file cambia.',
    },
  ],
  attenzione: [
    'La ricevuta non sostituisce il FIR.',
    'La firma è elettronica semplice, non qualificata.',
  ],
  tour: [
    {
      ancora: 'ricevute-campo.avviso',
      titolo: 'Che cosa vale',
      testo: 'Leggi qui i limiti della firma: la ricevuta non sostituisce il FIR.',
      lato: 'bottom',
    },
    {
      ancora: 'ricevute-campo.elenco',
      titolo: 'Ricevute',
      testo: 'Da ogni riga scarichi il PDF archiviato.',
      lato: 'top',
    },
    {
      titolo: 'Conflitti',
      testo: 'Se il ritiro era cambiato, la riga mostra **Da riconciliare** e il motivo.',
    },
  ],
  collegate: ['/esiti-campo'],
  versione: 1,
}
