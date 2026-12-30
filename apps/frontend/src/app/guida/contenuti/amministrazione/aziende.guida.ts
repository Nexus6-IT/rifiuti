import { GuidaPagina } from '../../modello'

export const GUIDA_AZIENDE: GuidaPagina = {
  rotta: '/admin/tenants',
  titolo: 'Aziende',
  vociDiMenu: ['Tenant', 'Le mie aziende'],
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe: 'Qui vedi le aziende, ne crei di nuove e ne aggiorni i dati anagrafici.',
  cosaVedi: [
    {
      nome: 'Elenco',
      testo: 'Ragione sociale, partita IVA, città e numero di utenti di ogni azienda.',
    },
    {
      nome: 'Piano e Stato',
      testo: 'Colonne visibili solo al super amministratore.',
    },
    {
      nome: 'Aziende: usate e disponibili',
      testo:
        "L'amministratore vede in alto quante aziende ha usato sul totale, quando il limite è noto.",
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare una nuova azienda',
      ruoli: ['ADMIN'],
      passi: [
        'Premi **Nuova azienda**.',
        'Scrivi **Ragione sociale**, **Partita IVA**, **Indirizzo**, **Città**, **Provincia** e **CAP**.',
        'Premi **Crea azienda**.',
      ],
      risultato: "La nuova azienda compare nell'elenco e parte con il piano di prova.",
    },
    {
      titolo: 'Per creare una nuova azienda con piano e moduli',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi **Nuovo tenant**.',
        'Scrivi **Ragione sociale**, **Partita IVA**, **Indirizzo**, **Città**, **Provincia** e **CAP**.',
        'Scegli **Piano** e **Stato**.',
        'Scrivi, se lo stato è **In prova**, la **Fine della prova (facoltativa)**.',
        'Controlla le caselle in **Feature abilitate**.',
        'Premi **Crea tenant**.',
      ],
    },
    {
      titolo: 'Per correggere i dati di un’azienda',
      passi: [
        'Premi il pulsante con la matita sulla riga dell’azienda.',
        'Cambia i campi da correggere.',
        'Premi **Salva modifiche**.',
      ],
    },
    {
      titolo: 'Per dare una scadenza alla prova',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi il pulsante con la matita sulla riga dell’azienda in prova.',
        'Scrivi la data in **Fine della prova (facoltativa)**, oppure cancellala.',
        'Premi **Salva modifiche**.',
      ],
      risultato:
        'Il giorno indicato è compreso. Dal giorno dopo l’azienda non può creare utenti, né creare o modificare FIR, finché non sceglie un piano. Senza data la prova non scade. Con un abbonamento il campo non c’è.',
    },
    {
      titolo: 'Per sospendere o riattivare un’azienda',
      ruoli: ['SUPER_ADMIN'],
      passi: [
        'Premi il pulsante con i tre puntini sulla riga.',
        'Scegli **Sospendi** o **Riattiva**.',
        'Conferma nella finestra che si apre.',
      ],
      risultato:
        'Un’azienda sospesa non può creare utenti, né creare o modificare FIR. **Riattiva** la rende di nuovo attiva. Con una data di prova e senza abbonamento torna **In prova**. A data passata resta limitata: con **Modifica** cambia la data della prova o lo stato.',
    },
  ],
  attenzione: [
    'Un amministratore può modificare solo le aziende che ha creato.',
    'Raggiunto il limite di aziende, **Nuova azienda** è spento.',
    'Per le aziende di un gruppo conta lo stato dell’azienda madre, non il proprio.',
    'La partita IVA non si può modificare dopo la creazione.',
    'Una partita IVA già registrata non si può usare per un’altra azienda.',
  ],
  tour: [
    {
      titolo: 'Aziende',
      testo: 'Qui gestisci le aziende che puoi vedere.',
    },
    {
      ancora: 'aziende.nuova',
      titolo: 'Nuova azienda',
      testo: 'Apre la finestra per inserire i dati.',
      lato: 'bottom',
    },
    {
      ancora: 'aziende.elenco',
      titolo: 'Elenco',
      testo: 'Controlla qui ragione sociale, partita IVA e utenti.',
      lato: 'top',
    },
    {
      ancora: 'aziende.azioni',
      titolo: 'Azioni',
      testo: 'La matita apre i dati dell’azienda.',
      lato: 'left',
    },
  ],
  collegate: ['/admin/utenti'],
  versione: 1,
}
