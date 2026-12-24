import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_DOCUMENTI: GuidaPagina = {
  rotta: '/fatturazione/documenti',
  titolo: 'Documenti di fattura',
  vociDiMenu: ['Documenti di fattura'],
  modulo: 'contratti',
  aCosaServe: 'Qui trovi i documenti di fattura: bozze, definitivi e annullati.',
  cosaVedi: [
    {
      nome: 'Filtri',
      testo: '**Registro**, **Anno**, **Stato**, **Cliente** e date **Dal** e **Al**.',
    },
    {
      nome: 'Elenco',
      testo: 'Numero, data, cliente, tipo, stato e totale. Gli annullati hanno il testo barrato.',
    },
    { nome: 'Caselle', testo: 'Servono per scegliere i documenti da usare.' },
    {
      nome: 'Esporta CSV',
      testo: 'Scarica uno zip con i CSV dei documenti scelti o filtrati, annullati compresi.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aprire un documento',
      passi: ['Trova il documento con i filtri.', 'Premi **Apri**.'],
    },
    {
      titolo: 'Per esportare in CSV',
      passi: [
        'Segna le caselle dei documenti, oppure imposta un filtro senza **Stato** e **Stato SDI**.',
        'Premi **Esporta CSV**.',
      ],
    },
    {
      titolo: "Per esportare l'XML o il file del gestionale",
      ruoli: AMMINISTRATORI,
      passi: [
        'Scegli i documenti con le caselle o con i filtri.',
        'Premi **Esporta XML (zip)** o il pulsante che inizia con **Esporta per**.',
        'Leggi gli avvisi e premi **Esporta**.',
      ],
      risultato:
        'I documenti non ancora emessi diventano emessi: non si possono più annullare né inviare allo SDI da qui.',
    },
    {
      titolo: 'Per completare le mappature richieste',
      ruoli: AMMINISTRATORI,
      passi: [
        'Leggi le mappature mancanti mostrate sopra l’elenco.',
        'Premi **Completa le mappature**.',
        "Ripeti l'export dopo il salvataggio.",
      ],
    },
    {
      titolo: 'Per inviare documenti allo SDI',
      ruoli: AMMINISTRATORI,
      modulo: 'sdi',
      passi: [
        'Segna le caselle dei documenti.',
        'Premi **Invia allo SDI**.',
        'Controlla gli avvisi nella finestra.',
        'Segna **Confermo l’invio dei documenti già emessi**, se la finestra lo chiede.',
        'Premi di nuovo **Invia allo SDI**.',
        'Leggi quanti documenti sono in coda e perché altri non lo sono.',
      ],
      risultato:
        'I documenti in coda diventano emessi: non si annullano più, salvo uno scarto dello SDI.',
    },
  ],
  attenzione: [
    'Con il filtro **Stato** o **Stato SDI** attivo, per esportare devi segnare i documenti.',
    'Cambiando un filtro, le caselle segnate si azzerano.',
    'Oggi nessun provider reale è collegato: l’invio allo SDI non è disponibile.',
  ],
  tour: [
    {
      ancora: 'fatt-doc.filtri',
      titolo: 'Filtri',
      testo: "Restringi l'elenco per registro, anno, stato, cliente o date.",
      lato: 'bottom',
    },
    {
      ancora: 'fatt-doc.elenco',
      titolo: 'Elenco',
      testo: 'Segna le caselle o premi **Apri** per il dettaglio.',
      lato: 'top',
    },
    {
      ancora: 'fatt-doc.csv',
      titolo: 'Esporta CSV',
      testo: 'Serve una selezione o un filtro senza **Stato** e **Stato SDI**.',
      lato: 'bottom',
    },
    {
      ancora: 'fatt-doc.xml',
      titolo: 'Export XML',
      testo: 'Attenzione: i documenti esportati diventano emessi.',
      lato: 'bottom',
      ruoli: AMMINISTRATORI,
    },
  ],
  collegate: ['/fatturazione/elaborazioni', '/fatturazione/export-contabile'],
  versione: 1,
}
