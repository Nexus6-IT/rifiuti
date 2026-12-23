import { GuidaPagina, RuoloGuida } from '../../modello'

const OPERATIVI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_ELABORAZIONI: GuidaPagina = {
  rotta: '/fatturazione/elaborazioni',
  titolo: 'Elaborazioni',
  vociDiMenu: ['Fatture per periodo'],
  modulo: 'contratti',
  aCosaServe:
    'Qui vedi le fatture preparate per periodo e il punto a cui è arrivata ogni elaborazione.',
  cosaVedi: [
    {
      nome: 'Elenco',
      testo: 'Data, periodo, stato, numero di documenti, totale ed errori di ogni elaborazione.',
    },
    {
      nome: 'Stato',
      testo:
        'Per esempio **In calcolo**, **Anteprima pronta**, **Definitiva**, **Fallita** o **Scartata**.',
    },
    { nome: 'Documenti', testo: "Il pulsante porta all'elenco dei documenti di fattura." },
    { nome: 'Apri', testo: "Mostra il dettaglio dell'elaborazione." },
  ],
  comeSiFa: [
    {
      titolo: "Per avviare un'anteprima",
      ruoli: OPERATIVI,
      passi: [
        'Premi **Nuova elaborazione**.',
        'Scrivi **Periodo dal (obbligatorio)** e **Periodo al (obbligatorio)**, nello stesso anno.',
        'Controlla **Data del documento (obbligatorio)**: non può essere nel futuro.',
        'Scegli il **Raggruppamento**: per contratto o per elenco di addebiti.',
        'Scegli, se serve, un **Cliente** o un **Contratto** nei filtri.',
        'Premi **Avvia anteprima**.',
      ],
      risultato: "Si apre il dettaglio dell'anteprima, che si aggiorna da sola durante il calcolo.",
    },
    {
      titolo: "Per controllare un'elaborazione già avviata",
      passi: ['Trova la riga con il periodo che cerchi.', 'Premi **Apri**.'],
    },
  ],
  parole: [
    {
      termine: 'Anteprima',
      significato: 'I documenti calcolati ma non ancora numerati in modo definitivo.',
    },
    { termine: 'Definitiva', significato: 'Il passaggio che assegna il numero alle fatture.' },
  ],
  attenzione: [
    'La casella **Includi gli arretrati dei canoni fissi (fino a 12 mesi)** aggiunge i canoni fissi di periodi precedenti.',
  ],
  tour: [
    {
      titolo: 'Fatture per periodo',
      testo: 'Qui prepari le fatture di un periodo e le controlli prima di numerarle.',
    },
    {
      ancora: 'fatt-elab.nuova',
      titolo: 'Nuova elaborazione',
      testo: "Scegli il periodo e avvia un'anteprima.",
      lato: 'bottom',
      ruoli: OPERATIVI,
    },
    {
      ancora: 'fatt-elab.elenco',
      titolo: 'Elenco',
      testo: 'Controlla stato, totale ed errori. Con **Apri** vedi il dettaglio.',
      lato: 'top',
    },
    {
      ancora: 'fatt-elab.documenti',
      titolo: 'Documenti',
      testo: 'Da qui passi ai documenti di fattura.',
      lato: 'bottom',
    },
  ],
  collegate: ['/fatturazione/documenti', '/fatturazione/scostamenti'],
  versione: 1,
}
