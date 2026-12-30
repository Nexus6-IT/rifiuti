import { GuidaPagina } from '../../modello'

export const GUIDA_DASHBOARD: GuidaPagina = {
  rotta: '/dashboard',
  titolo: 'Panoramica',
  vociDiMenu: ['Dashboard'],
  aCosaServe:
    "Qui vedi le cose da fare oggi e il riepilogo dei formulari e dei rifiuti dell'azienda.",
  cosaVedi: [
    {
      nome: 'Da fare oggi',
      testo:
        'Scadenze e controlli che chiedono un intervento. Il riquadro non compare se non ci sono voci.',
    },
    {
      nome: 'FIR del mese e Formulari per mese',
      testo:
        'I formulari del mese in corso divisi per stato, e quelli degli ultimi dodici mesi. Il mese è quello della presa in carico; se manca, quello del trasporto.',
    },
    {
      nome: 'Deposito temporaneo',
      testo:
        'Con il modulo giacenze: barre che confrontano quantità e giorni in deposito con i limiti.',
    },
    { nome: 'FIR recenti', testo: 'Con il modulo FIR: gli ultimi cinque formulari.' },
    {
      nome: "Analisi dell'azienda",
      testo:
        'Conformità, firme, andamento, destinazione, codici CER e ditte più frequenti, sui formulari.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un formulario da qui',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'fir',
      passi: ['Premi **Nuovo FIR**.', 'Controlla che si apra la finestra del nuovo formulario.'],
    },
    {
      titolo: 'Per seguire una voce di Da fare oggi',
      passi: [
        'Leggi il titolo e il dettaglio della voce.',
        'Premi il collegamento a destra della voce, se presente.',
      ],
      risultato: 'Si apre la pagina dove puoi intervenire.',
    },
    {
      titolo: 'Per scaricare i dati riepilogativi',
      passi: [
        'Premi **Esporta CSV**.',
        'Per il telefono, premi il pulsante con i tre puntini e scegli **Esporta CSV**.',
        'Apri il file scaricato.',
      ],
      risultato: 'Il file riporta totali, stati, codici CER, conformità e andamento.',
    },
  ],
  parole: [
    { termine: 'FIR', significato: 'Il formulario che accompagna il trasporto dei rifiuti.' },
    { termine: 'CER', significato: 'Il codice di sei cifre che identifica il tipo di rifiuto.' },
  ],
  attenzione: [
    'In **Destinazione** i codici **R12** e **R13** stanno in **In attesa di recupero**, non nel **Recupero**.',
    "La voce **Conformità** è un punteggio calcolato dall'app: non è una certificazione.",
    '**Destinazione** e **Top 10 codici CER** sommano i chilogrammi dei formulari, senza bozze e annullati. Litri e altre unità senza peso non si sommano: la pagina dice quanti sono.',
    'Recupero o **Smaltimento** si legge dal codice R/D del formulario. Senza codice il formulario è **Non classificato**.',
    'La data di un formulario è quella della presa in carico; se manca, quella del trasporto. Un formulario importato oggi resta nel mese del trasporto.',
    'Bozze e annullati non entrano nel totale, nelle ditte più frequenti, nelle quantità e nell’andamento. La divisione per stato, **Conformità** e **Firme** li contano.',
    'Il tempo medio in **Firme** va dalla prima all’ultima firma dei FIR consegnati, non importati.',
    'La quantità è quella indicata sul formulario.',
    'Il file CSV ha le intestazioni in inglese.',
  ],
  tour: [
    { titolo: 'La panoramica', testo: 'È il punto di partenza: cose da fare e numeri principali.' },
    {
      ancora: 'dashboard.nuovo-fir',
      titolo: 'Nuovo FIR',
      testo: 'Apre la creazione di un formulario.',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      modulo: 'fir',
      lato: 'bottom',
    },
    {
      ancora: 'dashboard.da-fare',
      titolo: 'Da fare oggi',
      testo: 'Le voci urgenti stanno in alto.',
      lato: 'left',
    },
    {
      ancora: 'dashboard.fir-mese',
      titolo: 'FIR del mese',
      testo: 'Quanti formulari ci sono in ogni stato.',
      lato: 'bottom',
    },
    {
      ancora: 'dashboard.deposito',
      titolo: 'Deposito temporaneo',
      testo: 'Controlla quanto sei vicino ai limiti.',
      modulo: 'giacenze',
      lato: 'right',
    },
    {
      ancora: 'dashboard.analisi',
      titolo: "Analisi dell'azienda",
      testo: 'I riepiloghi sui formulari.',
      lato: 'top',
    },
    {
      ancora: 'dashboard.esporta',
      titolo: 'Esporta CSV',
      testo: 'Scarica i riepiloghi in un file.',
      lato: 'bottom',
    },
  ],
  collegate: ['/anomalie', '/registro', '/fir', '/giacenze'],
  versione: 1,
}
