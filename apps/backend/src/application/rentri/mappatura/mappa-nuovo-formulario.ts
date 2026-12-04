import {
  mappaProduttore,
  mappaDestinatario,
  mappaTrasportatore,
  DatoMancantePerRentriError,
  RisolutoreComune,
  TipoTrasporto,
  DatiProduttoreParte,
  DatiDestinatarioParte,
  DatiTrasportatoreParte,
} from './mappa-parti'
import { mappaRifiuto, DatiRifiutoFIR, ProvenienzaRifiutoRentri } from './mappa-rifiuto'
import { normalizzaCaratteristichePericolo } from './mappa-quantita'
import {
  DatiQuantitaInput,
  DatiTrasportoTerrestreInput,
  LIMITE_CAUSALE_TRASBORDO,
  PATTERN_NUMERO_FIR_RENTRI,
  mappaDatiTrasportoTerrestre,
  mappaQuantitaRifiuto,
} from './mappa-viaggio'

/**
 * Composizione del corpo di `POST /formulari/v1.0/` a partire da un FIR interno.
 *
 * Questo modulo sostituisce il segnaposto storico `convertFIRToPayload`, che
 * spediva a RENTRI due identificativi nostri (`{ firId, firNumber }`) dentro
 * una struttura che il contratto non definisce. Nessun test diventava rosso
 * perche' l'oracolo accettava qualunque corpo: ora lo stesso validatore usato
 * dal finto RENTRI giudica questo risultato nello spec accanto.
 *
 * Resta FAIL-CLOSED come i due mappatori che compone: un FIR incompleto
 * solleva un errore invece di produrre un formulario con campi inventati.
 * Verso un ente pubblico, rifiutare l'invio e' sempre preferibile a spedire
 * un dato falso.
 */

/** Ingresso del mappatore: il FIR con le parti gia' lette dai registri. */
export interface DatiFirPerRentri {
  /** Numero di iscrizione dell'unita' locale del tenant che emette il FIR. */
  numIscrSito: string
  /**
   * Numero vidimato dall'ente prelevato dalla scorta all'emissione (`DatiPartenzaModel.numero_fir`:
   * «numero di vidimazione da attribuire al nuovo FIR digitale; se non specificato, il sistema ne
   * assegna uno»). Assente = lo assegna l'ente. Presente ma non conforme al pattern del contratto
   * = si rifiuta l'invio: un numero sbagliato a un ente pubblico non si «aggiusta» al volo.
   */
  numeroFir?: string | null
  /**
   * Urbano o Speciale. Non e' un dato che il modello FIR possiede oggi:
   * arriva dal chiamante e, se manca, l'invio viene rifiutato.
   */
  provenienza: ProvenienzaRifiutoRentri | null | undefined
  /**
   * Terrestre, Ferroviario o Marittimo. Nemmeno questo e' nel modello FIR:
   * stessa regola della provenienza.
   */
  tipoTrasporto: TipoTrasporto | null | undefined
  /**
   * Produttore del formulario. Assente SOLO per il figlio di un trasbordo parziale (`trasbordoParzialeOrigine`):
   * il contratto vuole `produttore` non valorizzato, e il produttore vive in `produttore_originario`.
   */
  produttore?: DatiProduttoreParte | null
  destinatario: DatiDestinatarioParte
  trasportatori: DatiTrasportatoreParte[]
  rifiuto: DatiRifiutoFIR
  /**
   * Quantita' e colli/rinfusa, SOLO se noti (FIR in viaggio P2, decisione D2): se presenti finiscono
   * in `rifiuto.quantita` & co.; se mancano il formulario nasce senza quantita' e la riceve da
   * `POST /{numero_fir}/quantita`.
   */
  quantita?: DatiQuantitaInput | null
  /** Classi HP del FIR (`HP4,HP14`): normalizzate in `HPnn`. */
  caratteristichePericolo?: string | null
  /**
   * Dati del trasporto terrestre della prima tratta, SOLO se noti: diventano `dati_trasporto_partenza`.
   * Se mancano, arrivano da `POST /{numero_fir}/trasporto`.
   */
  datiTrasportoPartenza?: DatiTrasportoTerrestreInput | null
  /**
   * Il formulario nasce da un trasbordo parziale (FIR in viaggio P7): numero del FIR d'origine, produttore del
   * rifiuto originario come compariva nell'origine e causale. Con questo dato `produttore` NON si invia.
   */
  trasbordoParzialeOrigine?: {
    numeroFirOrigine: string
    produttoreOriginario: { denominazione: string; codiceFiscale: string }
    causale: string
  } | null
}

/**
 * Pattern di `DatiPartenzaModel.numero_fir` (`docs/contracts/rentri/formulari.yaml`, stesso di
 * `tools/rentri-fake/src/dominio/numero-fir.ts`): 4-6 consonanti, progressivo, 1-2 consonanti.
 */
const PATTERN_NUMERO_FIR =
  /^([BCDFGHJKLMNPQRSTVWXYZ]{4,6})[ \t-/_]*([0-9]+)[ \t-/_]*([BCDFGHJKLMNPQRSTVWXYZ]{1,2})$/

export async function mappaNuovoFormulario(
  fir: DatiFirPerRentri,
  risolutoreComune: RisolutoreComune
): Promise<Record<string, unknown>> {
  if (!fir.numIscrSito?.trim()) {
    throw new DatoMancantePerRentriError('formulario', 'numIscrSito')
  }

  // Il contratto vuole `minItems: 1` sui trasportatori: senza almeno uno il
  // formulario non esiste, e dirlo qui produce un messaggio comprensibile
  // invece di un errore di validazione a valle.
  if (!fir.trasportatori || fir.trasportatori.length === 0) {
    throw new DatoMancantePerRentriError('formulario', 'trasportatore')
  }

  if (!fir.tipoTrasporto) {
    throw new DatoMancantePerRentriError('trasportatore', 'tipo_trasporto')
  }

  const numeroFir = fir.numeroFir?.trim()
  if (numeroFir && !PATTERN_NUMERO_FIR.test(numeroFir)) {
    throw new DatoMancantePerRentriError(
      'formulario',
      'numero_fir',
      `il numero vidimato "${numeroFir}" non rispetta il formato del contratto RENTRI`
    )
  }

  // Figlio di un trasbordo parziale: il produttore e' quello originario, dentro `trasbordo_parziale_origine`.
  const origine = fir.trasbordoParzialeOrigine
    ? mappaTrasbordoParzialeOrigine(fir.trasbordoParzialeOrigine)
    : null
  if (!origine && !fir.produttore) {
    throw new DatoMancantePerRentriError('produttore', 'produttore')
  }
  const produttore =
    !origine && fir.produttore ? await mappaProduttore(fir.produttore, risolutoreComune) : null
  const destinatario = await mappaDestinatario(fir.destinatario, risolutoreComune)
  // Ogni tratta ha la sua modalita' (FIR intermodale); senza indicazione vale quella del formulario.
  const trasportatori = fir.trasportatori.map(trasportatore =>
    mappaTrasportatore(trasportatore, trasportatore.tipoTrasporto ?? fir.tipoTrasporto)
  )
  const caratteristichePericolo = normalizzaCaratteristichePericolo(fir.caratteristichePericolo)
  const rifiuto = {
    ...mappaRifiuto(fir.rifiuto, fir.provenienza),
    ...(caratteristichePericolo ? { caratteristiche_pericolo: caratteristichePericolo } : {}),
    // `QuantitaRifiutoModel` e `DatiRifiutoModel` condividono quantita/colli/rinfusa/verifica.
    ...(fir.quantita ? mappaQuantitaRifiuto(fir.quantita) : {}),
  }

  return {
    num_iscr_sito: fir.numIscrSito,
    dati_partenza: {
      ...(numeroFir ? { numero_fir: numeroFir } : {}),
      ...(produttore ? { produttore } : {}),
      destinatario,
      trasportatori,
      rifiuto,
      ...(origine ? { trasbordo_parziale_origine: origine } : {}),
    },
    ...(fir.datiTrasportoPartenza
      ? { dati_trasporto_partenza: mappaDatiTrasportoTerrestre(fir.datiTrasportoPartenza) }
      : {}),
  }
}

/** `DatiTrasbordoParzialeOrigineModel`: stessi controlli fail-closed del resto della mappatura. */
function mappaTrasbordoParzialeOrigine(
  origine: NonNullable<DatiFirPerRentri['trasbordoParzialeOrigine']>
): Record<string, unknown> {
  const numero = origine.numeroFirOrigine?.trim() ?? ''
  if (!PATTERN_NUMERO_FIR_RENTRI.test(numero)) {
    throw new DatoMancantePerRentriError(
      'trasbordo parziale',
      'numero_fir_origine',
      numero === ''
        ? 'manca il numero del formulario di origine'
        : `il numero "${numero}" non rispetta il formato del contratto RENTRI`
    )
  }
  const causale = origine.causale?.trim() ?? ''
  if (causale === '' || causale.length > LIMITE_CAUSALE_TRASBORDO) {
    throw new DatoMancantePerRentriError(
      'trasbordo parziale',
      'causale',
      causale === '' ? undefined : `al massimo ${LIMITE_CAUSALE_TRASBORDO} caratteri`
    )
  }
  const denominazione = origine.produttoreOriginario?.denominazione?.trim() ?? ''
  const codiceFiscale = origine.produttoreOriginario?.codiceFiscale?.trim() ?? ''
  if (denominazione === '' || codiceFiscale === '') {
    throw new DatoMancantePerRentriError(
      'trasbordo parziale',
      'produttore_originario',
      'servono denominazione e codice fiscale del produttore originario'
    )
  }
  return {
    numero_fir_origine: numero,
    produttore_originario: { denominazione, codice_fiscale: codiceFiscale },
    causale,
  }
}
