import { GuidaPagina } from '../../modello'

export const GUIDA_GUSCIO: GuidaPagina = {
  rotta: '@guscio',
  titolo: "Come è fatta l'applicazione",
  vociDiMenu: [],
  comeSiArriva: 'Questo giro parte da solo al primo accesso.',
  aCosaServe:
    'Il menu, il pulsante **Aiuto**, le notifiche e il tema restano uguali in tutte le schermate.',
  cosaVedi: [
    {
      nome: 'Menu',
      testo: 'A sinistra ci sono le schermate. Vedi solo quelle dei moduli attivi e del tuo ruolo.',
    },
    {
      nome: 'Aiuto',
      testo:
        'Il pulsante **?** apre la spiegazione della schermata aperta. Lo apre anche il tasto F1.',
    },
    { nome: 'Notifiche', testo: 'La campanella mostra gli avvisi.' },
    { nome: 'Tema', testo: 'Cambia i colori: chiaro, scuro o come il computer.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per chiedere aiuto su una schermata',
      passi: [
        'Apri la schermata che ti interessa.',
        'Premi **?** oppure il tasto F1.',
        'Leggi la spiegazione nel pannello a destra.',
        "Premi **Mostrami dove**, se c'è, per vedere i punti sullo schermo.",
      ],
    },
    {
      titolo: 'Per cercare una procedura',
      passi: [
        'Apri il pannello con **?**.',
        'Scrivi in **Cerca nella guida** che cosa vuoi fare.',
        'Scegli il risultato che ti interessa.',
      ],
    },
  ],
  tour: [
    {
      titolo: 'Benvenuto in WasteFlow',
      testo: 'Ti mostro in pochi passi dove si trovano le cose principali.',
    },
    { ancora: 'guscio.menu', titolo: 'Menu', testo: 'Da qui apri le schermate.', lato: 'right' },
    {
      ancora: 'guscio.aiuto',
      titolo: 'Aiuto',
      testo: 'Premi qui, o F1, per la spiegazione della schermata aperta.',
      lato: 'top',
    },
    {
      ancora: 'guscio.notifiche',
      titolo: 'Notifiche',
      testo: 'Qui trovi gli avvisi.',
      lato: 'top',
    },
    {
      ancora: 'guscio.tema',
      titolo: 'Tema',
      testo: 'Scegli colori chiari, scuri o come il computer.',
      lato: 'top',
    },
  ],
  versione: 1,
}
