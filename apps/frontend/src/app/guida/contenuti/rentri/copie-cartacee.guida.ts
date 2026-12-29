import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_COPIE_CARTACEE: GuidaPagina = {
  rotta: '/rentri/copie-cartacee',
  titolo: 'Copie cartacee dei FIR',
  vociDiMenu: ['Copie cartacee FIR'],
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  aCosaServe:
    'Qui carichi la scansione di un formulario su carta e gestisci le copie che l’ente ti rende disponibili.',
  cosaVedi: [
    {
      nome: 'Copie cartacee',
      testo: 'Il modulo di caricamento e, sotto, **Copie caricate e ricevute**.',
    },
    {
      nome: 'Da gestire',
      testo: 'Solo un elenco: copie da confermare e copie di formulari che WasteFlow non conosce.',
    },
    {
      nome: 'Scansioni salvate in continuità',
      testo: 'Compare se hai scansioni salvate mentre l’ente non era disponibile.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per caricare una copia cartacea',
      passi: [
        'Carica il file in **Scansione del formulario**: PDF, JPG o PNG, massimo 5 MB.',
        'Scrivi **Numero del FIR**, **Data di emissione** e i dati del **Produttore**.',
        'Scrivi codice fiscale e denominazione dei **Trasportatori a cui rendere disponibile la copia**.',
        'Premi **Carica la copia**.',
      ],
      risultato: 'Con la continuità attiva il pulsante diventa **Salva la scansione**.',
    },
    {
      titolo: 'Per caricare una scansione salvata',
      passi: ['Aspetta che la continuità sia chiusa.', "Premi **Carica all'ente** sulla riga."],
    },
    {
      titolo: 'Per rispondere a «È questa la tua copia?»',
      passi: [
        'Leggi quando e da chi è stata caricata ogni copia.',
        'Premi **Scarica** per confrontarla con la tua scansione.',
        'Premi **È questa** se è la tua: non parte nessun invio.',
        'Premi **Nessuna di queste** se è diversa.',
      ],
      risultato:
        'Dopo **Nessuna di queste** WasteFlow chiede ancora conferma: presso l’ente le copie saranno due.',
    },
    {
      titolo: 'Per cercare le copie nuove',
      passi: ['Premi **Controlla le copie**.'],
    },
    {
      titolo: 'Per gestire una copia ricevuta',
      passi: [
        'Apri la scheda **Copie cartacee** e cerca **Copie caricate e ricevute**.',
        'Premi **Scarica** per vedere il documento.',
        'Premi **Conferma** per la presa visione.',
        'Per tornare indietro premi **Annulla la conferma**.',
      ],
    },
  ],
  attenzione: [
    'La carica il trasportatore.',
    'I trasportatori sono facoltativi. Se ne indichi uno, servono codice fiscale e denominazione.',
    'Dalla pagina non puoi annullare un caricamento presso l’ente.',
    'Le copie digitali si confermano dal formulario.',
    '**Salva la scansione** vale solo per un FIR su carta della continuità in corso, non annullato.',
    'Il numero deve essere quello vidimato del FIR. La tua azienda deve essere il trasportatore.',
    'Le scansioni salvate in continuità non partono da sole: caricale con il pulsante.',
    '**Questa scansione è già in caricamento**: l’ente non ha ancora dato l’esito. Riprova dopo l’ora scritta nel messaggio.',
    '**È in corso il caricamento di un altro file**: per lo stesso FIR ne parte uno alla volta. Il messaggio dice quale file e da che ora riprovare.',
    '**L’ente non mostra in questo momento le copie già caricate**: la copia non è partita. Riprova fra qualche minuto.',
    '**La copia può risultare doppia**: un invio è rimasto senza esito e l’ente non mostra la copia. Controlla sul portale RENTRI prima di premere **Carica lo stesso**.',
    'WasteFlow chiede conferma anche quando per il FIR è già registrata una copia. Se è quella giusta, premi **Non caricare**.',
    '**È questa la tua copia?**: l’ente ha una copia che WasteFlow non riconosce. Finché non rispondi, la scansione non parte.',
    'WasteFlow registra chi ha confermato e che cosa ha risposto.',
    '**Non serve più**: il FIR è annullato, la copia è già caricata o non è dovuta. La scansione resta finché non premi **Elimina**.',
    'Con la continuità attiva non puoi controllare, confermare o caricare copie presso l’ente.',
    '**Elimina** cancella il file salvato: dovrai caricarlo di nuovo.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Copie cartacee',
      testo: 'Qui gestisci le copie dei formulari compilati su carta.',
    },
    {
      ancora: 'rentri-copie.schede',
      titolo: 'Due sezioni',
      testo: 'Scegli tra caricamento ed elenco delle copie da gestire.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-copie.modulo',
      titolo: 'Caricamento',
      testo: 'Compila i dati e allega la scansione.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-copie.controlla',
      titolo: 'Controlla le copie',
      testo: 'Chiede all’ente le copie nuove.',
      lato: 'left',
    },
    {
      ancora: 'rentri-copie.elenco',
      titolo: 'Elenco',
      testo: 'Qui scarichi e confermi le copie.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/continuita'],
  versione: 3,
}
