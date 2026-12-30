import { GuidaPagina } from '../../modello'

export const GUIDA_FATTURA_RICEVUTA: GuidaPagina = {
  rotta: '/sdi/fatture-ricevute/:id',
  titolo: 'Fattura ricevuta',
  vociDiMenu: [],
  comeSiArriva: 'Apri **Fatture ricevute** e premi la riga di una fattura.',
  modulo: 'sdi',
  aCosaServe: 'Qui leggi una fattura ricevuta e scarichi il file originale.',
  cosaVedi: [
    { nome: 'Testata', testo: 'Tipo, numero, data, fornitore e totale.' },
    { nome: 'Documento', testo: 'La fattura in forma leggibile, con righe, IVA e pagamento.' },
    { nome: 'Allegati', testo: 'Un pulsante per ogni file allegato alla fattura.' },
  ],
  comeSiFa: [
    {
      titolo: 'Per scaricare il file originale',
      passi: ['Premi **Scarica originale**.'],
    },
    {
      titolo: 'Per scaricare un allegato',
      passi: ['Trova la sezione **Allegati**.', 'Premi il nome del file.'],
    },
  ],
  attenzione: [
    'L’etichetta **Prova** segna una fattura dell’ambiente di prova del provider: non è vera.',
    'I file di una fattura di prova si scaricano col nome che inizia per **PROVA_**.',
    'Con il messaggio **firma non verificata**, la validità della firma non è stata controllata.',
    'L’archivio non sostituisce la conservazione a norma, che resta a carico dell’azienda.',
  ],
  tour: [
    {
      ancora: 'fatt-ric.documento',
      titolo: 'Documento',
      testo: 'La fattura in forma leggibile.',
      lato: 'top',
    },
    {
      ancora: 'fatt-ric.originale',
      titolo: 'Originale',
      testo: 'Scarica il file così come è arrivato.',
      lato: 'bottom',
    },
  ],
  collegate: ['/sdi/fatture-ricevute'],
  versione: 1,
}
