import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_PACCHETTI: GuidaPagina = {
  rotta: '/conservazione/pacchetti',
  titolo: 'Pacchetti di conservazione',
  vociDiMenu: ['Pacchetti di conservazione'],
  modulo: 'conservazione',
  aCosaServe: 'Qui segui i pacchetti di documenti preparati da WasteFlow per il conservatore.',
  cosaVedi: [
    {
      nome: 'Riepilogo',
      testo: 'Ambiente, numero di pacchetti per stato e scadenza del registro.',
    },
    { nome: 'Filtri', testo: '**Tipo**, **Stato**, **Ambiente** e periodo.' },
    {
      nome: 'Elenco',
      testo: 'Tipo, chiave, versione, periodo, ambiente, stato e tentativi di ogni pacchetto.',
    },
    { nome: 'Aggiorna', testo: 'Rilegge l’elenco e il riepilogo.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per trovare un pacchetto',
      passi: [
        'Scegli i filtri che ti servono.',
        'Premi **Applica**.',
        'Premi **Apri** sulla riga del pacchetto.',
      ],
    },
    {
      titolo: 'Per preparare subito i pacchetti',
      ruoli: AMMINISTRATORI,
      passi: [
        'Controlla nella configurazione che la connessione sia verificata.',
        'Controlla che **Versamento attivo** sia acceso.',
        'Controlla che ci sia la data in **Versa i documenti prodotti dal**.',
        'Premi **Prepara ora**.',
        'Leggi il messaggio con il numero di pacchetti creati.',
      ],
    },
  ],
  parole: [
    {
      termine: 'Pacchetto',
      significato: 'Un gruppo di documenti, con il suo indice, destinato al conservatore.',
    },
  ],
  attenzione: [
    'Oggi nessun conservatore reale è collegato: i documenti non vengono conservati a norma da qui.',
    'Un pacchetto **Da versare** non è ancora stato inviato: i versamenti possono essere spenti.',
    'Controlla l’ambiente: **Test** è una prova.',
    'Se l’aggiornamento automatico si ferma, premi **Aggiorna**.',
  ],
  tour: [
    {
      ancora: 'cons-pacc.riepilogo',
      titolo: 'Riepilogo',
      testo: 'Controlla l’ambiente e quanti pacchetti ci sono per stato.',
      lato: 'bottom',
    },
    {
      ancora: 'cons-pacc.filtri',
      titolo: 'Filtri',
      testo: 'Scegli tipo, stato, ambiente o periodo e premi **Applica**.',
      lato: 'bottom',
    },
    {
      ancora: 'cons-pacc.elenco',
      titolo: 'Elenco',
      testo: 'Con **Apri** vedi documenti e cronologia.',
      lato: 'top',
    },
    {
      ancora: 'cons-pacc.prepara',
      titolo: 'Prepara ora',
      testo: 'Crea i pacchetti senza aspettare. Non li segna come conservati.',
      lato: 'bottom',
      ruoli: AMMINISTRATORI,
    },
  ],
  collegate: ['/conservazione/configurazione'],
  versione: 1,
}
