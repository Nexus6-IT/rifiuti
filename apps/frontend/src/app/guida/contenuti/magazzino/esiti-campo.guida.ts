import { GuidaPagina } from '../../modello'

export const GUIDA_ESITI_CAMPO: GuidaPagina = {
  rotta: '/esiti-campo',
  titolo: 'Esiti dal campo',
  vociDiMenu: ['Esiti dal campo'],
  modulo: 'campo',
  aCosaServe: 'Qui leggi gli esiti dei ritiri che gli autisti inviano dall’app campo.',
  cosaVedi: [
    {
      nome: 'Da riconciliare',
      testo:
        'Esiti registrati ma non applicati al ritiro, perché in ufficio qualcosa è cambiato. È il filtro iniziale.',
    },
    { nome: 'Applicati', testo: 'Gli esiti già riportati sul ritiro.' },
    {
      nome: 'Righe',
      testo: 'Ora di ricezione, autista, ritiro, esito dichiarato e stato.',
    },
    {
      nome: 'Posizione e foto',
      testo: 'Compaiono se l’esito le contiene: **Apri sulla mappa** e **Foto**.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare i conflitti',
      passi: [
        'Guarda il filtro **Da riconciliare**.',
        'Leggi il motivo scritto nella colonna **Stato**.',
        'Controlla in **Ora in ufficio** com’è adesso il ritiro.',
        'Vai in **Ritiri** per decidere cosa farne.',
      ],
    },
    {
      titolo: 'Per vedere tutti gli esiti',
      passi: ['Premi **Tutti**.', 'Usa **Successiva** se compare.'],
    },
  ],
  attenzione: [
    'La pagina è di sola lettura: non cambia il ritiro e non segna l’esito come risolto.',
    'La mappa è un sito esterno: aprendola, le coordinate escono dall’applicazione.',
  ],
  tour: [
    {
      titolo: 'Esiti dal campo',
      testo: 'Qui arriva ciò che gli autisti dichiarano sui ritiri.',
    },
    {
      ancora: 'esiti-campo.filtri',
      titolo: 'Filtri',
      testo: 'Scegli fra conflitti, esiti applicati o tutti.',
      lato: 'bottom',
    },
    {
      ancora: 'esiti-campo.elenco',
      titolo: 'Elenco',
      testo: 'Ogni riga mostra esito, motivo, posizione e foto, se presenti.',
      lato: 'top',
    },
  ],
  collegate: ['/ritiri', '/ricevute-campo'],
  versione: 1,
}
