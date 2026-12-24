import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_SCOSTAMENTI: GuidaPagina = {
  rotta: '/fatturazione/scostamenti',
  titolo: 'Scostamenti',
  vociDiMenu: ['Scostamenti'],
  modulo: 'contratti',
  aCosaServe:
    'Qui trovi i movimenti corretti dopo essere stati fatturati. La fattura non cambia da sola.',
  cosaVedi: [
    { nome: 'Documento', testo: 'Numero e data della fattura, con il collegamento al dettaglio.' },
    { nome: 'Correzione', testo: 'Rettifica, annullo, cambio di CER o cambio di causale.' },
    { nome: 'Quantità', testo: 'La quantità fatturata e quella attuale, a confronto.' },
    { nome: 'Importi', testo: "L'importo fatturato e quello attuale." },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare uno scostamento',
      passi: [
        'Controlla quantità e importi della riga.',
        'Premi il numero del documento per aprire la fattura.',
      ],
    },
    {
      titolo: 'Per lasciare la fattura com’è',
      ruoli: AMMINISTRATORI,
      passi: [
        "Premi **Presa d'atto** sulla riga.",
        'Scrivi la **Nota (obbligatorio)**, al massimo 200 caratteri.',
        "Premi **Registra la presa d'atto**.",
      ],
    },
    {
      titolo: 'Per stornare e rifatturare',
      ruoli: AMMINISTRATORI,
      passi: [
        'Premi **Storna e rifattura** sulla riga.',
        'Scrivi il **Motivo (obbligatorio)** e controlla la data della nota di credito.',
        'Premi **Storna**.',
      ],
      risultato:
        'Nasce una nota di credito e i movimenti tornano disponibili per una nuova fattura.',
    },
  ],
  parole: [
    {
      termine: 'Storno',
      significato: 'La nota di credito con cui si corregge una fattura già numerata.',
    },
  ],
  attenzione: [
    "Se la fattura non si può stornare, si apre solo il suo dettaglio, con l'eventuale motivo.",
  ],
  tour: [
    {
      titolo: 'Scostamenti',
      testo: 'Ogni riga è un movimento cambiato dopo la fattura.',
    },
    {
      ancora: 'fatt-scost.elenco',
      titolo: 'Confronto',
      testo: 'Confronta quantità e importi fatturati con quelli attuali.',
      lato: 'top',
    },
    {
      ancora: 'fatt-scost.pagine',
      titolo: 'Pagine',
      testo: 'Passa alle altre righe.',
      lato: 'top',
    },
  ],
  collegate: ['/fatturazione/documenti'],
  versione: 1,
}
