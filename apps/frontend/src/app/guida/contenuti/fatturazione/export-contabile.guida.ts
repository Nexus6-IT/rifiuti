import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_EXPORT_CONTABILE: GuidaPagina = {
  rotta: '/fatturazione/export-contabile',
  titolo: 'Export contabile',
  vociDiMenu: ['Export contabile'],
  modulo: 'contratti',
  aCosaServe:
    'Qui gli amministratori collegano le voci di WasteFlow ai codici del gestionale contabile.',
  cosaVedi: [
    {
      nome: 'Accesso',
      testo: 'Le mappature le vedono e le modificano solo gli amministratori.',
    },
    {
      nome: 'Mappature',
      testo: 'Ogni riga collega una voce di WasteFlow a un valore del gestionale.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per compilare le mappature',
      ruoli: AMMINISTRATORI,
      passi: [
        'Scegli il gestionale in **Gestionali disponibili**.',
        'Scrivi i codici nella colonna **Valore nel gestionale**.',
        'Controlla il formato indicato sopra la tabella, quando presente.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per completare le voci chieste da un export',
      ruoli: AMMINISTRATORI,
      passi: [
        'Leggi il riquadro **Mappature mancanti**.',
        'Scrivi i valori e premi **Salva**.',
        "Vai a **Documenti di fattura** e ripeti l'export.",
      ],
    },
  ],
  parole: [
    {
      termine: 'Mappatura',
      significato: 'La corrispondenza fra una voce e un codice del gestionale.',
    },
  ],
  attenzione: [
    "Se compare **Tracciato non verificato su un'installazione reale.**, fai controllare il file prima di usarlo.",
    'Se non compare nessuna mappatura, comparirà quando un export la richiederà.',
    'Svuotando un valore già salvato e premendo **Salva**, la mappatura viene cancellata.',
    'Salva al massimo 500 modifiche per volta.',
  ],
  tour: [
    {
      titolo: 'Export contabile',
      testo: 'Prepara i codici che servono ai file per il gestionale.',
      ruoli: AMMINISTRATORI,
    },
    {
      ancora: 'fatt-export.gestionali',
      titolo: 'Gestionali',
      testo: 'Scegli il gestionale da configurare.',
      lato: 'bottom',
      ruoli: AMMINISTRATORI,
    },
    {
      ancora: 'fatt-export.salva',
      titolo: 'Salva',
      testo: 'Dopo aver scelto un gestionale, salva qui le modifiche.',
      lato: 'bottom',
      ruoli: AMMINISTRATORI,
    },
  ],
  collegate: ['/fatturazione/documenti'],
  versione: 1,
}
