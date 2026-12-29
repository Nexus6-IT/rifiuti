import { GuidaPagina } from '../../modello'

export const GUIDA_PESE: GuidaPagina = {
  rotta: '/pese',
  titolo: 'Pese',
  vociDiMenu: ['Pese'],
  modulo: 'pese',
  aCosaServe:
    'Qui registri i mezzi che passano dalla pesa e gestisci automezzi, strumenti di pesa e agenti.',
  cosaVedi: [
    {
      nome: 'Accessi',
      testo:
        '**Mezzi in impianto** mostra gli accessi aperti. Sotto trovi lo storico con i filtri.',
    },
    {
      nome: 'Automezzi',
      testo: 'Targhe, trasportatore, portata, abilitazione ADR e tara di ogni mezzo.',
    },
    {
      nome: 'Strumenti di pesa',
      testo: 'Le bilance, con matricola, portata, divisione e ultima verificazione.',
    },
    {
      nome: 'Agenti',
      testo: 'I programmi che leggono la bilancia sul PC della pesa, con il loro stato.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per registrare un mezzo in arrivo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo accesso**.',
        'Scegli il **Verso** e il **Modo di pesatura**.',
        'Scegli l’**Automezzo** o scrivi la **Targa**.',
        'Scegli il mezzo dall’elenco con **Tara registrata dell’automezzo**: la targa non basta.',
        'Scegli **Da strumento** e una lettura, oppure **Manuale**.',
        'Per la pesata manuale, scrivi peso, strumento, motivo e conferma il peso stabile.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per fare la seconda pesata',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri l’accesso da **Mezzi in impianto**.',
        'Premi **Seconda pesata**, presente negli accessi a doppia pesata ancora aperti.',
        'Scegli **Da strumento** e una lettura, oppure **Manuale** e compila i campi obbligatori.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per collegare un FIR o un’annotazione del registro',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri dallo storico un accesso **Chiuso**.',
        'Premi **Collega un documento**.',
        'Scegli **FIR** o **Annotazione del registro**.',
        'Scrivi il **Numero del FIR**, se il formulario non è in elenco.',
        'Scegli il documento.',
        'Premi **Collega**.',
      ],
    },
    {
      titolo: 'Per correggere un peso già registrato',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Apri l’accesso dallo storico.',
        'Premi **Rettifica** sulla pesata.',
        'Scrivi il **Nuovo peso (kg)** e il **Motivo**.',
        'Premi **Rettifica**.',
      ],
      risultato:
        'La pagina conserva il peso originale. La rettifica non cambia il FIR collegato né la tara dell’automezzo.',
    },
    {
      titolo: 'Per annullare un accesso sbagliato',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Controlla i collegamenti: un amministratore preme prima **Revoca** su ognuno.',
        'Premi **Annulla l’accesso** e scrivi il motivo.',
      ],
      risultato:
        'Un accesso annullato non si riapre. Un accesso chiuso lo annulla solo un amministratore.',
    },
    {
      titolo: 'Per aggiungere un automezzo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri la scheda **Automezzi**.',
        'Premi **Nuovo automezzo**.',
        'Scrivi la **Targa** e gli altri dati.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per impostare la tara di un automezzo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri la scheda **Automezzi** e premi **Tara** sulla riga.',
        'Scegli **Da una pesata**, poi l’accesso e la pesata a vuoto.',
        'Premi **Imposta tara**.',
      ],
      risultato:
        'Serve una pesata a vuoto dello stesso mezzo. Non valgono pesate simulate, singole o di accessi annullati.',
    },
    {
      titolo: 'Per scrivere una tara dichiarata',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Apri la scheda **Automezzi** e premi **Tara** sulla riga.',
        'Scegli **Dichiarata** e scrivi la **Tara dichiarata (kg)**.',
        'Premi **Imposta tara**.',
      ],
    },
    {
      titolo: 'Per aggiungere uno strumento di pesa',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Apri la scheda **Strumenti di pesa** e premi **Nuovo strumento**.',
        'Scrivi la **Descrizione** e gli altri dati.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per abbinare il PC della pesa',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Apri la scheda **Agenti** e premi **Nuovo agente**.',
        'Scrivi il **Nome del PC della pesa** e premi **Crea agente**.',
        'Copia subito il comando: il codice si vede una volta sola.',
        'Usa il comando sul PC della pesa entro 15 minuti.',
        'Premi **Nuovo codice** se il codice è scaduto.',
        'Scegli la bilancia in **Assegna uno strumento…**, nella riga dell’agente.',
      ],
    },
  ],
  parole: [
    { termine: 'Portata', significato: 'Il peso massimo che un mezzo può caricare.' },
    { termine: 'Tara', significato: 'Il peso del mezzo vuoto.' },
    { termine: 'Netto', significato: 'Il lordo meno la tara.' },
  ],
  attenzione: [
    'Una pesata inserita a mano non ha garanzia metrologica.',
    'Una lettura **Da strumento** vale 24 ore e si usa una volta sola.',
    'Una pesata **Simulata** non è un peso reale e non si usa nei documenti.',
  ],
  tour: [
    {
      ancora: 'pese.schede',
      titolo: 'Le sezioni',
      testo: 'Passa fra accessi, automezzi, strumenti di pesa e agenti.',
      lato: 'bottom',
    },
    {
      ancora: 'pese.nuovo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Nuovo accesso',
      testo: 'Registra il mezzo che arriva alla pesa.',
      lato: 'bottom',
    },
    {
      ancora: 'pese.aperti',
      titolo: 'Mezzi in impianto',
      testo: 'Gli accessi ancora aperti: aprili per continuare.',
      lato: 'bottom',
    },
    {
      ancora: 'pese.storico',
      titolo: 'Storico',
      testo: 'Cerca gli accessi per stato, periodo e targa.',
      lato: 'top',
    },
  ],
  versione: 2,
}
