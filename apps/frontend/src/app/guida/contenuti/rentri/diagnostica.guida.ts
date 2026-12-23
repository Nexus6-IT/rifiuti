import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_DIAGNOSTICA: GuidaPagina = {
  rotta: '/rentri/diagnostica',
  titolo: 'Diagnostica RENTRI',
  vociDiMenu: [],
  comeSiArriva:
    'Non ha voci di menu né collegamenti: si apre scrivendo /rentri/diagnostica nell’indirizzo.',
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
  aCosaServe:
    'Qui controlli lo stato del collegamento con RENTRI usando dati già raccolti, senza interrogare l’ente.',
  cosaVedi: [
    { nome: 'Certificato', testo: 'Quale credenziale firma e quando scade il certificato.' },
    { nome: 'Ultime trasmissioni', testo: 'FIR, esito, numero del tentativo e data.' },
    {
      nome: 'Formulari che richiedono attenzione',
      testo: 'Invii falliti in modo definitivo o agganci in attesa di conferma.',
    },
    {
      nome: 'Limitatore RENTRI',
      testo: 'Dice se gli invii stanno rallentando per le troppe richieste.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per rileggere la situazione',
      passi: ['Premi **Aggiorna**.', 'Controlla i formulari che richiedono attenzione.'],
    },
  ],
  attenzione: [
    'La pagina non si aggiorna da sola.',
    "Il collegamento con RENTRI può essere sull'ambiente di prova dell'ente.",
  ],
  tour: [
    {
      titolo: 'Diagnostica',
      testo: 'Una vista dei problemi del collegamento con RENTRI.',
    },
    {
      ancora: 'rentri-diagnostica.aggiorna',
      titolo: 'Aggiorna',
      testo: 'Rilegge i dati quando lo chiedi tu.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-diagnostica.certificato',
      titolo: 'Certificato',
      testo: 'Controlla la scadenza.',
      lato: 'bottom',
    },
    {
      ancora: 'rentri-diagnostica.attenzione',
      titolo: 'Da controllare',
      testo: 'Qui trovi i formulari con problemi.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/certificato'],
  versione: 1,
}
