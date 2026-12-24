import { GuidaPagina } from '../../modello'

export const GUIDA_GIACENZE: GuidaPagina = {
  rotta: '/giacenze',
  titolo: 'Giacenze e deposito temporaneo',
  vociDiMenu: ['Giacenze'],
  modulo: 'giacenze',
  aCosaServe:
    'Qui vedi quanto rifiuto risulta in deposito per ogni codice CER, sede per sede, con gli avvisi sui limiti.',
  cosaVedi: [
    {
      nome: 'Riquadri in alto',
      testo:
        'Codici con movimenti, anche a giacenza zero, chili totali, limiti superati e limiti in avvicinamento.',
    },
    {
      nome: 'Sede',
      testo: 'Compare con più registri. Mostra una sede sola o **Tutte le sedi**.',
    },
    {
      nome: 'Deposito temporaneo',
      testo:
        'Per ogni registro: **Soglie applicate**, avvisi **Superato** o **Preavviso** e residuo per codice CER.',
    },
    {
      nome: 'Residuo',
      testo:
        'La quantità ancora in deposito, con **In deposito dal**, **Da avviare entro** e i giorni trascorsi.',
    },
    {
      nome: 'Giacenze per codice CER',
      testo: 'Tabella con carico, scarico e giacenza in chili. Le altre unità compaiono a parte.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare il deposito di una sede',
      passi: [
        'Scegli la **Sede**, se il campo compare.',
        'Leggi gli avvisi del riquadro **Deposito temporaneo**.',
        'Premi la freccia accanto a un codice per vedere i lotti ancora in deposito.',
      ],
    },
    {
      titolo: 'Per impostare le soglie',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Soglie**.',
        'Scegli in **A chi si applicano** tutta l’azienda o una sede.',
        'Scegli il **Criterio del deposito**.',
        'Controlla i chili, i giorni e il preavviso che compaiono.',
        'Premi **Salva**.',
      ],
      risultato: 'La pagina si ricarica con le nuove soglie.',
    },
  ],
  parole: [
    { termine: 'Giacenza', significato: 'La quantità caricata e non ancora scaricata.' },
    {
      termine: 'Lotto',
      significato: 'La parte di un carico, o della giacenza iniziale, ancora in deposito.',
    },
  ],
  attenzione: [
    'Il controllo sulla quantità considera solo i chili: metri cubi e litri restano fuori.',
    'Criterio **Temporale**: avvio a recupero o smaltimento ogni tre mesi.',
    'Criterio **Quantitativo**: fino a 30 m³, di cui 10 di pericolosi, e comunque entro un anno.',
    'I kg predefiniti contano 1 m³ come 1.000 kg: controlla che valgano per i tuoi rifiuti.',
    'La pagina conta tutta la giacenza fisica del registro, anche i rifiuti ricevuti da terzi.',
    'Uno scarico legato a un FIR poi annullato resta contato: la tabella lo segnala.',
  ],
  tour: [
    {
      ancora: 'giacenze.riepilogo',
      titolo: 'Riepilogo',
      testo: 'Qui leggi subito quanto è in deposito e quanti limiti richiedono attenzione.',
      lato: 'bottom',
    },
    {
      ancora: 'giacenze.soglie',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      titolo: 'Soglie',
      testo: 'Imposta i limiti dell’azienda o di una sede.',
      lato: 'bottom',
    },
    {
      ancora: 'giacenze.deposito',
      titolo: 'Deposito temporaneo',
      testo: 'Soglie, avvisi e residuo per codice CER di ogni registro.',
      lato: 'top',
    },
    {
      ancora: 'giacenze.abbinamenti',
      titolo: 'Abbinamenti',
      testo: 'Apre il confronto fra carichi e scarichi in stoccaggio R13/D15.',
      lato: 'bottom',
    },
    {
      ancora: 'giacenze.tabella',
      titolo: 'Giacenze per codice',
      testo: 'Carico, scarico e giacenza di ogni codice CER.',
      lato: 'top',
    },
  ],
  collegate: ['/giacenze/abbinamenti'],
  versione: 1,
}
