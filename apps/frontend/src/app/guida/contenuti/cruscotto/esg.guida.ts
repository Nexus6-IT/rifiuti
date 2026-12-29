import { GuidaPagina } from '../../modello'

export const GUIDA_ESG: GuidaPagina = {
  rotta: '/esg',
  titolo: 'ESG / CO₂',
  vociDiMenu: ['ESG / CO₂'],
  modulo: 'esg',
  aCosaServe:
    'Qui vedi quanti rifiuti dei formulari vanno a recupero, aspettano il recupero o vanno a smaltimento, e la CO₂ evitata stimata.',
  cosaVedi: [
    {
      nome: 'Indicatori principali',
      testo: '**Tasso di recupero**, **Deviati da discarica** e **CO₂ evitata**.',
    },
    {
      nome: 'Totali',
      testo:
        '**Prodotto**, **Recupero**, **In attesa di recupero**, **Smaltimento** e **Non classificato**, in chilogrammi.',
    },
    {
      nome: 'Dettaglio per codice CER',
      testo:
        'Recupero, attesa di recupero, smaltimento, non classificato e CO₂ evitata di ogni codice.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per vedere un periodo',
      passi: ['Scegli **Data inizio** e **Data fine**.', 'Premi **Aggiorna**.'],
    },
    {
      titolo: 'Per tornare a tutto lo storico',
      passi: ['Premi **Azzera filtro**.'],
    },
  ],
  parole: [
    {
      termine: 'CO₂ evitata',
      significato: 'Una stima della CO₂ risparmiata recuperando il rifiuto invece di smaltirlo.',
    },
    { termine: 'CER', significato: 'Il codice di sei cifre che identifica il tipo di rifiuto.' },
  ],
  attenzione: [
    'I codici **R12** e **R13** stanno in **In attesa di recupero**: non contano nel recupero, nella CO₂ evitata e nei rifiuti deviati da discarica.',
    'La CO₂ è una stima con fattori indicativi: non usarla come rendicontazione ufficiale.',
    'Il periodo si riferisce alla data della presa in carico. Se manca, alla data di trasporto del formulario.',
    'La quantità è quella indicata sul formulario.',
    'Il calcolo non comprende le bozze, i formulari in attesa del produttore e quelli annullati.',
    'Recupero o smaltimento si legge dal codice R/D del formulario. Senza codice il formulario è **Non classificato**.',
    'Le somme sono in chilogrammi: le tonnellate si convertono. Litri e altre unità senza peso non si sommano: la pagina dice quanti sono.',
    'Il **Tasso di recupero** è il peso recuperato diviso il peso totale.',
    'Con lo stesso periodo, la **Panoramica** dà gli stessi chilogrammi.',
  ],
  tour: [
    {
      ancora: 'esg.filtro',
      titolo: 'Periodo',
      testo: 'Scegli le date e premi **Aggiorna**.',
      lato: 'bottom',
    },
    {
      ancora: 'esg.indicatori',
      titolo: 'Indicatori',
      testo: 'Recupero e CO₂ evitata stimata.',
      lato: 'bottom',
    },
    {
      ancora: 'esg.totali',
      titolo: 'Totali',
      testo: 'I chilogrammi per destinazione.',
      lato: 'bottom',
    },
    {
      ancora: 'esg.dettaglio',
      titolo: 'Per codice CER',
      testo: 'Il dettaglio di ogni codice.',
      lato: 'top',
    },
  ],
  collegate: ['/dashboard'],
  versione: 1,
}
