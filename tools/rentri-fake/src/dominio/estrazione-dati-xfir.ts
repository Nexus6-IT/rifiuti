import { Formulario } from '../stato/archivio'

/**
 * Dati che l'ente estrae da un xFIR per la trasmissione (`EsitoEstraiDatiXfirModel.formulario`, schema
 * `DatiTrasmissioneFormularioModel`, FIR in viaggio P12).
 *
 * **Divergenza dichiarata** (FEDELTA.md §8.10): la fake non conserva il modello dati completo della creazione (che per
 * destinatario e trasportatori porta solo `num_iscr_sito`) e non apre davvero lo ZIP. I dati sono ricostruiti da quel
 * che ha: numero FIR, codice EER, data di creazione e codici fiscali dei soggetti; dove manca qualcosa (denominazioni,
 * indirizzo del destinatario, stato fisico) mette segnaposto VALIDI per lo schema, mai dati inventati che sembrino
 * veri. Il corpo supera comunque `validaTrasmissioneDati`: e' quello che la rotta di invio pretende.
 */
export function datiTrasmissioneDa(formulario: Formulario): Record<string, unknown> {
  const cf = formulario.soggetti_cf
  const predefinito = formulario.identificativo_soggetto ?? '00000000000'
  const codiceEer = formulario.codice_eer ?? '150106'
  const trasportatori = (cf?.trasportatori?.length ? cf.trasportatori : [predefinito]).map(
    (codice, i) => ({
      codice_fiscale: codice,
      denominazione: `Trasportatore ${codice}`,
      tipo_trasporto: 'Terrestre',
      trasportatore_id: i + 1,
    })
  )
  const indirizzo = {
    citta: { comune_id: '015146' },
    indirizzo: 'Via del Segnaposto',
    civico: '1',
  }
  const produttore = cf?.produttore
    ? {
        codice_fiscale: cf.produttore,
        denominazione: `Produttore ${cf.produttore}`,
        indirizzo,
      }
    : undefined
  const destinatarioCf = cf?.destinatario ?? predefinito
  return {
    dati_partenza: {
      numero_fir: formulario.numero_fir,
      data_emissione: formulario.data_emissione ?? new Date().toISOString(),
      ...(produttore ? { produttore } : {}),
      destinatario: {
        codice_fiscale: destinatarioCf,
        denominazione: `Destinatario ${destinatarioCf}`,
        indirizzo,
      },
      trasportatori,
      rifiuto: {
        codice_eer: codiceEer,
        provenienza: 'S',
        stato_fisico: 'S',
        ...(codiceEer.endsWith('*') ? { caratteristiche_pericolo: ['HP04'] } : {}),
      },
    },
  }
}
