import { GuidaPagina } from '../../modello'

export const GUIDA_STATO_SISTEMA: GuidaPagina = {
  rotta: '/admin/stato-sistema',
  titolo: 'Stato del sistema',
  vociDiMenu: ['Stato del sistema'],
  ruoli: ['SUPER_ADMIN'],
  aCosaServe: 'Mostra cosa funziona nella piattaforma, con dati che riguardano tutte le aziende.',
  cosaVedi: [
    {
      nome: 'Sezioni',
      testo:
        '**Infrastruttura**, **Code**, **Job schedulati**, **Freschezza dei dati**, **Credenziali** e **Modalita e flag**.',
    },
    {
      nome: 'Stato di ogni voce',
      testo:
        '**Funziona**, **Degradato**, **Non funziona**, **Disattivato**, **Informazione** o **Non misurabile**.',
    },
    {
      nome: 'Rilanci manuali recenti',
      testo: 'I job avviati a mano: esito, chi e quando.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiornare la situazione',
      passi: [
        'Premi **Aggiorna**.',
        'Controlla la riga con la data: dice se i dati sono misurati adesso o dalla cache.',
      ],
    },
    {
      titolo: 'Per avviare subito un job',
      passi: [
        'Trova la voce con il pulsante **Esegui ora**.',
        'Premi **Esegui ora**: l’avvio parte senza chiedere conferma.',
        'Controlla più tardi l’esito premendo **Aggiorna**.',
      ],
      risultato: 'Il messaggio **Job avviato** indica l’avvio, non la fine del lavoro.',
    },
  ],
  attenzione: [
    'La pagina non si aggiorna da sola.',
    '**Non misurabile** vuol dire che il dato non esiste, non che vada tutto bene.',
  ],
  tour: [
    { titolo: 'Stato del sistema', testo: 'Qui controlli la salute della piattaforma.' },
    {
      ancora: 'stato.rilevato',
      titolo: 'Ora del controllo',
      testo: 'Dice quando sono stati raccolti i dati.',
      lato: 'bottom',
    },
    {
      ancora: 'stato.aggiorna',
      titolo: 'Aggiorna',
      testo: 'Ripete la lettura dello stato.',
      lato: 'bottom',
    },
    {
      ancora: 'stato.sezioni',
      titolo: 'Sezioni',
      testo: 'Ogni voce mostra lo stato e una prova.',
      lato: 'top',
    },
    {
      ancora: 'stato.storico',
      titolo: 'Rilanci manuali',
      testo: 'Elenca i job avviati a mano.',
      lato: 'top',
    },
  ],
  versione: 1,
}
