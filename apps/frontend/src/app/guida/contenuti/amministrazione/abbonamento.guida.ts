import { GuidaPagina } from '../../modello'

export const GUIDA_ABBONAMENTO: GuidaPagina = {
  rotta: '/abbonamento',
  titolo: 'Abbonamento',
  vociDiMenu: ['Abbonamento'],
  ruoli: ['SUPER_ADMIN'],
  aCosaServe: 'Mostra il piano dell’azienda attiva e permette di passare a un altro piano.',
  cosaVedi: [
    {
      nome: 'Piano attivo',
      testo: 'Nome del piano, stato, limite di FIR al mese, utenti totali ed eventuale scadenza.',
    },
    { nome: 'Scegli il piano', testo: 'I piani **Professional** ed **Enterprise** a confronto.' },
    {
      nome: 'Avvisi',
      testo: 'Compaiono se l’account è sospeso, scaduto o se i pagamenti non sono attivi.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per passare a un altro piano',
      passi: [
        'Controlla il piano in **Piano attivo**.',
        'Usa **Gestisci abbonamento**, se paghi già un piano.',
        'Premi il pulsante del piano che vuoi, se non paghi ancora.',
        'Usa la pagina di pagamento che si apre.',
      ],
    },
    {
      titolo: 'Per gestire un abbonamento già pagato',
      passi: [
        'Premi **Gestisci abbonamento**, se il pulsante è presente.',
        'Usa la pagina di Stripe che si apre.',
      ],
    },
  ],
  attenzione: [
    'Se paghi già un piano non puoi comprarne un altro: per cambiarlo usa **Gestisci abbonamento**.',
    'Il cambio di piano azzera i moduli personalizzati.',
    'Gli amministratori non contano nel limite di utenti.',
    'Per un’azienda di un gruppo il piano è quello dell’azienda madre e si gestisce solo da lì.',
    'Se compare **Modalità di configurazione**, i pagamenti non sono attivi e i pulsanti di acquisto sono spenti.',
    'Con l’account sospeso i pulsanti per cambiare piano sono spenti.',
  ],
  tour: [
    { titolo: 'Abbonamento', testo: 'Qui controlli il piano dell’azienda attiva.' },
    {
      ancora: 'abbonamento.attuale',
      titolo: 'Piano attivo',
      testo: 'Leggi stato e limiti del piano.',
      lato: 'bottom',
    },
    {
      ancora: 'abbonamento.piani',
      titolo: 'Piani',
      testo: 'Confronta i piani disponibili.',
      lato: 'top',
    },
  ],
  versione: 1,
}
