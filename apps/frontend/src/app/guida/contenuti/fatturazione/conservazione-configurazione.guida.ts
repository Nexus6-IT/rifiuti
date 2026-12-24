import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_CONSERVAZIONE_CONFIGURAZIONE: GuidaPagina = {
  rotta: '/conservazione/configurazione',
  titolo: 'Conservazione: configurazione',
  vociDiMenu: ['Configurazione conservazione'],
  modulo: 'conservazione',
  ruoli: AMMINISTRATORI,
  aCosaServe:
    'Qui prepari il collegamento con il conservatore con cui la tua azienda ha un contratto.',
  cosaVedi: [
    { nome: 'Collegamento', testo: 'Conservatore, ambiente, archivio e credenziali.' },
    {
      nome: 'Documenti da versare',
      testo: 'Registro, FIR (xFIR) e fatture, ciascuno con la sua classe documentale.',
    },
    {
      nome: 'Verifica e versamento',
      testo: 'Esito della verifica e interruttore **Versamento attivo**.',
    },
    {
      nome: 'Checklist di onboarding',
      testo: 'I passi da spuntare prima di accendere il versamento.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per salvare il collegamento',
      passi: [
        'Scegli il **Conservatore** e l’**Ambiente**.',
        'Scrivi l’**Archivio presso il conservatore**, l’utente e la password.',
        'Segna i **Tipi di documento da versare** e scrivi le classi documentali.',
        'Scrivi il responsabile, il suo ruolo e **Versa i documenti prodotti dal**.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per accendere il versamento',
      passi: [
        'Premi **Verifica connessione**.',
        'Segna tutti i passi della **Checklist di onboarding**.',
        'Accendi **Versamento attivo**.',
      ],
    },
  ],
  parole: [
    {
      termine: 'Conservatore',
      significato: 'Il fornitore che conserva i documenti, con cui l’azienda ha il contratto.',
    },
    { termine: 'Versamento', significato: "L'invio di un pacchetto di documenti al conservatore." },
  ],
  attenzione: [
    'Oggi nessun conservatore reale è collegato: i documenti non vengono conservati a norma da qui.',
    'WasteFlow prepara e invia i pacchetti: la conservazione la fa il conservatore.',
    'I FIR cartacei, senza xFIR, restano fuori: la scansione non sostituisce l’originale cartaceo.',
    'Anche con **Versamento attivo** acceso, i versamenti possono essere spenti sul servizio.',
    'La voce **Prova (fake, solo collaudo)** serve solo per i collaudi.',
    'Cambiando conservatore, ambiente, archivio o credenziali, l’interruttore si spegne.',
    'Salva le modifiche prima di spuntare la checklist o di verificare, altrimenti vanno perse.',
  ],
  tour: [
    {
      ancora: 'cons-conf.collegamento',
      titolo: 'Collegamento',
      testo: 'Compila conservatore, archivio, credenziali e documenti, poi salva.',
      lato: 'top',
    },
    {
      ancora: 'cons-conf.versamento',
      titolo: 'Verifica e versamento',
      testo: 'Compare dopo il primo salvataggio.',
      lato: 'top',
    },
    {
      ancora: 'cons-conf.checklist',
      titolo: 'Checklist',
      testo: 'Segna i passi completati: servono per accendere il versamento.',
      lato: 'top',
    },
  ],
  collegate: ['/conservazione/pacchetti'],
  versione: 1,
}
