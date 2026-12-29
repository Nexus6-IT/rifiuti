import { GuidaPagina, RuoloGuida } from '../../modello'

const AMMINISTRATORI: RuoloGuida[] = ['SUPER_ADMIN', 'ADMIN']

export const GUIDA_SDI: GuidaPagina = {
  rotta: '/sdi/configurazione',
  titolo: 'Invio SDI',
  vociDiMenu: ['Invio SDI'],
  modulo: 'sdi',
  aCosaServe:
    'Qui si prepara il collegamento con il provider che trasmette le fatture elettroniche allo SDI.',
  cosaVedi: [
    { nome: 'Collegamento', testo: 'Provider, ambiente, credenziali e webhook.' },
    {
      nome: 'Credenziali',
      testo: 'Chiave e segreto salvati non vengono mai mostrati: si possono solo sostituire.',
    },
    {
      nome: 'Verifica e invio',
      testo: 'Dopo il primo salvataggio: esito della verifica e interruttore **Invio attivo**.',
    },
    { nome: 'Onboarding', testo: 'Dopo il primo salvataggio: i passi da spuntare, con la data.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per salvare e verificare il collegamento',
      ruoli: AMMINISTRATORI,
      passi: [
        'Scegli il **Provider** e l’**Ambiente**.',
        'Scrivi le credenziali ricevute dal provider.',
        'Premi **Salva**.',
        'Copia l’**Indirizzo del webhook**, se compare, prima di uscire: non verrà più mostrato. Va nel pannello del provider.',
        'Premi **Verifica connessione**.',
      ],
    },
    {
      titolo: "Per accendere l'invio",
      ruoli: AMMINISTRATORI,
      passi: ['Controlla che la verifica sia riuscita.', 'Accendi **Invio attivo**.'],
    },
  ],
  parole: [
    { termine: 'SDI', significato: 'Il Sistema di Interscambio delle fatture elettroniche.' },
    {
      termine: 'Sandbox',
      significato:
        'Ambiente di prova del provider. Anche in **Sandbox** il documento inviato diventa emesso e non si annulla: per questo l’invio chiede una conferma. Usa solo fatture di prova.',
    },
  ],
  attenzione: [
    'Oggi nessun provider reale è collegato: l’invio allo SDI non è disponibile.',
    'Per trasmettere le fatture usa **Esporta XML (zip)** in **Documenti di fattura**.',
    'Anche con **Invio attivo** acceso, il servizio può avere gli invii sospesi.',
    'La voce **Prova (fake, solo collaudo)** serve solo per i collaudi.',
    'Cambiando provider, ambiente o credenziali, la verifica va rifatta e l’invio si spegne.',
    'Cambiando provider o ambiente cambia anche l’indirizzo del webhook: copia il nuovo nel pannello del provider. Le notifiche delle fatture già inviate si ricevono ancora al vecchio, per 12 mesi al massimo.',
    'Le fatture dei fornitori consegnate al collegamento di prima non si recuperano da sole: caricale a mano in **Fatture ricevute**.',
    '**Rigenera il token del webhook** blocca subito tutti gli indirizzi, anche i vecchi: usalo se un indirizzo è finito in mani sbagliate.',
    'Salva le modifiche prima di usare gli altri comandi, altrimenti vanno perse.',
  ],
  tour: [
    {
      ancora: 'sdi.collegamento',
      titolo: 'Collegamento',
      testo: 'Qui sono i dati del provider e l’ambiente scelto.',
      lato: 'top',
    },
    {
      ancora: 'sdi.verifica',
      titolo: 'Verifica e invio',
      testo: 'Compare dopo il salvataggio e mostra l’esito della verifica.',
      lato: 'top',
    },
    {
      ancora: 'sdi.onboarding',
      titolo: 'Onboarding',
      testo: 'Segna i passi completati con il provider e con il cliente.',
      lato: 'top',
      ruoli: AMMINISTRATORI,
    },
    {
      ancora: 'sdi.onboarding',
      titolo: 'Onboarding',
      testo: 'Qui leggi quali passi risultano completati.',
      lato: 'top',
      ruoli: ['OPERATOR', 'VIEWER'],
    },
  ],
  collegate: ['/fatturazione/documenti'],
  versione: 1,
}
