import { GuidaPagina } from '../../modello'

export const GUIDA_AUTISTI: GuidaPagina = {
  rotta: '/autisti',
  titolo: 'Autisti',
  vociDiMenu: ['Autisti'],
  modulo: ['ritiri', 'campo'],
  aCosaServe: 'Qui tieni l’elenco degli autisti che guidano i mezzi dei ritiri programmati.',
  cosaVedi: [
    { nome: 'Autista', testo: 'Nome, trasportatore, codice fiscale, patente e telefono.' },
    { nome: 'scaduta', testo: 'Compare accanto a una patente con scadenza passata.' },
    { nome: 'Accesso all’app', testo: 'L’utente dell’app campo collegato all’autista.' },
    {
      nome: 'Firma RENTRI',
      testo: 'Colonna visibile solo agli amministratori con il modulo RENTRI.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per aggiungere o cambiare un autista',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo autista**, oppure **Modifica** sulla riga.',
        'Scrivi **Nome** e **Cognome**, obbligatori, e gli altri dati.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per collegare l’autista all’app campo',
      ruoli: ['SUPER_ADMIN', 'ADMIN'],
      passi: [
        'Controlla che esista un utente con ruolo **Autista**, creato in **Utenti**.',
        'Premi **Modifica** sulla riga dell’autista.',
        'Scegli l’**Utente dell’app campo**.',
        'Premi **Salva**.',
      ],
      risultato: 'Con l’app campo quell’utente vede solo il suo giro.',
    },
    {
      titolo: 'Per togliere un autista dagli attivi',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Modifica**.', 'Togli la spunta da **Autista attivo**.', 'Premi **Salva**.'],
    },
  ],
  attenzione: ['La spunta **Autista attivo** vale solo quando modifichi un autista.'],
  tour: [
    {
      titolo: 'Gli autisti',
      testo: 'Gli autisti attivi si possono assegnare ai ritiri programmati.',
    },
    {
      ancora: 'autisti.nuovo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      titolo: 'Nuovo autista',
      testo: 'Aggiungi nome, patente, scadenze e telefono.',
      lato: 'bottom',
    },
    {
      ancora: 'autisti.elenco',
      titolo: 'Elenco',
      testo: 'Qui controlli patenti e accesso all’app.',
      lato: 'top',
    },
  ],
  collegate: ['/ritiri'],
  versione: 1,
}
