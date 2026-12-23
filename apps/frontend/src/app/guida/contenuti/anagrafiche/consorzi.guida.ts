import { GuidaPagina, RuoloGuida } from '../../modello'

const OPERATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_CONSORZI: GuidaPagina = {
  rotta: '/comunicazioni/consorzi',
  titolo: 'Comunicazioni CONOU e COBAT',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Comunicazioni** dal menu, poi premi **CONOU e COBAT**.',
  modulo: 'comunicazioni',
  aCosaServe: 'Qui prepari i file di movimento per i consorzi degli oli usati e delle batterie.',
  cosaVedi: [
    { nome: 'Sede', testo: 'La sede di cui preparare il file.' },
    { nome: 'CONOU e COBAT', testo: 'Scegli il consorzio su cui lavorare.' },
    {
      nome: 'Dal e Al',
      testo: 'Il periodo. All’apertura è il mese scorso.',
    },
    {
      nome: 'Avvisi',
      testo: 'Segnati **Bloccante** o **Informativo**, con i collegamenti per correggere.',
    },
    {
      nome: 'Storico',
      testo: 'I file generati per il periodo, con il file e il manifest da scaricare.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per generare un file',
      ruoli: OPERATORI,
      passi: [
        'Scegli la **Sede**.',
        'Scegli **CONOU** o **COBAT**.',
        'Scegli le date **Dal** e **Al**.',
        'Leggi gli avvisi e correggi quelli segnati **Bloccante**.',
        'Premi **Genera il file**.',
        'Premi **Scarica file** nello **Storico**.',
      ],
    },
    {
      titolo: 'Per registrare che hai inviato il file',
      ruoli: OPERATORI,
      passi: [
        'Carica il file sul portale del consorzio.',
        'Premi **Segna inviata** nello **Storico**.',
        'Leggi il messaggio e conferma solo se è vero.',
      ],
      risultato: 'Lo stato del file diventa **Inviata**.',
    },
    {
      titolo: 'Per scaricare un file già generato',
      passi: [
        'Scegli il consorzio e il periodo.',
        'Premi **Scarica file** o **Scarica manifest** nello **Storico**.',
      ],
    },
  ],
  parole: [
    { termine: 'CONOU', significato: 'Il consorzio degli oli minerali usati.' },
    { termine: 'COBAT', significato: 'Il consorzio delle batterie.' },
    {
      termine: 'Manifest',
      significato: 'Un testo che accompagna il file, con affidabilità, avvisi e dati ricavati.',
    },
  ],
  attenzione: [
    'La pagina non invia il file: lo carichi tu sul portale del consorzio.',
    'La scritta **Da confermare** indica un tracciato ricostruito senza specifica ufficiale. Verifica che il consorzio lo accetti.',
    'Entrano nel file i movimenti marcati per il consorzio. Le regole stanno nella pagina **Comunicazioni O.R.SO.**.',
    'Senza sedi attive non puoi generare. Le sedi le aggiunge un amministratore in **Sedi RENTRI**, con il modulo RENTRI.',
  ],
  tour: [
    {
      ancora: 'consorzi.scelta',
      titolo: 'Sede e consorzio',
      testo: 'Scegli la sede e poi CONOU o COBAT.',
      lato: 'bottom',
    },
    {
      ancora: 'consorzi.periodo',
      titolo: 'Periodo',
      testo: 'Imposta le date. **Mese scorso** le riempie per te.',
      lato: 'bottom',
    },
    {
      ancora: 'consorzi.riepilogo',
      titolo: 'Anteprima',
      testo: 'Controlla quante righe e quanti movimenti entrano nel file.',
      lato: 'top',
    },
    {
      ancora: 'consorzi.storico',
      titolo: 'Storico',
      testo: 'Qui trovi i file già generati per il periodo.',
      lato: 'top',
    },
  ],
  collegate: ['/comunicazioni', '/comunicazioni/orr'],
  versione: 1,
}
