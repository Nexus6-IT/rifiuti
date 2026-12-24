import { GuidaPagina } from '../../modello'

export const GUIDA_RENTRI_CREDENZIALI_PERSONA: GuidaPagina = {
  rotta: '/rentri/credenziali-persona',
  titolo: 'Credenziali di firma personali',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Certificato RENTRI** dal menu e premi **Credenziali di firma personali**.',
  modulo: 'rentri',
  ruoli: ['SUPER_ADMIN', 'ADMIN'],
  aCosaServe:
    'Qui colleghi a una persona la sua credenziale di firma dei FIR. Senza credenziale propria si firma con quella dell’azienda.',
  cosaVedi: [
    {
      nome: 'Tabella',
      testo: 'Persona, credenziale in parte nascosta, stato e data dell’ultima verifica.',
    },
    { nome: 'Collega credenziale', testo: 'Apre la finestra per collegare una persona.' },
    { nome: 'Azioni', testo: '**Verifica ora**, **Sostituisci** e **Revoca** sulle righe attive.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per collegare una credenziale',
      passi: [
        'Premi **Collega credenziale**.',
        'Scegli la persona in **Persona**.',
        'Scrivi i 9 caratteri in **Codice della credenziale**.',
        'Premi **Collega** e aspetta la verifica presso l’ente.',
      ],
    },
    {
      titolo: 'Per controllare una credenziale',
      passi: ['Premi **Verifica ora** sulla riga.'],
      risultato: 'Se l’ente non la riconosce più attiva, viene revocata.',
    },
    {
      titolo: 'Per sostituire una credenziale',
      passi: [
        'Premi **Sostituisci** sulla riga.',
        'Scrivi il nuovo codice.',
        'Premi **Sostituisci** nella finestra.',
      ],
    },
    {
      titolo: 'Per revocare una credenziale',
      passi: [
        'Premi **Revoca** sulla riga.',
        'Scrivi il **Motivo (facoltativo)**, se serve.',
        'Premi **Revoca** nella finestra.',
      ],
      risultato: 'La persona torna a firmare con la credenziale dell’azienda, se è configurata.',
    },
  ],
  attenzione: [
    'Il codice si legge sull’app RENTRI FIR Digitale della persona, dopo il boarding sul portale.',
    'Il PIN non si scrive qui: resta sull’app della persona.',
    'La revoca scollega la credenziale solo qui: presso l’ente resta valida.',
    'Ogni persona può avere una sola credenziale attiva.',
    'La credenziale deve essere attiva e intestata al codice fiscale della persona.',
  ],
  tour: [
    {
      titolo: 'Firma dei FIR',
      testo: 'Qui decidi chi firma con una credenziale propria.',
    },
    {
      ancora: 'rentri-credenziali.collega',
      titolo: 'Collega',
      testo: 'Premi qui per collegare la credenziale di una persona.',
      lato: 'left',
    },
    {
      ancora: 'rentri-credenziali.tabella',
      titolo: 'Elenco',
      testo: 'Controlla stato e verifica di ogni credenziale.',
      lato: 'top',
    },
  ],
  collegate: ['/rentri/certificato'],
  versione: 1,
}
