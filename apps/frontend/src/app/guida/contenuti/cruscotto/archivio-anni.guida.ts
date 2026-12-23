import { GuidaPagina } from '../../modello'

export const GUIDA_ARCHIVIO_ANNI: GuidaPagina = {
  rotta: '/archivio-anni',
  titolo: 'Archivio anni precedenti',
  vociDiMenu: ['Archivio anni precedenti'],
  modulo: 'registro',
  ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  aCosaServe:
    'Qui consulti i dati del gestionale precedente, per gli anni prima del passaggio. Non puoi modificarli.',
  cosaVedi: [
    { nome: 'Anni', testo: 'Un pulsante per ogni anno archiviato.' },
    {
      nome: "Tabelle dell'archivio",
      testo: 'Per esempio movimenti, formulari o MUD. Il numero indica le righe.',
    },
    { nome: 'Dettaglio', testo: 'Con **Apri** vedi tutti i campi originali di una riga.' },
    {
      nome: 'Documenti forniti dal cliente',
      testo: "I documenti caricati per l'anno, per esempio ricevute e MUD telematici.",
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per cercare un dato di un anno passato',
      passi: [
        "Scegli l'anno.",
        'Scegli la tabella.',
        'Scrivi **Dal**, **Al**, **CER**, **Protocollo** o **Controparte**.',
        'Premi **Cerca**.',
        'Premi **Apri** sulla riga che ti interessa.',
      ],
    },
    {
      titolo: "Per scaricare l'archivio di un anno",
      passi: ["Scegli l'anno.", "Premi **Scarica il pacchetto d'archivio (ZIP)**."],
    },
    {
      titolo: 'Per scaricare un documento',
      passi: [
        "Scegli l'anno.",
        'Trova il documento in **Documenti forniti dal cliente**.',
        'Premi **Scarica**.',
      ],
    },
  ],
  attenzione: [
    'Questi dati non sono il registro vigente: non entrano nel registro, nelle giacenze o nei formulari.',
    'Se non ci sono anni archiviati, la pagina scrive **Nessun anno archiviato per questa azienda.**',
  ],
  tour: [
    {
      ancora: 'archivio.avviso',
      titolo: 'Sola consultazione',
      testo: 'Qui leggi i dati vecchi, senza modificarli.',
      lato: 'bottom',
    },
    {
      ancora: 'archivio.anni',
      titolo: 'Anni',
      testo: "Scegli l'anno da consultare.",
      lato: 'bottom',
    },
    {
      ancora: 'archivio.filtri',
      titolo: 'Ricerca',
      testo: 'Restringi le righe e premi **Cerca**.',
      lato: 'bottom',
    },
    {
      ancora: 'archivio.tabella',
      titolo: 'Righe',
      testo: 'Apri una riga per i dettagli.',
      lato: 'top',
    },
    {
      ancora: 'archivio.pacchetto',
      titolo: 'Pacchetto',
      testo: "Scarica l'archivio dell'anno in un file ZIP.",
      lato: 'bottom',
    },
    {
      ancora: 'archivio.documenti',
      titolo: 'Documenti',
      testo: "Scarica i documenti dell'anno scelto.",
      lato: 'top',
    },
  ],
  collegate: ['/registro'],
  versione: 1,
}
