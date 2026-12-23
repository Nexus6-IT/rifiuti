import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_DOCUMENTO: GuidaPagina = {
  rotta: '/fatturazione/documenti/:id',
  titolo: 'Dettaglio del documento',
  vociDiMenu: [],
  comeSiArriva: 'Vai a **Documenti di fattura** e premi **Apri** sulla riga del documento.',
  modulo: 'contratti',
  aCosaServe: 'Qui leggi un documento di fattura in tutte le sue parti.',
  cosaVedi: [
    { nome: 'Testata', testo: 'Cliente, contratto, registro, data, numero e stato.' },
    { nome: 'Righe', testo: 'Descrizione, quantità, prezzo, sconto, importo e IVA.' },
    { nome: 'Riepilogo IVA e Rate', testo: 'IVA per aliquota e, se presenti, le scadenze.' },
    { nome: 'Totali', testo: 'Imponibile, IVA, eventuale bollo, totale e netto a pagare.' },
    { nome: 'PDF', testo: 'Scarica il documento in PDF.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per scaricare il PDF',
      passi: ['Premi **PDF**.'],
    },
    {
      titolo: "Per scaricare l'XML o segnare la fattura come emessa",
      ruoli: AMMINISTRATORI,
      passi: [
        'Premi **Scarica XML** oppure **Segna come emesso**.',
        'Leggi l’avviso e conferma, se richiesto.',
      ],
      risultato:
        'Se non lo era già, il documento diventa emesso: non si annulla più né si invia allo SDI da qui.',
    },
    {
      titolo: 'Per annullare il documento',
      ruoli: AMMINISTRATORI,
      passi: [
        'Premi **Annulla**. Se è spento, leggi il motivo sotto il titolo.',
        'Scrivi il **Motivo (obbligatorio)**.',
        'Premi **Annulla il documento**.',
      ],
      risultato: 'Il numero torna disponibile.',
    },
    {
      titolo: 'Per stornare con una nota di credito',
      ruoli: AMMINISTRATORI,
      passi: [
        'Premi **Storna**.',
        'Scrivi il **Motivo (obbligatorio)** e controlla la **Data della nota di credito (obbligatorio)**.',
        'Segna la casella **Rifatturabile** se vuoi fatturare di nuovo i movimenti.',
        'Premi **Storna** nella finestra.',
      ],
      risultato:
        'La nota di credito è subito definitiva, con il numero successivo. Non si annulla né si storna.',
    },
    {
      titolo: "Per seguire l'invio allo SDI",
      modulo: 'sdi',
      passi: [
        'Leggi la sezione **Invio allo SDI** in fondo alla pagina.',
        'Premi **Aggiorna** per rileggere lo stato.',
        'Scarica la ricevuta con **XML**, quando presente.',
      ],
    },
  ],
  attenzione: [
    'Di ogni documento si può fare un solo storno.',
    'Senza **Rifatturabile** i movimenti restano fatturati, e la scelta non si cambia più.',
    '**Annulla** vale di norma solo per l’ultimo numero del registro, non ancora emesso.',
    'Se lo SDI scarta la fattura, può comparire **Annulla e rifattura**: il numero resta usato.',
  ],
  tour: [
    {
      ancora: 'fatt-dett.azioni',
      titolo: 'Stato e azioni',
      testo: 'Qui vedi lo stato e i pulsanti disponibili per questo documento.',
      lato: 'bottom',
    },
    {
      ancora: 'fatt-dett.righe',
      titolo: 'Righe',
      testo: 'Controlla quantità, prezzi e IVA.',
      lato: 'top',
    },
    {
      ancora: 'fatt-dett.totali',
      titolo: 'Totali',
      testo: 'Controlla il totale del documento e il netto a pagare.',
      lato: 'top',
    },
  ],
  collegate: ['/fatturazione/documenti'],
  versione: 1,
}
