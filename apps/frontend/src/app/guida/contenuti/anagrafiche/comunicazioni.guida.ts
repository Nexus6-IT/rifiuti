import { GuidaPagina, RuoloGuida } from '../../modello'

const OPERATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']
const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_COMUNICAZIONI: GuidaPagina = {
  rotta: '/comunicazioni',
  titolo: 'Comunicazioni O.R.SO.',
  vociDiMenu: ['Comunicazioni'],
  modulo: 'comunicazioni',
  aCosaServe:
    "Qui prepari il file annuale per l'Osservatorio: rifiuti ricevuti e prodotti, per mese e CER.",
  cosaVedi: [
    { nome: 'Sede e Anno', testo: 'Scegli di quale sede e di quale anno vedere i dati.' },
    { nome: 'Avvisi', testo: 'Elenca i problemi trovati nei dati e i movimenti coinvolti.' },
    { nome: 'Tabella', testo: 'Le quantità per mese, tipo e CER, con le operazioni.' },
    {
      nome: 'Configurazione della sede per i consorzi',
      testo: 'Le impostazioni di ogni consorzio per la sede scelta.',
    },
    {
      nome: 'Consorzi: regole di marcatura',
      testo: 'Le regole che decidono quali movimenti sono di un consorzio.',
    },
    { nome: 'Estratto per consorzio', testo: 'Scarica un CSV per consorzio e periodo.' },
    { nome: 'Storico', testo: "I file generati per la sede e l'anno scelti." },
    {
      nome: 'CONOU e COBAT, Comunicazione O.R.R. Campania',
      testo: 'Aprono le altre due pagine di comunicazione.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per generare il file annuale',
      ruoli: OPERATORI,
      passi: [
        "Scegli la **Sede** e l'**Anno**.",
        'Leggi la sezione **Avvisi**, se compare, e correggi i dati segnalati.',
        'Controlla la tabella.',
        'Premi **Genera**.',
        'Premi **Scarica file** nello **Storico**.',
      ],
    },
    {
      titolo: 'Per registrare che hai inviato il file',
      ruoli: OPERATORI,
      passi: [
        'Trova il file nello **Storico**.',
        'Premi **Segna inviata**.',
        'Conferma con **Segna inviata**.',
      ],
      risultato: 'Lo stato del file diventa **Inviata**.',
    },
    {
      titolo: 'Per cambiare la modalità del file',
      ruoli: OPERATORI,
      passi: [
        'Scegli **O.R.SO.** nel campo **Consorzio** della configurazione.',
        'Scegli **Normale** o **Dettagliata** in **Modalità**.',
        'Premi **Salva configurazione**.',
      ],
    },
    {
      titolo: 'Per aggiungere una regola di marcatura',
      ruoli: AMMINISTRATORI,
      passi: [
        'Premi **Nuova regola**.',
        'Scegli il **Consorzio** e scrivi il **CER**.',
        'Scegli il **Verso**.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: "Per scaricare l'estratto di un consorzio",
      passi: [
        'Scegli il **Consorzio** nella sezione **Estratto per consorzio**.',
        'Scegli le date **Dal** e **Al**.',
        'Premi **Scarica estratto CSV**.',
      ],
    },
  ],
  parole: [
    {
      termine: 'O.R.SO.',
      significato: 'Osservatorio Rifiuti Sovraregionale, a cui è diretta la comunicazione annuale.',
    },
    {
      termine: 'Marcatura',
      significato: "L'assegnazione di un movimento del registro a un consorzio.",
    },
    {
      termine: 'Avviso bloccante',
      significato: 'Un problema che impedisce di generare il file.',
    },
  ],
  attenzione: [
    'La pagina non invia il file. **Segna inviata** registra un invio che hai fatto tu.',
    'Con avvisi bloccanti il pulsante **Genera** resta spento.',
    "La voce **Modificata dopo l'invio** segnala che il file inviato va ricontrollato.",
    'Senza sedi attive la pagina non calcola nulla. Le sedi le aggiunge un amministratore in **Sedi RENTRI**, con il modulo RENTRI.',
    'Alla tua prima regola per un consorzio, le regole di sistema vengono copiate fra le tue.',
  ],
  tour: [
    {
      ancora: 'comunicazioni.filtri',
      titolo: 'Sede e anno',
      testo: 'Scegli qui la sede e l’anno da comunicare.',
      lato: 'bottom',
    },
    {
      ancora: 'comunicazioni.genera',
      titolo: 'Genera',
      testo: 'Crea il file, se non ci sono avvisi bloccanti.',
      ruoli: OPERATORI,
      lato: 'left',
    },
    {
      ancora: 'comunicazioni.configurazione',
      titolo: 'Configurazione',
      testo: 'Imposta i dati della sede per ogni consorzio.',
      lato: 'top',
    },
    {
      ancora: 'comunicazioni.regole',
      titolo: 'Regole dei consorzi',
      testo: 'Qui leggi le regole di marcatura e scarichi gli estratti.',
      lato: 'top',
    },
    {
      ancora: 'comunicazioni.storico',
      titolo: 'Storico',
      testo: 'Da qui scarichi i file già generati.',
      lato: 'top',
    },
    {
      ancora: 'comunicazioni.consorzi',
      titolo: 'CONOU e COBAT',
      testo: 'Apre la pagina dei file per oli usati e batterie.',
      lato: 'bottom',
    },
  ],
  collegate: ['/comunicazioni/consorzi', '/comunicazioni/orr', '/registro'],
  versione: 1,
}
