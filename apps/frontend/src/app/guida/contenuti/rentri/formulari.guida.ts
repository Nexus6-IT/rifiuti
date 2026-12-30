import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_FORMULARI: GuidaPagina = {
  rotta: '/rentri/formulari',
  titolo: 'Formulari da agganciare',
  vociDiMenu: [],
  comeSiArriva:
    'Si apre da **Certificato RENTRI**, con **Formulari da agganciare**. Quella pagina è riservata agli amministratori.',
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  aCosaServe:
    'Qui cerchi i formulari RENTRI in cui l’azienda compare, anche se creati da altri, e li porti in WasteFlow.',
  cosaVedi: [
    {
      nome: 'Cerca formulari',
      testo: 'La ricerca usa il codice fiscale dell’azienda: non devi scrivere nulla.',
    },
    {
      nome: 'Tabella dei risultati',
      testo: 'Numero FIR, soggetto, rifiuto e stato: **Da agganciare** o **Già nel gestionale**.',
    },
    { nome: 'Aggancia', testo: 'Apre la scelta tra formulario nuovo e formulario già presente.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un formulario nuovo dai dati RENTRI',
      passi: [
        'Premi **Cerca formulari**.',
        'Premi **Aggancia** sulla riga.',
        'Controlla prima che la controparte sia in anagrafica, una sola volta.',
        'Scegli **Crea un nuovo formulario nel gestionale**.',
        'Premi **Aggancia** nella finestra.',
      ],
      risultato: 'I dati sono una copia del momento e non si aggiornano dopo.',
    },
    {
      titolo: 'Per collegare un formulario che hai già',
      passi: [
        'Premi **Aggancia** sulla riga.',
        'Scegli **Collega a un formulario già presente**.',
        'Scrivi numero, produttore, destinatario o CER in **Cerca fra tutti i formulari**, se l’elenco è lungo.',
        'Scegli il formulario in **FIR locale a cui collegare**.',
        'Premi **Aggancia** nella finestra.',
      ],
    },
  ],
  attenzione: [
    'Servono il codice fiscale dell’azienda e una sede RENTRI configurati.',
    '**Aggancia** acquisisce il formulario presso RENTRI. WasteFlow non può annullare l’acquisizione.',
    'Se la controparte manca in anagrafica o è doppia, il formulario nuovo non viene creato.',
    'Non puoi collegare un FIR importato e bloccato, né un FIR su carta della continuità.',
    'Se il FIR aveva un altro numero vidimato, quel numero resta consumato.',
    'L’elenco dei formulari da collegare può mostrare solo i più recenti: controlla prima la lista dei FIR.',
    'La ricerca e l’aggancio sono rifiutati mentre la continuità RENTRI è attiva.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Formulari da agganciare',
      testo: 'La ricerca parte da sola quando apri la pagina.',
    },
    {
      ancora: 'rentri-formulari.cerca',
      titolo: 'Cerca di nuovo',
      testo: 'Premi qui per ripetere la ricerca.',
      lato: 'left',
    },
    {
      ancora: 'rentri-formulari.risultati',
      titolo: 'Risultati',
      testo: 'Controlla lo stato e aggancia i formulari mancanti.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/sedi', '/rentri/modalita-legame'],
  versione: 1,
}
