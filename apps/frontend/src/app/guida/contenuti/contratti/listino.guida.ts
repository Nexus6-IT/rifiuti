import { GuidaPagina } from '../../modello'

export const GUIDA_LISTINO_CONTRATTO: GuidaPagina = {
  rotta: '/contratti-clienti/:id/listino',
  titolo: 'Listino del contratto',
  vociDiMenu: [],
  comeSiArriva: "Apri **Contratti clienti** e premi l'icona **Listino** sulla riga del contratto.",
  modulo: 'contratti',
  aCosaServe: 'Qui scrivi i prezzi di un contratto, raccolti in elenchi di addebiti.',
  cosaVedi: [
    { nome: 'Intestazione', testo: 'Numero del contratto, cliente e stato.' },
    {
      nome: 'Elenchi',
      testo: 'La colonna degli elenchi, con validità e scritta **Predefinito**.',
    },
    { nome: 'Righe', testo: "Codice, prezzo, IVA e altri dati dell'elenco scelto." },
    { nome: 'Totale fissi', testo: 'Il totale delle voci fisse, sotto la tabella.' },
    { nome: "Allegati dell'elenco", testo: "I documenti collegati all'elenco scelto." },
  ],
  comeSiFa: [
    {
      titolo: 'Per creare un elenco',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Nuovo elenco**.',
        'Scrivi la **Descrizione** e, se serve, le date **Valido dal** e **Valido al**.',
        'Premi **Salva**.',
      ],
    },
    {
      titolo: 'Per aggiungere o modificare una riga',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        "Scegli l'elenco nella colonna di sinistra.",
        "Premi **Nuova riga**, oppure l'icona **Apri la riga** su una riga.",
        'Scrivi i dati nella finestra e salva.',
      ],
    },
    {
      titolo: 'Per riusare le righe di un altro elenco',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        "Scegli l'elenco da riempire.",
        'Premi **Aggiungi righe da un altro elenco** per aggiungerne alcune.',
        'Usa **Copia da un altro elenco** solo per sostituire tutte le righe.',
      ],
      risultato:
        'La copia sostituisce le righe, non si annulla e lascia fuori alcuni tipi di voce.',
    },
    {
      titolo: 'Per cambiare provvigioni o sconti su tutto il contratto',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
      passi: [
        'Premi **Provvigioni e sconti**.',
        'Scegli **Provvigione** o **Sconto** e scrivi i valori.',
        'Premi **Avanti**, controlla e premi **Applica**.',
      ],
      risultato: 'Le righe a prezzo speciale non cambiano.',
    },
    {
      titolo: 'Per leggere i prezzi',
      passi: [
        'Scegli un elenco nella colonna di sinistra.',
        'Scegli **Solo validi oggi** per nascondere gli elenchi scaduti.',
      ],
    },
  ],
  attenzione: [
    'Il listino di un contratto annullato non si modifica; gli allegati restano gestibili da chi ha i permessi.',
    'Gli elenchi e le righe segnati **In uso** non si eliminano.',
  ],
  tour: [
    {
      titolo: 'Il listino',
      testo: 'Gli elenchi stanno a sinistra, le loro righe a destra.',
    },
    {
      ancora: 'listino.intestazione',
      titolo: 'Contratto',
      testo: 'Controlla di essere sul contratto giusto.',
      lato: 'bottom',
    },
    {
      ancora: 'listino.elenchi',
      titolo: 'Elenchi',
      testo: 'Scegli un elenco per vederne le righe.',
      lato: 'right',
    },
    {
      ancora: 'listino.righe',
      titolo: 'Righe',
      testo: "Qui leggi i prezzi dell'elenco scelto.",
      lato: 'top',
    },
    {
      ancora: 'listino.azioni',
      titolo: 'Azioni',
      testo: "Aggiungi o copia righe nell'elenco scelto.",
      lato: 'bottom',
      ruoli: ['SUPER_ADMIN', 'ADMIN', 'OPERATOR'],
    },
  ],
  collegate: ['/contratti-clienti', '/clienti/addebiti'],
  versione: 1,
}
