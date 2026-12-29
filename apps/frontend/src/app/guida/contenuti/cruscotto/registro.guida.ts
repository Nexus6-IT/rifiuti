import { GuidaPagina } from '../../modello'

export const GUIDA_REGISTRO: GuidaPagina = {
  rotta: '/registro',
  titolo: 'Registro cronologico C/S',
  vociDiMenu: ['Registro C/S'],
  modulo: 'registro',
  aCosaServe: 'Qui tieni il registro di carico e scarico dei rifiuti, un movimento per riga.',
  cosaVedi: [
    {
      nome: 'Filtri',
      testo:
        'Scegli tipo di movimento, codice CER, periodo (**Dal** e **Al**, estremi compresi) e, se hai più registri, la sede.',
    },
    {
      nome: 'Tabella',
      testo:
        'Numero, data, CER, causale, quantità, controparte, formulario e stato di ogni movimento.',
    },
    {
      nome: 'Stato',
      testo:
        'Indica se il movimento è **Nei termini** o **Fuori termine**, e segnala rettifiche e annullamenti.',
    },
    {
      nome: 'Occhio accanto al numero',
      testo: 'Apre il dettaglio del movimento.',
    },
    {
      nome: 'Trasmissione a RENTRI',
      testo:
        'Con il modulo RENTRI, e una sede determinata, compare il riquadro per la trasmissione.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per registrare un movimento',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Registra movimento**.',
        'Scegli la sede in **Sede del registro**, se il campo compare.',
        'Scegli **Carico** o **Scarico**, poi la **Causale**.',
        'Controlla la **Data operazione**.',
        'Scrivi il **Codice CER** e la quantità.',
        'Premi **Registra**.',
      ],
      risultato:
        'Il movimento riceve il numero progressivo e la data di registrazione dal sistema.',
    },
    {
      titolo: 'Per rettificare un movimento',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Rettifica** sulla riga del movimento.',
        'Cambia i dati sbagliati.',
        'Scrivi il **Motivo della correzione**.',
        'Premi **Rettifica** in fondo alla finestra.',
        'Conferma, se la finestra chiede una conferma.',
      ],
      risultato: 'Nasce una nuova annotazione. La vecchia resta nel registro come rettificata.',
    },
    {
      titolo: 'Per annullare un movimento',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Annulla** sulla riga del movimento.',
        'Scrivi il **Motivo della correzione**.',
        'Premi **Annulla il movimento**.',
        'Conferma, se la finestra chiede una conferma.',
      ],
      risultato:
        'Nasce una nuova annotazione. Il movimento resta nel registro, segnato come annullato.',
    },
    {
      titolo: 'Per scaricare il registro',
      passi: [
        'Scegli i filtri e premi **Filtra**.',
        'Premi **Esporta** per il PDF.',
        'Per il file Excel, apri il menu accanto a **Esporta** e scegli **Esporta Excel**.',
        'Controlla nel messaggio finale quanti movimenti sono nel file.',
      ],
    },
    {
      titolo: 'Per inserire le giacenze di partenza',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Premi **Giacenze iniziali**.',
        'Premi **Aggiungi giacenza iniziale**.',
        'Scrivi CER, quantità, unità e data **In deposito dal**.',
        'Premi **Aggiungi**.',
      ],
    },
    {
      titolo: "Per controllare l'integrità del registro",
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Scegli la sede nel filtro **Sede**, se non è già determinata.',
        'Premi **Verifica catena**.',
        "Leggi l'esito sotto i filtri.",
      ],
      risultato: "Controlla le annotazioni dell'anno in corso e che non manchino numeri.",
    },
  ],
  parole: [
    { termine: 'Carico', significato: 'Rifiuto che entra nel deposito.' },
    { termine: 'Scarico', significato: 'Rifiuto che esce dal deposito.' },
    { termine: 'Giacenza', significato: 'La quantità di un rifiuto ancora in deposito.' },
    {
      termine: 'Rettifica',
      significato: 'Una nuova annotazione che sostituisce quella sbagliata.',
    },
  ],
  attenzione: [
    'Uno scarico in kg o tonnellate che supera la giacenza del codice CER viene rifiutato.',
    'Con litri o metri cubi l’app non blocca: controlla tu la giacenza.',
    'Il file esportato contiene tutti i movimenti del filtro.',
    'Il PDF arriva a 5.000 movimenti: oltre, usa l’Excel o scegli un periodo più breve. L’Excel arriva a 20.000.',
    'Con il blocco **Fatturazione** i pulsanti sono **Registra senza collegare** e **Registra e conferma legame**.',
    "**Imposta il primo numero dell'anno** compare agli amministratori solo prima del primo movimento. Si usa una volta sola.",
    "L'app non controlla se l'obbligo di trasmettere il registro a RENTRI riguarda la tua azienda.",
  ],
  tour: [
    { titolo: 'Il registro', testo: 'Ogni riga è un carico o uno scarico.' },
    {
      ancora: 'registro.filtri',
      titolo: 'Filtri',
      testo: 'Restringi le righe per tipo, codice CER o sede.',
      lato: 'bottom',
    },
    {
      ancora: 'registro.nuovo',
      titolo: 'Nuovo movimento',
      testo: 'Apre il modulo per un carico o uno scarico.',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      lato: 'bottom',
    },
    {
      ancora: 'registro.elenco',
      titolo: 'Elenco',
      testo: 'Qui leggi i movimenti e il loro stato.',
      lato: 'top',
    },
    {
      ancora: 'registro.esporta',
      titolo: 'Esporta',
      testo: 'Scarica il registro filtrato in PDF o Excel.',
      lato: 'bottom',
    },
    {
      ancora: 'registro.causali',
      titolo: 'Causali',
      testo: 'Gestisce le causali del registro.',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      lato: 'bottom',
    },
    {
      ancora: 'registro.verifica',
      titolo: 'Verifica catena',
      testo: "Controlla l'integrità del registro dell'anno.",
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      lato: 'bottom',
    },
  ],
  collegate: ['/anomalie', '/giacenze', '/fir'],
  versione: 1,
}
