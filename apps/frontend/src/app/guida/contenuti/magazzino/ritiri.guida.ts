import { GuidaPagina } from '../../modello'

export const GUIDA_RITIRI: GuidaPagina = {
  rotta: '/ritiri',
  titolo: 'Ritiri',
  vociDiMenu: ['Ritiri'],
  modulo: 'ritiri',
  aCosaServe:
    'Qui programmi i ritiri dai produttori, prepari i relativi FIR e stampi il foglio di viaggio.',
  cosaVedi: [
    { nome: 'Filtri', testo: 'Periodo e stato. **Filtri** aggiunge CER, mezzo e ditte.' },
    {
      nome: 'Elenco dei ritiri',
      testo: 'Data, produttore, destinatario, CER, quantità e stato di ogni ritiro.',
    },
    {
      nome: 'Stato',
      testo:
        '**Da generare**, **FIR in bozza**, **FIR emesso**, **In trasporto**, **Consegnato**, **Non eseguito** o **Annullato**.',
    },
    {
      nome: 'Lucchetto',
      testo:
        'Accanto alla data: il ritiro è assegnato a mano e la proposta dei giri non lo cambia.',
    },
    { nome: 'Distinta', testo: 'Scarica il PDF dei ritiri di un giorno.' },
    {
      nome: 'Ritiri del giorno',
      testo: 'Apre il giro di un giorno, pensato anche per il telefono.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per programmare un ritiro',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo ritiro**.',
        'Scegli data, produttore, trasportatore e destinatario.',
        'Scegli il **Codice CER** e scrivi descrizione e **Quantità presunta**.',
        'Segna **Ripeti il ritiro** se serve più volte, poi indica intervallo e data finale.',
        'Premi **Crea il ritiro** o il pulsante con il numero di ritiri.',
      ],
    },
    {
      titolo: 'Per pianificare i giri di un giorno',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Scegli il giorno in **Dal**.', 'Premi **Pianifica giri**.'],
    },
    {
      titolo: 'Per generare le bozze dei FIR',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Segna i ritiri **Da generare**.',
        'Premi **Genera FIR**.',
        'Controlla l’esito riga per riga.',
      ],
      risultato: 'Vengono create solo le bozze, senza emissione. Al massimo 100 ritiri alla volta.',
    },
    {
      titolo: 'Per emettere le bozze',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Segna i ritiri con **FIR in bozza**.',
        'Premi **Emetti FIR**: l’emissione parte subito.',
        'Aspetta l’esito di ogni riga, oppure premi **Interrompi**.',
        'Premi **Chiudi**.',
      ],
    },
    {
      titolo: 'Per stampare i FIR o la distinta',
      passi: [
        'Segna i ritiri che hanno un FIR, al massimo 100, e premi **Stampa FIR**.',
        'Per il foglio di viaggio, premi **Distinta**.',
        'Scegli il **Giorno** e premi **Scarica la distinta**.',
      ],
    },
    {
      titolo: 'Per chiudere o spostare un ritiro',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri il menu con i tre puntini sulla riga del ritiro.',
        'Scegli **Non eseguito** o **Annulla il ritiro** e scrivi il motivo.',
        'Per un ritiro non eseguito, scegli **Riprogramma** e indica la nuova data.',
      ],
    },
  ],
  attenzione: [
    'Con un FIR attivo il ritiro non si modifica. Per annullarlo, annulla prima il FIR.',
    'Se la firma non riesce, l’emissione si ferma e i FIR restanti restano in bozza.',
    'L’emissione si ferma anche per un errore del server o un permesso negato.',
    'Se molte righe dicono «Il FIR non si può emettere», controlla i numeri in **Blocchi e vidimazione RENTRI**.',
    'I FIR emessi non tornano in bozza: si annullano uno a uno.',
    'I ritiri ripetuti hanno un massimo: le date oltre non vengono create.',
    '**Interrompi** ferma l’emissione dopo il FIR in corso.',
    'Con il modulo RENTRI e la modalità Automatica o Ibrida, l’emissione avvia subito l’invio. Senza numeri vidimati il FIR non si emette.',
  ],
  tour: [
    {
      ancora: 'ritiri.filtri',
      titolo: 'Cerca',
      testo: 'Restringi l’elenco per periodo e stato.',
      lato: 'bottom',
    },
    {
      ancora: 'ritiri.nuovo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Nuovo ritiro',
      testo: 'Programma un ritiro, anche ripetuto.',
      lato: 'bottom',
    },
    {
      ancora: 'ritiri.elenco',
      titolo: 'Elenco',
      testo: 'Segna i ritiri su cui vuoi lavorare.',
      lato: 'top',
    },
    {
      ancora: 'ritiri.genera',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Genera FIR',
      testo: 'Crea le bozze per i ritiri segnati.',
      lato: 'bottom',
    },
    {
      ancora: 'ritiri.pianifica',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Pianifica giri',
      testo: 'Dividi i ritiri di un giorno fra mezzi e autisti.',
      lato: 'bottom',
    },
    {
      ancora: 'ritiri.distinta',
      titolo: 'Distinta',
      testo: 'Scarica il foglio di viaggio di un giorno.',
      lato: 'bottom',
    },
  ],
  collegate: ['/ritiri/giri', '/ritiri/giorno', '/autisti'],
  versione: 2,
}
