import { GuidaPagina } from '../../modello'

export const GUIDA_CONTRATTI_CLIENTI: GuidaPagina = {
  rotta: '/contratti-clienti',
  titolo: 'Contratti clienti',
  vociDiMenu: ['Contratti clienti'],
  modulo: 'contratti',
  aCosaServe:
    'Qui gestisci i contratti dei clienti, il loro stato e il listino usato per fatturare.',
  cosaVedi: [
    {
      nome: 'Filtri',
      testo: 'Per stato, cliente, categoria, tipo e scadenza entro 30 giorni.',
    },
    { nome: 'Scaduto', testo: 'Segnale rosso accanto allo stato dei contratti scaduti.' },
    {
      nome: 'Da collegare',
      testo: 'Numero dei movimenti del contratto ancora da collegare; premilo per vederli.',
    },
    { nome: 'Listino', testo: "L'icona apre i prezzi del contratto." },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo contratto**.',
        'Controlla il **Numero** proposto e scegli il **Cliente**.',
        'Scrivi gli altri dati nelle sezioni della finestra.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per cambiare lo stato di un contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri il menu con i tre puntini sulla riga.',
        'Scegli **Attiva**, **Sospendi**, **Sospendi solo movimenti** o **Riattiva**, tra le voci presenti.',
      ],
    },
    {
      titolo: 'Per annullare un contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Apri il menu con i tre puntini e scegli la voce che inizia con **Annulla il contratto**.',
        'Scegli un **Motivo** oppure scrivi la **Descrizione del motivo**.',
        'Premi **Annulla il contratto**.',
      ],
      risultato: "L'annullo è definitivo.",
    },
    {
      titolo: 'Per prorogare più scadenze',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Proroga scadenze**.',
        'Scegli la data in **Contratti con fine entro il** e gli altri filtri.',
        'Premi **Proroga** e controlla il riepilogo.',
        'Premi **Conferma la proroga**.',
      ],
      risultato: "La data di fine si sposta di un anno e l'operazione non si annulla.",
    },
    {
      titolo: 'Per variare i prezzi di più contratti',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Segna i contratti nella prima colonna, se vuoi lavorare solo su quelli.',
        'Premi **Variazioni prezzi**.',
        'Scegli **Modifica automatica dei prezzi** o **Adeguamento ISTAT**.',
        'Premi **Anteprima** e controlla il risultato prima di applicare.',
      ],
    },
    {
      titolo: 'Per vedere il listino di un contratto',
      passi: ['Trova il contratto con la ricerca.', "Premi l'icona **Listino** sulla riga."],
    },
  ],
  parole: [
    {
      termine: 'Sospeso',
      significato: 'Con questo stato la fatturazione non prende niente dal contratto.',
    },
    {
      termine: 'Sospendi solo movimenti',
      significato: 'Si fatturano le voci fisse, ma non i movimenti.',
    },
  ],
  attenzione: [
    'Chi può scrivere trova **Rinnova** ed **Elimina** nel menu solo quando il contratto lo consente.',
  ],
  tour: [
    {
      titolo: 'I contratti dei clienti',
      testo: 'Qui segui stato, scadenze e listini dei contratti.',
    },
    {
      ancora: 'contratti-clienti.cerca',
      titolo: 'Ricerca',
      testo: 'Trova un contratto per numero, descrizione o cliente.',
      lato: 'bottom',
    },
    {
      ancora: 'contratti-clienti.filtri',
      titolo: 'Filtri',
      testo: 'Restringi per stato, cliente, categoria, tipo o scadenza.',
      lato: 'bottom',
    },
    {
      ancora: 'contratti-clienti.azioni',
      titolo: 'Azioni sui contratti',
      testo: 'Qui trovi la proroga delle scadenze e le altre azioni consentite al tuo ruolo.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'contratti-clienti.nuovo',
      titolo: 'Nuovo contratto',
      testo: 'Apre la finestra del contratto.',
      lato: 'left',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
    {
      ancora: 'contratti-clienti.elenco',
      titolo: 'Elenco',
      testo: "Ogni riga ha lo stato e l'icona del listino.",
      lato: 'top',
    },
  ],
  collegate: ['/clienti', '/legami/da-collegare'],
  versione: 1,
}
