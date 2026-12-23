import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']
const OPERATIVI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN', 'OPERATOR']

export const GUIDA_ANTEPRIMA: GuidaPagina = {
  rotta: '/fatturazione/elaborazioni/:id',
  titolo: "Anteprima dell'elaborazione",
  vociDiMenu: [],
  comeSiArriva: 'Vai a **Fatture per periodo** e premi **Apri** sulla riga che ti interessa.',
  modulo: 'contratti',
  aCosaServe: "Qui controlli i documenti calcolati per un periodo e l'esito dell'elaborazione.",
  cosaVedi: [
    { nome: 'Riepilogo', testo: 'Numero di documenti, totale, documenti con errori e con avvisi.' },
    {
      nome: 'Documenti',
      testo: 'Cliente, contratto, registro, importi e segnalazioni di ogni documento.',
    },
    {
      nome: 'Contratti senza documento',
      testo: 'I contratti per cui non è stato creato un documento, con il motivo.',
    },
    {
      nome: 'Segnalazioni del periodo',
      testo: 'I problemi sui movimenti del periodo, raggruppati per motivo.',
    },
    {
      nome: 'Numerazione prevista',
      testo: 'I numeri che i documenti avrebbero per ogni registro, finché non sono definitivi.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per controllare un documento',
      passi: [
        'Trova il cliente nella scheda **Documenti**.',
        'Premi **Dettaglio**.',
        'Controlla righe, riepilogo IVA, rate e totali.',
      ],
    },
    {
      titolo: 'Per sistemare i movimenti segnalati',
      passi: [
        'Apri la scheda **Segnalazioni del periodo**.',
        'Premi il collegamento che inizia con **Apri i movimenti**, dove presente.',
      ],
      risultato: 'Si apre **Da collegare** già filtrata per periodo e motivo.',
    },
    {
      titolo: 'Per lasciare fuori un documento',
      ruoli: OPERATIVI,
      passi: [
        'Premi **Escludi** sulla riga del documento.',
        'Premi **Riammetti** se vuoi includerlo di nuovo.',
      ],
    },
    {
      titolo: "Per rifare o eliminare l'anteprima",
      ruoli: OPERATIVI,
      passi: [
        'Premi **Ricalcola** dopo aver corretto i dati.',
        'Premi **Scarta** e conferma, se le bozze non servono più.',
      ],
    },
    {
      titolo: 'Per rendere definitive le fatture',
      ruoli: AMMINISTRATORI,
      passi: [
        'Controlla errori, documenti esclusi e **Numerazione prevista**.',
        'Premi **Rendi definitiva**.',
        'Conferma nella finestra con **Rendi definitiva**.',
      ],
      risultato: 'Le bozze senza errori e non escluse ricevono il numero definitivo.',
    },
  ],
  attenzione: [
    'Finché calcola o emette, la pagina si aggiorna da sola.',
    'Se le definitive non sono attive, un amministratore le accende con **Definitive attive** in **Fatturazione da**.',
    'Le bozze con errori o escluse non si ricalcolano dopo la definitiva: serve una nuova elaborazione.',
    'Se i dati cambiano dopo il calcolo, serve ricalcolare prima della definitiva.',
  ],
  tour: [
    {
      ancora: 'fatt-ante.riepilogo',
      titolo: 'Riepilogo',
      testo: 'Controlla totale, errori e avvisi prima di andare avanti.',
      lato: 'bottom',
    },
    {
      ancora: 'fatt-ante.schede',
      titolo: 'Schede',
      testo: 'Passa fra documenti, segnalazioni del periodo e numerazione prevista.',
      lato: 'top',
    },
    {
      ancora: 'fatt-ante.ricalcola',
      titolo: 'Ricalcola',
      testo: "Rifà l'anteprima con i dati aggiornati.",
      lato: 'bottom',
      ruoli: OPERATIVI,
    },
    {
      ancora: 'fatt-ante.definitiva',
      titolo: 'Rendi definitiva',
      testo: 'Numera le fatture. Se è spento, leggi il motivo sotto il titolo.',
      lato: 'bottom',
      ruoli: AMMINISTRATORI,
    },
  ],
  collegate: ['/fatturazione/elaborazioni', '/fatturazione/documenti'],
  versione: 1,
}
