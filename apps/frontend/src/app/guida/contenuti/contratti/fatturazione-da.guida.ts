import { GuidaPagina } from '../../modello'

export const GUIDA_FATTURAZIONE_DA: GuidaPagina = {
  rotta: '/clienti/fatturazione',
  titolo: 'Impostazioni di fatturazione',
  vociDiMenu: ['Fatturazione da'],
  modulo: 'contratti',
  aCosaServe:
    'Qui stabilisci da quale data i movimenti entrano nella fatturazione, i tuoi dati fiscali e la numerazione.',
  cosaVedi: [
    {
      nome: 'Fatturazione da',
      testo: 'Entrano nella fatturazione solo i movimenti con quella data o successiva.',
    },
    {
      nome: 'Fatturazione spenta',
      testo: "L'avviso compare quando non c'è nessuna data.",
    },
    {
      nome: 'Definitive attive',
      testo: 'Se è spento, restano disponibili anteprime ed esportazione CSV.',
    },
    {
      nome: 'Dati del cedente',
      testo: 'I dati fiscali della tua azienda per le fatture.',
    },
    {
      nome: 'Numerazione',
      testo: "L'ultimo numero e l'ultima data di ogni registro IVA.",
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per impostare la data di partenza',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Scegli la data in **Fatturazione da**.',
        'Premi **Salva**.',
        'Leggi quanti movimenti cambiano, se compare la richiesta, e premi **Conferma**.',
      ],
    },
    {
      titolo: 'Per spegnere la fatturazione',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: ['Premi **Spegni la fatturazione**.', 'Conferma, se la pagina lo chiede.'],
    },
    {
      titolo: 'Per impostare il numero di partenza',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        "Apri la linguetta **Numerazione** e scegli l'**Anno**.",
        'Premi **Numero di partenza** sulla riga del registro, se presente.',
        "Scrivi il numero dell'ultima fattura già emessa altrove.",
        'Scrivi la **Data dell’ultima fattura**, se la conosci. Per un anno futuro lasciala vuota.',
        'Premi **Salva**.',
      ],
      risultato: 'La prossima fattura avrà il numero successivo.',
    },
    {
      titolo: 'Per controllare le impostazioni',
      ruoli: ['OPERATOR', 'VIEWER'],
      passi: [
        'Guarda la data in **Fatturazione da**.',
        'Apri le altre linguette per leggere dati e numerazione.',
      ],
    },
  ],
  attenzione: [
    'Gli amministratori accendono **Definitive attive** solo dopo la conferma del commercialista. Poi puoi rendere definitive le fatture: il numero arriva in quel momento.',
    'Solo gli amministratori possono modificare queste impostazioni.',
  ],
  tour: [
    {
      titolo: 'Prima di fatturare',
      testo: 'Questa pagina decide quando la fatturazione è accesa.',
    },
    {
      ancora: 'fatturazione-da.schede',
      titolo: 'Linguette',
      testo: 'Data di partenza, dati del cedente e numerazione.',
      lato: 'bottom',
    },
    {
      ancora: 'fatturazione-da.data',
      titolo: 'Data di partenza',
      testo: 'Solo i movimenti da questa data entrano nella fatturazione.',
      lato: 'bottom',
    },
    {
      ancora: 'fatturazione-da.definitive',
      titolo: 'Definitive',
      testo:
        'Quando è acceso puoi rendere definitive le fatture: il numero arriva in quel momento.',
      lato: 'top',
    },
  ],
  collegate: ['/legami/da-collegare'],
  versione: 1,
}
