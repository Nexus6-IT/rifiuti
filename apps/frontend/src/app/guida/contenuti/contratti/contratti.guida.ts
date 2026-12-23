import { GuidaPagina } from '../../modello'

export const GUIDA_CONTRATTI: GuidaPagina = {
  rotta: '/contratti',
  titolo: 'Contratti',
  vociDiMenu: ['Contratti'],
  modulo: 'contratti',
  aCosaServe:
    'Qui tieni i contratti tra un produttore e chi trasporta, smaltisce o fa un servizio per lui.',
  cosaVedi: [
    { nome: 'Stato', testo: 'Il filtro mostra solo i contratti nello stato scelto.' },
    {
      nome: 'Tabella',
      testo: "Numero, controparte, tipo, stato e, quando c'è, il periodo di ogni contratto.",
    },
    {
      nome: 'Contratti e Contratti clienti',
      testo:
        'Sono due pagine diverse: i listini per fatturare i clienti stanno in **Contratti clienti**.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo contratto**.',
        'Controlla il **Numero contratto** proposto e scegli il **Tipo contratto**.',
        'Scegli **Produttore**, **Controparte**, **Modello di pricing** e **Codici CER**.',
        'Scegli la **Data inizio**.',
        'Premi **Crea contratto**.',
      ],
      risultato: 'Il contratto nasce in stato **Bozza**.',
    },
    {
      titolo: 'Per cambiare lo stato',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri il menu con i tre puntini sulla riga.',
        'Scegli **Cambia stato**.',
        'Scegli il **Nuovo stato**.',
        'Premi **Conferma**.',
      ],
    },
    {
      titolo: 'Per modificare o eliminare un contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi la matita sulla riga, cambia i campi e premi **Salva modifiche**.',
        'Per eliminarlo, apri il menu con i tre puntini e scegli **Elimina**.',
        'Conferma con **Elimina**.',
      ],
    },
    {
      titolo: 'Per leggere solo un gruppo di contratti',
      passi: ['Scegli uno stato nel filtro **Stato**.', 'Controlla la tabella.'],
    },
  ],
  parole: [
    {
      termine: 'Controparte',
      significato:
        "Chi sta dall'altra parte del contratto rispetto al produttore: trasportatore o destinatario.",
    },
    {
      termine: 'Bozza',
      significato: 'Contratto appena creato, non ancora mandato in approvazione.',
    },
  ],
  attenzione: [
    'Da **Risolto** e da **Scaduto** non si torna indietro.',
    'Si modificano i contratti in **Bozza**, **Attivo** o **Sospeso**; negli ultimi due solo alcuni campi.',
    'Chi può scrivere trova **Elimina** solo sui contratti in **Bozza** o **In approvazione**.',
  ],
  tour: [
    {
      titolo: 'I contratti',
      testo: 'Qui trovi i contratti tra produttori e controparti.',
    },
    {
      ancora: 'contratti.stato',
      titolo: 'Filtro',
      testo: "Restringe l'elenco a uno stato.",
      lato: 'bottom',
    },
    {
      ancora: 'contratti.nuovo',
      titolo: 'Nuovo contratto',
      testo: 'Apre la finestra per inserire un contratto.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'contratti.elenco',
      titolo: 'Elenco',
      testo: 'Qui leggi numero, controparte, tipo e stato.',
      lato: 'top',
    },
  ],
  collegate: ['/contratti-clienti', '/clienti'],
  versione: 1,
}
