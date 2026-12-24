import { GuidaPagina } from '../../modello'

export const GUIDA_UTENTI: GuidaPagina = {
  rotta: '/admin/utenti',
  titolo: 'Utenti',
  vociDiMenu: ['Utenti'],
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe: 'Qui crei gli utenti, cambi il loro ruolo e abiliti o disabiliti l’accesso.',
  cosaVedi: [
    { nome: 'Elenco', testo: 'Nome, email, codice fiscale, ruolo e stato di ogni utente.' },
    { nome: '**Tenant**', testo: 'Il super amministratore filtra qui gli utenti di un’azienda.' },
    { nome: 'Stato', testo: '**Abilitato** oppure **Disabilitato**.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un utente',
      ruoli: ['ADMIN'],
      passi: [
        'Premi **Nuovo utente**.',
        'Scrivi **Nome**, **Cognome**, **Email** e **Codice fiscale**.',
        'Scegli il **Ruolo**.',
        'Scrivi una **Password temporanea** di almeno 10 caratteri.',
        'Premi **Crea utente**.',
      ],
      risultato: 'L’utente è creato nella tua azienda e cambia la password al primo accesso.',
    },
    {
      titolo: 'Per creare un utente in un’azienda',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi **Nuovo utente**.',
        'Scrivi **Nome**, **Cognome**, **Email** e **Codice fiscale**.',
        'Scegli il **Ruolo** e il **Tenant**.',
        'Scrivi la **Quota aziende**, se il ruolo è **Amministratore**.',
        'Scrivi una **Password temporanea** di almeno 10 caratteri.',
        'Premi **Crea utente**.',
      ],
    },
    {
      titolo: 'Per cambiare il ruolo di un utente',
      passi: [
        'Premi **Cambia ruolo** sulla riga dell’utente.',
        'Scegli il **Nuovo ruolo**.',
        'Premi **Conferma**.',
      ],
    },
    {
      titolo: 'Per disabilitare o riabilitare un utente',
      passi: [
        'Premi il pulsante con i tre puntini sulla riga.',
        'Scegli **Disabilita** o **Abilita**.',
        'Conferma nella finestra che si apre.',
      ],
    },
    {
      titolo: 'Per entrare come un altro utente',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi i tre puntini sulla riga e scegli **Impersona**.',
        'Conferma nella finestra che si apre.',
        'Premi **Torna al tuo account** per uscire.',
      ],
    },
    {
      titolo: 'Per impostare quante aziende può creare un amministratore',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi i tre puntini e scegli **Imposta quota aziende**.',
        'Scrivi il numero in **Quota aziende**.',
        'Premi **Salva quota**.',
      ],
    },
  ],
  attenzione: [
    'L’app non invia la password temporanea: comunicala tu alla persona.',
    'Il limite di utenti del piano blocca la creazione. Gli amministratori non contano.',
    'Un codice fiscale già usato in un’altra azienda viene rifiutato.',
    'Il cambio di ruolo chiude le sessioni della persona, che deve rientrare.',
    'Un amministratore non può assegnare **Super amministratore** né modificare un utente che lo ha.',
    'La pagina non ha un comando per eliminare un utente: puoi solo disabilitarlo.',
    'Chi viene disabilitato non accede più e le sue sessioni aperte vengono chiuse.',
    'La disabilitazione revoca anche la sua eventuale credenziale RENTRI personale.',
  ],
  tour: [
    { titolo: 'Utenti', testo: 'Qui gestisci chi può entrare in WasteFlow.' },
    {
      ancora: 'utenti.nuovo',
      titolo: 'Nuovo utente',
      testo: 'Apre la finestra per creare un utente.',
      lato: 'bottom',
    },
    {
      ancora: 'utenti.filtro',
      ruoli: ['SUPER_ADMIN'],
      titolo: 'Filtro per azienda',
      testo: 'Scegli un’azienda per vedere solo i suoi utenti.',
      lato: 'bottom',
    },
    {
      ancora: 'utenti.elenco',
      titolo: 'Elenco',
      testo: 'Controlla ruolo e stato di ogni utente.',
      lato: 'top',
    },
    {
      ancora: 'utenti.azioni',
      titolo: 'Azioni',
      testo: 'Da qui cambi il ruolo o disabiliti l’accesso.',
      lato: 'left',
    },
  ],
  collegate: ['/admin/tenants'],
  versione: 1,
}
