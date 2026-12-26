'use strict'
/**
 * Fatture ricevute dal provider finto (archivio delle passive): registro in memoria. La consegna del
 * webhook `{ id, fatturaRicevuta: { idProvider, nomeFile } }` la fa `app.js`; la forma è la stessa
 * che accetta il fake in-process del backend (`ProviderSdiFake.interpretaWebhook`).
 */
function creaRicevute(adesso) {
  /** @type {Map<string, {idProvider: string, nomeFile: string, ricevutaIl: Date, file: Buffer}>} */
  const perId = new Map()
  let contatore = 0

  return {
    registra(nomeFile, file) {
      contatore++
      const idProvider = `fake-ric-${contatore}`
      perId.set(idProvider, { idProvider, nomeFile, ricevutaIl: adesso(), file })
      return { idEvento: `evt-ric-${contatore}`, fattura: { idProvider, nomeFile } }
    },
    /** Fatture ricevute nell'intervallo [dal, al). */
    elenco(dal, al) {
      return [...perId.values()]
        .filter(f => f.ricevutaIl >= dal && f.ricevutaIl < al)
        .map(({ idProvider, nomeFile, ricevutaIl }) => ({ idProvider, nomeFile, ricevutaIl }))
    },
    file: id => perId.get(id)?.file ?? null,
    azzera() {
      perId.clear()
      contatore = 0
    },
  }
}

module.exports = { creaRicevute }
