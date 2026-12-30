import { GuidaPagina, RuoloGuida } from '../../modello'

const SCRITTURA: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']
const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_FATTURE_RICEVUTE: GuidaPagina = {
  rotta: '/sdi/fatture-ricevute',
  titolo: 'Fatture ricevute',
  vociDiMenu: ['Fatture ricevute'],
  modulo: 'sdi',
  aCosaServe: 'Qui trovi le fatture dei fornitori, arrivate dal provider o caricate a mano.',
  cosaVedi: [
    {
      nome: 'Filtri',
      testo:
        '**Cerca**, **Tipo documento**, date **Dal** e **Al**, **Arrivo**, **Fatture di prova**.',
    },
    {
      nome: 'Elenco',
      testo: 'Data, fornitore, tipo, numero, totale, canale di arrivo e file firmati.',
    },
    {
      nome: 'Etichetta Prova',
      testo: 'La fattura arriva dall’ambiente di prova del provider: non è vera e non si conta.',
    },
    {
      nome: 'Arrivi scartati',
      testo: 'Solo per gli amministratori: i file del provider che non sono stati archiviati.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aprire una fattura',
      passi: ['Trova la fattura con i filtri.', 'Premi la riga della fattura.'],
    },
    {
      titolo: 'Per caricare le fatture',
      ruoli: SCRITTURA,
      passi: [
        'Scarica i file dal cassetto fiscale.',
        'Premi **Carica fatture**.',
        'Scegli i file **XML**, **P7M** o uno zip.',
        'Leggi l’esito di ogni file.',
      ],
      risultato: 'Una fattura già in archivio risulta **Già presente**, senza doppioni.',
    },
    {
      titolo: 'Per togliere un arrivo scartato già risolto',
      ruoli: AMMINISTRATORI,
      passi: [
        'Leggi il motivo dello scarto.',
        'Premi **Segna come risolto**.',
        'Scrivi il motivo, per esempio «caricata a mano», e conferma.',
      ],
      risultato:
        'L’arrivo passa in **Arrivi risolti**, con chi, quando e perché. Un nuovo arrivo torna in elenco.',
    },
  ],
  parole: [
    {
      termine: 'Cassetto fiscale',
      significato: 'L’area del sito dell’Agenzia delle Entrate con le fatture dell’azienda.',
    },
  ],
  attenzione: [
    'Una fattura caricata a mano non è mai segnata come prova. Se in archivio c’è già come prova, l’app chiede conferma con **Archivia come vera**.',
    'Oggi nessun provider reale è collegato: le fatture si caricano a mano.',
    'L’archivio è una copia di consultazione: non sostituisce la conservazione a norma.',
    'Ogni file XML o P7M può pesare al massimo 5 MB, lo zip 50 MB.',
    'La firma dei file firmati non viene verificata.',
    'Si accettano solo fatture in formato FPR12: non quelle verso la PA né quelle semplificate.',
    'Uno zip contiene al massimo 500 fatture, in cartelle a un solo livello.',
    'Le fatture intestate ad altri vengono rifiutate, comprese quelle emesse dalla tua azienda.',
    'Durante il caricamento, **Interrompi** ferma i file non ancora inviati.',
    'Se cambi pagina durante il caricamento, l’app chiede conferma: uscendo la coda si ferma.',
  ],
  tour: [
    {
      ancora: 'fatt-ric.filtri',
      titolo: 'Filtri',
      testo: "Restringi l'elenco per testo, tipo, date o canale di arrivo.",
      lato: 'bottom',
    },
    {
      ancora: 'fatt-ric.elenco',
      titolo: 'Elenco',
      testo: 'Premi una riga per leggere la fattura.',
      lato: 'top',
    },
    {
      ancora: 'fatt-ric.carica',
      titolo: 'Carica fatture',
      testo: 'Da qui carichi i file scaricati dal cassetto fiscale.',
      lato: 'bottom',
      ruoli: SCRITTURA,
    },
  ],
  collegate: ['/sdi/configurazione'],
  versione: 1,
}
