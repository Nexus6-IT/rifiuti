import { GuidaPagina } from '../../modello'

export const GUIDA_ANOMALIE: GuidaPagina = {
  rotta: '/anomalie',
  titolo: 'Anomalie',
  vociDiMenu: ['Anomalie'],
  modulo: 'anomalie',
  aCosaServe: "Qui l'app elenca le incongruenze che trova nei formulari e nel registro.",
  cosaVedi: [
    { nome: 'Gravità alta, media e bassa', testo: 'Il numero di anomalie per ogni livello.' },
    { nome: 'Filtri', testo: 'Scegli una **Gravità** o un **Tipo** per restringere la tabella.' },
    {
      nome: 'Tabella',
      testo: 'Gravità, tipo, messaggio e, quando ci sono, numero del formulario e codice CER.',
    },
    {
      nome: 'Tipi controllati',
      testo:
        'CER non in catalogo, quantità non positiva o eccessiva, descrizione mancante, **Giacenza impossibile** (scarico oltre il carico).',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare le anomalie',
      passi: [
        'Leggi i tre conteggi in alto.',
        'Scegli **Alta** nel filtro **Gravità**.',
        'Leggi il messaggio di ogni riga.',
      ],
    },
    {
      titolo: 'Per ricontrollare dopo una correzione',
      passi: [
        'Per correggere, apri il registro o il formulario e cambia il dato, se l’app lo permette.',
        'Premi **Aggiorna** in questa pagina.',
        "Controlla che l'anomalia non compaia più.",
      ],
    },
  ],
  attenzione: [
    'La tabella non ha un collegamento al formulario: cercalo per numero.',
    'La quantità è considerata eccessiva oltre 1.000.000, senza distinguere le unità di misura.',
  ],
  tour: [
    {
      ancora: 'anomalie.riepilogo',
      titolo: 'Riepilogo',
      testo: 'Quante anomalie ci sono per livello di gravità.',
      lato: 'bottom',
    },
    {
      ancora: 'anomalie.filtri',
      titolo: 'Filtri',
      testo: 'Restringi per gravità o per tipo.',
      lato: 'bottom',
    },
    {
      ancora: 'anomalie.tabella',
      titolo: 'Elenco',
      testo: 'Ogni riga spiega cosa non torna.',
      lato: 'top',
    },
    {
      ancora: 'anomalie.aggiorna',
      titolo: 'Aggiorna',
      testo: 'Rifà il controllo.',
      lato: 'bottom',
    },
  ],
  collegate: ['/registro', '/fir', '/cer'],
  versione: 1,
}
