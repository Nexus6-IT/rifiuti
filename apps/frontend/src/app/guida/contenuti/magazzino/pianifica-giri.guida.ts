import { GuidaPagina } from '../../modello'

export const GUIDA_PIANIFICA_GIRI: GuidaPagina = {
  rotta: '/ritiri/giri',
  titolo: 'Pianifica giri',
  vociDiMenu: ['Pianifica giri'],
  modulo: 'ritiri',
  aCosaServe: 'Qui WasteFlow propone i giri di un giorno: tu li correggi e li confermi.',
  cosaVedi: [
    { nome: 'Colonne', testo: 'Una per mezzo, con carico, chilometri, autista e tappe in ordine.' },
    { nome: 'Non assegnati', testo: 'I ritiri rimasti fuori dai giri, ognuno con il motivo.' },
    {
      nome: 'Mappa',
      testo: 'I giri con lo stesso colore delle colonne, e i depositi di partenza.',
    },
    {
      nome: 'Bloccato',
      testo: 'La proposta non sposta i ritiri assegnati a mano o con un FIR attivo.',
    },
    {
      nome: 'Ritiri fuori dai giri',
      testo:
        'Il loro trasportatore non ha mezzi registrati qui. Se è la tua azienda, aggiungili in **Mezzi**.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per avere una proposta',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Scegli il **Giorno**.',
        'Premi **Proponi giri**.',
        'Leggi gli avvisi nelle colonne.',
      ],
      risultato: 'È solo un’anteprima: i ritiri non cambiano finché non confermi.',
    },
    {
      titolo: 'Per spostare una tappa',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Trascina la tappa in un’altra colonna, oppure premi **Sposta in…**.',
        'Usa le frecce per cambiare l’ordine.',
        'Aspetta il ricalcolo di carico e chilometri.',
      ],
    },
    {
      titolo: 'Per cambiare o togliere un autista',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Scegli un altro nome in **Autista**.',
        'Premi **Escludi autista** se quel giorno non lavora.',
        'Premi il suo nome fra gli **Autisti esclusi** per riammetterlo.',
      ],
    },
    {
      titolo: 'Per liberare un ritiro assegnato a mano',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Sblocca** sulla tappa.', 'Guarda la nuova proposta.'],
    },
    {
      titolo: 'Per confermare i giri',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Controlla che non ci siano errori in rosso.', 'Premi **Conferma giri**.'],
      risultato:
        'I ritiri nei giri ricevono mezzo, autista e ordine. Quelli rimasti fuori li perdono.',
    },
  ],
  parole: [
    { termine: 'Portata', significato: 'Il peso massimo che il mezzo può caricare.' },
    { termine: 'ADR', significato: 'Le regole per trasportare merci pericolose su strada.' },
  ],
  attenzione: [
    'Le distanze sono in linea d’aria: servono a confrontare i giri, non a stimare i tempi.',
    'Un ritiro rimasto fuori dai giri perde mezzo, autista e ordine che aveva. I ritiri bloccati no.',
    'Un ritiro assegnato a mano tiene i dati già salvati. La conferma aggiunge solo ordine e autista mancanti.',
    'Un ritiro con FIR non cambia mai. Se gli manca l’ordine o l’autista, un avviso lo dice.',
    'Se un ritiro cambia mentre lavori, la conferma si ferma e i giri vengono riproposti.',
    'Se nessun ritiro è in un giro, la conferma chiede prima: i ritiri liberi restano senza mezzo.',
    'Se esci senza confermare, perdi correzioni, sblocchi e autisti esclusi: la pagina te lo chiede prima.',
  ],
  tour: [
    {
      ancora: 'giri.scelta',
      titolo: 'Giorno e proposta',
      testo: 'Scegli il giorno, chiedi la proposta e poi conferma.',
      lato: 'bottom',
    },
    {
      titolo: 'Dopo la proposta',
      testo: 'Compaiono una colonna per ogni mezzo e la mappa con i giri.',
    },
    {
      ancora: 'giri.colonne',
      titolo: 'I giri',
      testo: 'Una colonna per mezzo. Sposta le tappe come preferisci.',
      lato: 'top',
    },
    {
      ancora: 'giri.mappa',
      titolo: 'La mappa',
      testo: 'Premi un punto per vedere il ritiro.',
      lato: 'left',
    },
  ],
  collegate: ['/ritiri', '/ritiri/mezzi', '/ritiri/coordinate', '/ritiri/impostazioni-giri'],
  versione: 1,
}
