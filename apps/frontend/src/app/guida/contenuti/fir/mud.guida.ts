import { GuidaPagina } from '../../modello'

export const GUIDA_MUD: GuidaPagina = {
  rotta: '/mud',
  titolo: 'MUD — Dichiarazione Ambientale',
  vociDiMenu: ['MUD'],
  modulo: 'mud',
  aCosaServe:
    'Qui prepari il riepilogo annuale dei rifiuti, scarichi il file MUD e ne segni la presentazione.',
  cosaVedi: [
    { nome: 'Anno dei dati', testo: 'Sceglie l’anno tra quelli per cui esiste il tracciato.' },
    {
      nome: 'Riepilogo',
      testo: 'Totali in kg di prodotto, recupero e smaltimento, e tabella per codice CER.',
    },
    {
      nome: 'Controlli',
      testo: 'Le voci **Da correggere** e gli avvisi da leggere prima di generare il file.',
    },
    {
      nome: 'Integrazioni',
      testo: 'Dati mancanti che completano il MUD senza modificare il registro.',
    },
    { nome: 'Presentazione', testo: 'Indica se e quando il MUD è stato segnato come presentato.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per vedere il riepilogo di un anno',
      passi: [
        'Scegli l’anno in **Anno dei dati**.',
        'Premi **Genera report**.',
        'Controlla le voci **Da correggere** e gli avvisi.',
      ],
    },
    {
      titolo: 'Per completare i dati mancanti',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Completa nelle integrazioni** accanto alla voce da correggere.',
        'Scrivi i dati richiesti nel riquadro **Integrazioni**.',
        'Premi **Salva integrazioni**.',
      ],
      risultato: 'Il riepilogo viene ricalcolato.',
    },
    {
      titolo: 'Per scaricare il file MUD',
      passi: [
        'Controlla di non avere voci **Da correggere**: finché restano, il file non si genera.',
        'Premi **Scarica file MUD**.',
        'Leggi la finestra, se si apre, e segna l’eventuale casella di conferma.',
        'Premi **Genera il file** nella finestra.',
      ],
      risultato: 'Il browser scarica il file telematico.',
    },
    {
      titolo: 'Per segnare il MUD come presentato',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Segna come presentato**.',
        'Scegli la **Data della presentazione** e il **File presentato**, se richiesto.',
        'Segna la casella di conferma, se compare.',
        'Premi **Segna come presentato** nella finestra.',
      ],
    },
    {
      titolo: 'Per annullare una presentazione segnata',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Annulla presentazione**.',
        'Scegli **Segnatura errata** oppure **Dichiarazione da sostituire**.',
        'Premi **Annulla presentazione** nella finestra.',
      ],
      risultato:
        '**Dichiarazione da sostituire**: il prossimo file annulla e sostituisce quella presentata. **Segnatura errata**: toglie solo la segnatura, se il MUD non è stato presentato.',
    },
    {
      titolo: 'Per indicare che il MUD non è dovuto',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Accendi l’interruttore **Questa azienda non è tenuta a presentare il MUD**.',
        'Scrivi il **Motivo**.',
        'Premi **Salva**.',
      ],
      risultato: 'Promemoria e scadenze del MUD vengono disattivati.',
    },
  ],
  parole: [
    { termine: 'MUD', significato: 'La dichiarazione ambientale annuale sui rifiuti.' },
    { termine: 'Tracciato', significato: 'Il formato del file previsto per un certo anno.' },
    {
      termine: 'Giacenza',
      significato: 'Il rifiuto ancora in deposito al 31 dicembre.',
    },
  ],
  attenzione: [
    'La pagina scarica il file ma non lo invia: la presentazione si fa fuori da WasteFlow.',
    '**Segna come presentato** registra solo la tua dichiarazione dentro WasteFlow.',
    'Se gli avvisi cambiano le quantità, il file lo genera solo un amministratore.',
    'Con più unità locali il file contiene più dichiarazioni. Ognuna paga il suo diritto di segreteria.',
    'I rifiuti prodotti fuori dall’unità locale non sono distinti: il file li attribuisce all’unità locale.',
  ],
  tour: [
    {
      ancora: 'mud.anno',
      titolo: 'Anno',
      testo: 'Scegli l’anno dei dati.',
      lato: 'bottom',
    },
    {
      ancora: 'mud.genera',
      titolo: 'Riepilogo',
      testo: 'Con **Genera report** vedi totali, controlli e codici CER.',
      lato: 'bottom',
    },
    {
      ancora: 'mud.scarica',
      titolo: 'File',
      testo: 'Da qui scarichi il file MUD dell’anno scelto.',
      lato: 'bottom',
    },
    {
      ancora: 'mud.obbligo',
      titolo: 'Obbligo',
      testo: 'Qui indichi se l’azienda non è tenuta al MUD.',
      lato: 'top',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
    },
  ],
  collegate: ['/fir'],
  versione: 1,
}
