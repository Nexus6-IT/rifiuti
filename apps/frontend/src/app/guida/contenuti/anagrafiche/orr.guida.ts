import { GuidaPagina, RuoloGuida } from '../../modello'

const OPERATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_ORR: GuidaPagina = {
  rotta: '/comunicazioni/orr',
  titolo: 'Comunicazione O.R.R. Campania',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Comunicazioni** dal menu, poi premi **Comunicazione O.R.R. Campania**.',
  modulo: 'comunicazioni',
  aCosaServe:
    "Qui prepari i file per l'Osservatorio Regionale Rifiuti della Campania, uno per attività.",
  cosaVedi: [
    {
      nome: 'Sede, Anno, Dal mese, Al mese',
      testo: 'Il periodo è fatto di mesi interi dello stesso anno.',
    },
    { nome: 'Da correggere', testo: 'I problemi generali sui dati della sede e del periodo.' },
    {
      nome: 'Un riquadro per attività',
      testo: 'Mostra righe, movimenti, avvisi e lo stato **Pronto** o **Da correggere**.',
    },
    {
      nome: 'Configurazione della sede per i consorzi',
      testo: 'Qui imposti il tipo di impianto e le altre opzioni della sede.',
    },
    { nome: 'Storico', testo: "I file generati per la sede e l'anno scelti." },
  ],
  comeSiFa: [
    {
      titolo: 'Per generare i file',
      ruoli: OPERATORI,
      passi: [
        'Scegli **Sede**, **Anno**, **Dal mese** e **Al mese**.',
        'Controlla gli avvisi **Bloccante** e quelli in **Da correggere**, poi correggi i dati.',
        'Premi **Genera il file** o il pulsante con il numero dei file.',
        'Premi **Scarica file** nello **Storico**.',
      ],
    },
    {
      titolo: 'Per completare i dati di un movimento',
      ruoli: OPERATORI,
      passi: [
        "Trova l'avviso sul movimento.",
        'Premi il pulsante **Dati O.R.R.** di quel movimento.',
        'Scrivi i dati mancanti.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per impostare la sede',
      ruoli: OPERATORI,
      passi: [
        'Scegli **O.R.R. Campania** nel campo **Consorzio** della configurazione.',
        'Scegli il **Tipo di impianto** e le altre opzioni.',
        'Premi **Salva configurazione**.',
      ],
    },
    {
      titolo: 'Per registrare che hai inviato un file',
      ruoli: OPERATORI,
      passi: [
        'Carica il file sul portale.',
        'Premi **Segna inviata** nello **Storico**.',
        'Conferma con **Ho verificato, segna inviata**.',
      ],
    },
    {
      titolo: 'Per scaricare un file già generato',
      passi: [
        "Scegli la **Sede** e l'**Anno**.",
        'Premi **Scarica file** o **Manifest** nello **Storico**.',
      ],
    },
  ],
  parole: [
    { termine: 'O.R.R.', significato: 'Osservatorio Regionale Rifiuti della Campania.' },
    {
      termine: 'Manifest',
      significato: 'Un testo che accompagna il file, con affidabilità, avvisi e dati ricavati.',
    },
  ],
  attenzione: [
    'Il tracciato è ricostruito senza specifica ufficiale, da confermare con un file reale.',
    'Dal 2017 la Campania usa O.R.So.: verifica che l’Osservatorio accetti ancora questo file.',
    'Se un solo file ha un errore bloccante, non se ne genera nessuno.',
    'La pagina non invia i file: li carichi tu.',
    'La configurazione si apre su **CONOU**: scegli **O.R.R. Campania**.',
  ],
  tour: [
    {
      ancora: 'orr.avviso',
      titolo: 'Da confermare',
      testo: 'Leggi questo avviso prima di usare i file.',
      lato: 'bottom',
    },
    {
      ancora: 'orr.filtri',
      titolo: 'Sede e periodo',
      testo: 'Scegli la sede, l’anno e i mesi.',
      lato: 'bottom',
    },
    {
      ancora: 'orr.genera',
      titolo: 'Genera',
      testo: 'Crea tutti i file, se non ci sono errori bloccanti.',
      ruoli: OPERATORI,
      lato: 'top',
    },
    {
      ancora: 'orr.configurazione',
      titolo: 'Configurazione',
      testo: 'Imposta il tipo di impianto della sede.',
      lato: 'top',
    },
    {
      ancora: 'orr.storico',
      titolo: 'Storico',
      testo: 'Da qui scarichi i file già generati.',
      lato: 'top',
    },
  ],
  collegate: ['/comunicazioni', '/comunicazioni/consorzi', '/registro'],
  versione: 1,
}
