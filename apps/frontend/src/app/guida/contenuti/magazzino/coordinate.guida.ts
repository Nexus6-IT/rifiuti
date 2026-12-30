import { GuidaPagina } from '../../modello'

export const GUIDA_COORDINATE: GuidaPagina = {
  rotta: '/ritiri/coordinate',
  titolo: 'Coordinate unità locali',
  vociDiMenu: ['Coordinate unità locali'],
  modulo: 'ritiri',
  aCosaServe:
    'Qui controlli dove sono sulla mappa le unità locali: senza un punto un ritiro non entra nei giri.',
  cosaVedi: [
    {
      nome: 'Mostra',
      testo:
        '**Da sistemare** elenca i punti da controllare. **Tutte** elenca le sedi attive dei produttori e i depositi dei trasportatori.',
    },
    {
      nome: 'Punto',
      testo:
        '**Geocodificata** viene dall’indirizzo, **Manuale** da te. **Centro del comune** è approssimato, **Mancante** è vuoto.',
    },
    {
      nome: 'Indirizzo cambiato: conferma il punto',
      testo: 'L’indirizzo è cambiato dopo che hai messo il punto a mano.',
    },
  ],
  comeSiFa: [
    {
      titolo: 'Per correggere un punto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Mappa** sulla riga.',
        'Trascina il punto, oppure scrivi **Latitudine** e **Longitudine** con la virgola.',
        'Premi **Salva punto**.',
      ],
    },
    {
      titolo: 'Per rifare il punto dall’indirizzo',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: ['Premi **Mappa** sulla riga.', 'Premi **Ricalcola dall’indirizzo**.'],
      risultato:
        'Il punto nuovo arriva entro qualche minuto. Se l’indirizzo non si può geocodificare, è il centro del comune.',
    },
  ],
  attenzione: [
    'Il punto deve stare in Italia: latitudine fra 35,4 e 47,1, longitudine fra 6,6 e 18,6.',
    '**Ricalcola dall’indirizzo** cancella il punto messo a mano, anche se poi resta solo il centro del comune.',
    'L’indirizzo di una persona fisica non viene mai inviato a servizi esterni: ricalcolandolo, il punto è sempre il centro del comune.',
  ],
  tour: [
    {
      titolo: 'I punti sulla mappa',
      testo: 'Ogni unità locale ha un punto: da qui WasteFlow calcola le distanze dei giri.',
    },
    {
      ancora: 'coordinate.filtro',
      titolo: 'Cosa mostrare',
      testo: 'Parti dai punti da sistemare.',
      lato: 'bottom',
    },
  ],
  collegate: ['/ritiri/giri', '/ritiri/impostazioni-giri'],
  versione: 1,
}
